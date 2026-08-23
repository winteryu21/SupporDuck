import { DEFAULT_IMAGE_MODEL, OAUTH_PROXY_URL } from './constants.ts'
import { buildOrchestratorPrompt } from './prompts.ts'
import { ensureOAuthReady } from './oauth-proxy.ts'
import { requestWithOAuth } from './oauth-transport.ts'
import type { NormalizedGenerateRequest, WebSearchSource } from '../shared/contracts.ts'

const UPSTREAM_TIMEOUT_MS = 4 * 60 * 1000

type ModerationDetails = Record<string, unknown>

type ErrorPayload = {
  error?: {
    message?: string
    code?: string
    type?: string
    moderation_details?: ModerationDetails
  }
}

type ResponseContent = {
  type?: string
  text?: string
  refusal?: string
}

type ResponseOutput = {
  id?: string
  type?: string
  status?: string
  result?: string
  revised_prompt?: string
  moderation_details?: ModerationDetails
  content?: ResponseContent[]
  action?: {
    type?: string
    sources?: Array<{
      url?: string
      title?: string
    }>
  }
}

export type ResponsesApiResponse = ErrorPayload & {
  id?: string
  status?: string
  output_text?: string
  output?: ResponseOutput[]
  usage?: Record<string, unknown>
  moderation_details?: ModerationDetails
}

type ImageResponseData = {
  b64_json?: string
  revised_prompt?: string
  moderation_details?: ModerationDetails
}

export type ImagesApiResponse = ErrorPayload & {
  id?: string
  model?: string
  data?: ImageResponseData[]
  usage?: Record<string, unknown>
  moderation_details?: ModerationDetails
}

export type ImageTransport =
  | 'oauth_responses_image_generation'
  | 'oauth_images_generation'
  | 'oauth_images_edit'

export type ProviderImageResult = {
  b64: string
  revisedPrompt: string | null
  usage: Record<string, unknown> | null
  responseId: string | null
  textPrompt: string
  requestedImageModel: string
  imageModel: string | null
  moderationDetails: ModerationDetails | null
  transport: ImageTransport
  webSearchCalls: number
  webSearchSources: WebSearchSource[]
}

export class ProviderError extends Error {
  readonly status: number
  readonly code: string | null
  readonly retryAfterMs: number | null
  readonly moderationDetails: ModerationDetails | null

  constructor(
    message: string,
    status: number,
    code: string | null,
    retryAfterMs: number | null,
    moderationDetails: ModerationDetails | null = null,
  ) {
    super(message)
    this.name = 'ProviderError'
    this.status = status
    this.code = code
    this.retryAfterMs = retryAfterMs
    this.moderationDetails = moderationDetails
  }
}

export type ProviderTransport = (
  path: string,
  init: RequestInit,
  signal: AbortSignal,
) => Promise<Response>

function parseRetryAfter(value: string | null): number | null {
  if (!value) return null
  const seconds = Number(value)
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000)
  const date = Date.parse(value)
  return Number.isNaN(date) ? null : Math.max(0, date - Date.now())
}

async function toProviderError(response: Response): Promise<ProviderError> {
  const raw = await response.text()
  let payload: ErrorPayload | null = null
  try {
    payload = JSON.parse(raw) as ErrorPayload
  } catch {
    // Preserve non-JSON upstream responses in the error message.
  }
  const error = payload?.error
  const message = error?.message ?? (raw.slice(0, 500) || `OpenAI request failed (${response.status})`)
  const code = error?.code ?? error?.type ?? null
  return new ProviderError(
    message,
    response.status,
    code,
    parseRetryAfter(response.headers.get('retry-after')),
    error?.moderation_details ?? null,
  )
}

async function proxyProviderFetch(path: string, init: RequestInit, signal: AbortSignal): Promise<Response> {
  const oauth = await ensureOAuthReady()
  if (!oauth.ready) {
    throw new ProviderError(oauth.error ?? 'OAuth proxy unavailable', 503, 'oauth_unavailable', null)
  }

  const timeoutSignal = AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)
  const combinedSignal = AbortSignal.any([signal, timeoutSignal])
  try {
    const response = await fetch(`${OAUTH_PROXY_URL}${path}`, { ...init, signal: combinedSignal })
    if (!response.ok) throw await toProviderError(response)
    return response
  } catch (error) {
    if (timeoutSignal.aborted && !signal.aborted) {
      throw new ProviderError('OpenAI request timed out', 504, 'timeout', null)
    }
    throw error
  }
}

async function responsesProviderFetch(
  path: string,
  init: RequestInit,
  signal: AbortSignal,
): Promise<Response> {
  const timeoutSignal = AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)
  const combinedSignal = AbortSignal.any([signal, timeoutSignal])
  try {
    const response = await requestWithOAuth(path, { ...init, signal: combinedSignal })
    if (!response.ok) throw await toProviderError(response)
    return response
  } catch (error) {
    if (timeoutSignal.aborted && !signal.aborted) {
      throw new ProviderError('OpenAI request timed out', 504, 'timeout', null)
    }
    throw error
  }
}

