import {
  DEFAULT_CODEX_BASE_URL,
  deriveChatGptAccountIsFedRamp,
  type OpenAIOAuthSession,
} from '@openai-oauth/core'
import { openaiCredentials } from '@openai-oauth/local'

const SESSION_CACHE_MS = 30_000
const credentials = openaiCredentials()
let cachedSession: OpenAIOAuthSession | null = null
let cacheExpiresAt = 0
let sessionLoad: Promise<OpenAIOAuthSession | null> | null = null

type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>

type OAuthResponsesTransportOptions = {
  getSession: () => Promise<OpenAIOAuthSession | null>
  fetchImpl?: FetchLike
  baseUrl?: string
}

type ServerSentEvent = {
  event?: string
  data?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function getSession(): Promise<OpenAIOAuthSession | null> {
  if (cachedSession && Date.now() < cacheExpiresAt) return cachedSession
  sessionLoad ??= credentials.getSession()
    .then((session) => {
      cachedSession = session
      cacheExpiresAt = session ? Date.now() + SESSION_CACHE_MS : 0
      return session
    })
    .finally(() => {
      sessionLoad = null
    })
  return sessionLoad
}

function parseEventBlock(block: string): ServerSentEvent {
  const event: ServerSentEvent = {}
  const data: string[] = []
  for (const line of block.split(/\r?\n/)) {
    if (line.startsWith('event:')) event.event = line.slice(6).trim()
    if (line.startsWith('data:')) data.push(line.slice(5).trimStart())
  }
  if (data.length > 0) event.data = data.join('\n')
  return event
}

async function* iterateServerSentEvents(
  stream: ReadableStream<Uint8Array>,
): AsyncGenerator<ServerSentEvent> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let reachedEnd = false
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) {
        reachedEnd = true
        break
      }
      buffer += decoder.decode(value, { stream: true })
      const blocks = buffer.split(/\r?\n\r?\n/)
      buffer = blocks.pop() ?? ''
      for (const block of blocks) {
        if (block.trim()) yield parseEventBlock(block)
      }
    }
    buffer += decoder.decode()
    if (buffer.trim()) yield parseEventBlock(buffer)
  } finally {
    if (!reachedEnd) await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

function mergeItem(
  previous: Record<string, unknown> | undefined,
  next: Record<string, unknown>,
): Record<string, unknown> {
  if (!previous) return next
  const merged = { ...previous, ...next }
  if (typeof next.result !== 'string' && typeof previous.result === 'string') {
    merged.result = previous.result
  }
  return merged
}

function withCollectedOutput(
  response: Record<string, unknown>,
  outputItems: Map<string, Record<string, unknown>>,
): Record<string, unknown> {
  const responseOutput = Array.isArray(response.output)
    ? response.output.filter(isRecord)
    : []
  const seen = new Set<string>()
  const output = responseOutput.map((item) => {
    if (typeof item.id !== 'string') return item
    seen.add(item.id)
    return mergeItem(outputItems.get(item.id), item)
  })
  for (const [id, item] of outputItems) {
    if (!seen.has(id)) output.push(item)
  }
  return { ...response, output }
}

/** Collect the forced Codex SSE response while retaining completed image results. */
export async function collectCompletedResponse(
  stream: ReadableStream<Uint8Array>,
): Promise<Record<string, unknown>> {
  const outputItems = new Map<string, Record<string, unknown>>()
  let latestResponse: Record<string, unknown> | null = null
  let latestError: Record<string, unknown> | null = null

  for await (const event of iterateServerSentEvents(stream)) {
    if (!event.data || event.data === '[DONE]') continue
    if (event.event === 'response.image_generation_call.partial_image') continue

    let parsed: unknown
    try {
      parsed = JSON.parse(event.data) as unknown
    } catch {
      continue
    }
    if (!isRecord(parsed)) continue

    const item = isRecord(parsed.item) ? parsed.item : null
    if (item && typeof item.id === 'string') {
      outputItems.set(item.id, mergeItem(outputItems.get(item.id), item))
    }
    if (typeof parsed.item_id === 'string' && typeof parsed.result === 'string') {
      outputItems.set(parsed.item_id, mergeItem(outputItems.get(parsed.item_id), {
        id: parsed.item_id,
        result: parsed.result,
      }))
    }

    if (isRecord(parsed.response)) latestResponse = parsed.response
    const eventType = typeof parsed.type === 'string' ? parsed.type : event.event
    if (eventType === 'error') latestError = parsed
    if (
      latestResponse &&
      (eventType === 'response.completed' || eventType === 'response.failed' ||
        eventType === 'response.cancelled' || eventType === 'response.canceled' ||
        eventType === 'response.incomplete')
    ) {
      return withCollectedOutput(latestResponse, outputItems)
    }
  }

  if (latestResponse) return withCollectedOutput(latestResponse, outputItems)
  if (latestError) return { error: latestError }
  throw new Error('OpenAI Responses stream ended without a completed response')
}

function normalizeResponsesBody(body: BodyInit | null | undefined): {
  body: string
  wantsStream: boolean
} {
  if (typeof body !== 'string') {
    throw new Error('OAuth Responses requests require a JSON body')
  }
  const parsed = JSON.parse(body) as unknown
  if (!isRecord(parsed)) throw new Error('OAuth Responses request body must be an object')

  const include = Array.isArray(parsed.include)
    ? parsed.include.filter((value): value is string => typeof value === 'string')
    : []
  if (!include.includes('reasoning.encrypted_content')) {
    include.push('reasoning.encrypted_content')
  }

  const normalized: Record<string, unknown> = {
    ...parsed,
    instructions: typeof parsed.instructions === 'string' ? parsed.instructions : '',
    include,
    store: false,
    stream: true,
  }
  delete normalized.max_output_tokens
  return { body: JSON.stringify(normalized), wantsStream: parsed.stream === true }
}

/**
 * Create the Responses request used by SupporDuck.
 *
 * The generic OAuth transport converts Responses Lite models' hosted tools to
 * `additional_tools`, which prevents `image_generation` from running. This
 * narrow transport keeps the standard Responses tool contract intact.
 */
export function createOAuthResponsesTransport(
  options: OAuthResponsesTransportOptions,
): (path: string, init: RequestInit) => Promise<Response> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis)
  const baseUrl = (options.baseUrl ?? DEFAULT_CODEX_BASE_URL).replace(/\/$/, '')

  return async (path, init) => {
    if (path !== '/v1/responses' && path !== '/responses') {
      throw new Error(`Unsupported direct OAuth route: ${path}`)
    }
    const session = await options.getSession()
    if (!session) throw new Error('OpenAI OAuth session not found')

    const prepared = normalizeResponsesBody(init.body)
    const headers = new Headers(init.headers)
    headers.delete('openai-beta')
    headers.delete('x-openai-internal-codex-responses-lite')
    headers.set('Authorization', `Bearer ${session.accessToken}`)
    headers.set('chatgpt-account-id', session.accountId)
    headers.set('Content-Type', 'application/json')
    if (
      session.isFedRamp === true ||
      deriveChatGptAccountIsFedRamp(session.idToken) ||
      deriveChatGptAccountIsFedRamp(session.accessToken)
    ) {
      headers.set('X-OpenAI-Fedramp', 'true')
    }

    const response = await fetchImpl(`${baseUrl}/responses`, {
      ...init,
      headers,
      body: prepared.body,
    })
    if (prepared.wantsStream || !response.ok || !response.body) return response

    const completed = await collectCompletedResponse(response.body)
    const responseHeaders = new Headers(response.headers)
    responseHeaders.delete('content-encoding')
    responseHeaders.delete('content-length')
    responseHeaders.set('content-type', 'application/json')
    return new Response(JSON.stringify(completed), {
      status: response.status,
      statusText: response.statusText,
      headers: responseHeaders,
    })
  }
}

const responsesTransport = createOAuthResponsesTransport({ getSession })

/** Send a standard Responses request using the local Codex OAuth credentials. */
export function requestWithOAuth(path: string, init: RequestInit): Promise<Response> {
  return responsesTransport(path, init)
}