function extractOutputText(response: ResponsesApiResponse): string | null {
  if (typeof response.output_text === 'string' && response.output_text.trim()) {
    return response.output_text.trim()
  }
  for (const output of response.output ?? []) {
    for (const content of output.content ?? []) {
      if (typeof content.text === 'string' && content.text.trim()) return content.text.trim()
    }
  }
  return null
}

function extractRefusal(response: ResponsesApiResponse): string | null {
  for (const output of response.output ?? []) {
    for (const content of output.content ?? []) {
      if (content.type === 'refusal' && typeof content.refusal === 'string') {
        return content.refusal
      }
    }
  }
  return null
}

function detectReferenceMime(buffer: Buffer): string | null {
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    return 'image/png'
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg'
  }
  if (
    buffer.length >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp'
  }
  return null
}

function referenceFiles(references: string[]): Array<{ bytes: ArrayBuffer; mime: string }> {
  return references.map((encoded) => {
    const buffer = Buffer.from(encoded, 'base64')
    const mime = detectReferenceMime(buffer)
    if (!mime) {
      throw new ProviderError('Reference image must be PNG, JPEG, or WebP', 400, 'invalid_reference_image', null)
    }
    const bytes = new ArrayBuffer(buffer.length)
    new Uint8Array(bytes).set(buffer)
    return { bytes, mime }
  })
}

function buildResponsesUserContent(request: NormalizedGenerateRequest): string | Array<Record<string, string>> {
  if (request.references.length === 0) return request.prompt

  const references = referenceFiles(request.references).map((reference) => ({
    type: 'input_image',
    image_url: `data:${reference.mime};base64,${Buffer.from(reference.bytes).toString('base64')}`,
  }))
  return [...references, { type: 'input_text', text: request.prompt }]
}

/** Build the integrated OAuth Responses image-tool request. */
export function buildResponsesImagePayload(
  request: NormalizedGenerateRequest,
): Record<string, unknown> {
  if (request.promptMode === 'direct') {
    throw new Error('Direct mode does not use the Responses image tool')
  }

  const tools: Array<Record<string, unknown>> = []
  if (request.useWebSearch) tools.push({ type: 'web_search' })
  tools.push({
    type: 'image_generation',
    quality: request.quality,
    size: request.size,
    moderation: request.moderation,
    ...(request.background === 'auto' ? {} : { background: request.background }),
  })

  return {
    model: request.orchestratorModel,
    input: [
      {
        role: 'developer',
        content: buildOrchestratorPrompt({
          mode: request.promptMode,
          useQualityGuide: request.useQualityGuide,
          useStyleGuide: request.useStyleGuide,
          useWebSearch: request.useWebSearch,
          additionalInstructions: request.additionalOrchestratorInstructions,
        }),
      },
      { role: 'user', content: buildResponsesUserContent(request) },
    ],
    tools,
    tool_choice: 'required',
    ...(request.useWebSearch
      ? { include: ['web_search_call.action.sources'] }
      : {}),
    stream: false,
  }
}

function extractWebSearchSources(output: ResponseOutput[]): WebSearchSource[] {
  const sources = new Map<string, WebSearchSource>()
  for (const item of output) {
    if (item.type !== 'web_search_call') continue
    for (const source of item.action?.sources ?? []) {
      if (typeof source.url !== 'string') continue
      try {
        const url = new URL(source.url)
        if (url.protocol !== 'http:' && url.protocol !== 'https:') continue
        if (!sources.has(url.href)) {
          sources.set(url.href, {
            url: url.href,
            title: typeof source.title === 'string' && source.title.trim()
              ? source.title.trim()
              : null,
          })
        }
      } catch {
        // Ignore malformed provider source URLs.
      }
    }
  }
  return [...sources.values()]
}

function responseErrorStatus(code: string | undefined): number {
  const normalized = code?.toLowerCase() ?? ''
  if (normalized.includes('rate_limit')) return 429
  if (normalized.includes('server') || normalized.includes('timeout')) return 502
  return 422
}

/** Parse a completed Responses payload without guessing an unreported image model. */
export function parseResponsesImageResponse(
  body: ResponsesApiResponse,
  request: NormalizedGenerateRequest,
): ProviderImageResult {
  if (body.error) {
    throw new ProviderError(
      body.error.message ?? 'OpenAI returned an error',
      responseErrorStatus(body.error.code ?? body.error.type),
      body.error.code ?? body.error.type ?? null,
      null,
      body.error.moderation_details ?? null,
    )
  }

  const image = (body.output ?? []).find((item) => (
    item.type === 'image_generation_call' && typeof item.result === 'string' && item.result.length > 0
  ))
  const webSearchCalls = (body.output ?? []).filter((item) => item.type === 'web_search_call').length
  const webSearchSources = extractWebSearchSources(body.output ?? [])
  if (!image?.result) {
    const refusal = extractRefusal(body)
    if (refusal) throw new ProviderError(refusal, 422, 'safety_refusal', null)
    const outputText = extractOutputText(body)
    throw new ProviderError(
      outputText ?? 'Responses API returned no generated image',
      422,
      'empty_response',
      null,
    )
  }

  return {
    b64: image.result,
    revisedPrompt: image.revised_prompt ?? null,
    usage: body.usage ?? null,
    responseId: body.id ?? null,
    textPrompt: request.prompt,
    requestedImageModel: 'managed',
    imageModel: null,
    moderationDetails: image.moderation_details ?? body.moderation_details ?? null,
    transport: 'oauth_responses_image_generation',
    webSearchCalls,
    webSearchSources,
  }
}

/** Build one OAuth Images generation request without local encoding options. */
export function buildImageGenerationPayload(request: NormalizedGenerateRequest): Record<string, unknown> {
  return {
    model: DEFAULT_IMAGE_MODEL,
    prompt: request.approvedPrompt,
    ...(request.quality === 'auto' ? {} : { quality: request.quality }),
    ...(request.size === 'auto' ? {} : { size: request.size }),
    ...(request.background === 'auto' ? {} : { background: request.background }),
  }
}

/** Build the multipart OAuth Images edit request used for reference images. */
export function buildImageEditPayload(request: NormalizedGenerateRequest): FormData {
  const form = new FormData()
  form.set('model', DEFAULT_IMAGE_MODEL)
  form.set('prompt', request.approvedPrompt)
  if (request.quality !== 'auto') form.set('quality', request.quality)
  if (request.size !== 'auto') form.set('size', request.size)
  if (request.background !== 'auto') form.set('background', request.background)
  referenceFiles(request.references).forEach((reference, index) => {
    const extension = reference.mime === 'image/jpeg' ? 'jpg' : reference.mime.split('/')[1]
    form.append(
      'image[]',
      new Blob([reference.bytes], { type: reference.mime }),
      `reference-${index + 1}.${extension}`,
    )
  })
  return form
}

/** Parse an OAuth Images response without inferring an unreported provider model. */
export function parseImageGenerationResponse(
  body: ImagesApiResponse,
  transport: ImageTransport = 'oauth_images_generation',
): ProviderImageResult {
  if (body.error) {
    throw new ProviderError(
      body.error.message ?? 'OpenAI returned an error',
      body.error.code === 'moderation_blocked' ? 422 : 502,
      body.error.code ?? body.error.type ?? null,
      null,
      body.error.moderation_details ?? null,
    )
  }

  const image = (body.data ?? []).find((item) => (
    typeof item.b64_json === 'string' && item.b64_json.length > 0
  ))
  if (!image?.b64_json) {
    throw new ProviderError('Images API returned no generated image', 422, 'empty_response', null)
  }

  return {
    b64: image.b64_json,
    revisedPrompt: image.revised_prompt ?? null,
    usage: body.usage ?? null,
    responseId: body.id ?? null,
    textPrompt: '',
    requestedImageModel: DEFAULT_IMAGE_MODEL,
    imageModel: body.model ?? null,
    moderationDetails: image.moderation_details ?? body.moderation_details ?? null,
    transport,
    webSearchCalls: 0,
    webSearchSources: [],
  }
}

async function generateDirectImage(
  request: NormalizedGenerateRequest,
  signal: AbortSignal,
  transport: ProviderTransport,
): Promise<ProviderImageResult> {
  const editing = request.references.length > 0
  const response = await transport(
    editing ? '/v1/images/edits' : '/v1/images/generations',
    editing
      ? { method: 'POST', body: buildImageEditPayload(request) }
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(buildImageGenerationPayload(request)),
        },
    signal,
  )
  const parsed = parseImageGenerationResponse(
    await response.json() as ImagesApiResponse,
    editing ? 'oauth_images_edit' : 'oauth_images_generation',
  )
  return {
    ...parsed,
    responseId: parsed.responseId ?? response.headers.get('x-request-id'),
    textPrompt: request.approvedPrompt,
  }
}

async function generateOrchestratedImage(
  request: NormalizedGenerateRequest,
  signal: AbortSignal,
  transport: ProviderTransport,
): Promise<ProviderImageResult> {
  const response = await transport('/v1/responses', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(buildResponsesImagePayload(request)),
  }, signal)
  const parsed = parseResponsesImageResponse(await response.json() as ResponsesApiResponse, request)
  return {
    ...parsed,
    responseId: parsed.responseId ?? response.headers.get('x-request-id'),
  }
}

/** Generate one image through the mode-specific OAuth path. */
export function generateImage(
  request: NormalizedGenerateRequest,
  signal: AbortSignal,
  transport?: ProviderTransport,
): Promise<ProviderImageResult> {
  if (request.promptMode === 'direct') {
    return generateDirectImage(request, signal, transport ?? proxyProviderFetch)
  }
  return generateOrchestratedImage(request, signal, transport ?? responsesProviderFetch)
}
