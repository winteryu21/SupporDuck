import { OAUTH_PROXY_URL } from './constants.ts'
import {
  IMAGE_RELAY_DEVELOPER_PROMPT,
  buildEnhancerPrompt,
} from './prompts.ts'
import { ensureOAuthReady } from './oauth-proxy.ts'
import type {
  NormalizedEnhancePromptRequest,
  NormalizedGenerateRequest,
} from '../shared/contracts.ts'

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
  type?: string
  status?: string
  result?: string
  revised_prompt?: string
  moderation_details?: ModerationDetails
  content?: ResponseContent[]
}

export type ResponsesApiResponse = ErrorPayload & {
  id?: string
  output_text?: string
  output?: ResponseOutput[]
  usage?: Record<string, unknown>
}

export type ProviderImageResult = {
  b64: string
  revisedPrompt: string | null
  usage: Record<string, unknown> | null
  responseId: string | null
  textPrompt: string
  imageModel: string | null
  moderationDetails: ModerationDetails | null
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

async function providerFetch(path: string, init: RequestInit, signal: AbortSignal): Promise<Response> {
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

function referenceContent(references: string[]): Array<Record<string, string>> {
  return references.map((encoded) => {
    const buffer = Buffer.from(encoded, 'base64')
    const mime = detectReferenceMime(buffer)
    if (!mime) {
      throw new ProviderError('Reference image must be PNG, JPEG, or WebP', 400, 'invalid_reference_image', null)
    }
    return {
      type: 'input_image',
      image_url: `data:${mime};base64,${encoded}`,
      detail: 'auto',
    }
  })
}

/** Build the exact OAuth Responses payload used for one queued image item. */
export function buildImageGenerationPayload(request: NormalizedGenerateRequest): Record<string, unknown> {
  return {
    model: request.orchestratorModel,
    input: [
      {
        role: 'developer',
        content: IMAGE_RELAY_DEVELOPER_PROMPT,
      },
      {
        role: 'user',
        content: [
          ...referenceContent(request.references),
          { type: 'input_text', text: request.approvedPrompt },
        ],
      },
    ],
    tools: [{
      type: 'image_generation',
      quality: request.quality,
      size: request.size,
      moderation: request.moderation,
      background: request.background,
    }],
    // Codex OAuth rejects named choices for built-in tools. With one tool,
    // `required` still guarantees that image_generation is called.
    tool_choice: 'required',
    stream: false,
  }
}

/** Parse a completed Responses object without inferring an image model. */
export function parseImageGenerationResponse(body: ResponsesApiResponse): ProviderImageResult {
  if (body.error) {
    throw new ProviderError(
      body.error.message ?? 'OpenAI returned an error',
      body.error.code === 'moderation_blocked' ? 422 : 502,
      body.error.code ?? body.error.type ?? null,
      null,
      body.error.moderation_details ?? null,
    )
  }

  const imageCall = (body.output ?? []).find((output) => (
    output.type === 'image_generation_call' && typeof output.result === 'string' && output.result.length > 0
  ))
  if (!imageCall?.result) {
    const refusal = extractRefusal(body)
    const text = refusal ?? extractOutputText(body)
    if (text) throw new ProviderError(text, 422, 'safety_refusal', null)
    throw new ProviderError('Responses API returned no generated image', 422, 'empty_response', null)
  }

  return {
    b64: imageCall.result,
    revisedPrompt: imageCall.revised_prompt ?? null,
    usage: body.usage ?? null,
    responseId: body.id ?? null,
    textPrompt: '',
    imageModel: null,
    moderationDetails: imageCall.moderation_details ?? null,
  }
}

/** Generate one image through OAuth Responses and its managed image tool. */
export async function generateImage(
  request: NormalizedGenerateRequest,
  signal: AbortSignal,
  transport: ProviderTransport = providerFetch,
): Promise<ProviderImageResult> {
  const response = await transport('/v1/responses', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(buildImageGenerationPayload(request)),
  }, signal)
  const parsed = parseImageGenerationResponse(await response.json() as ResponsesApiResponse)
  return { ...parsed, textPrompt: request.approvedPrompt }
}

/** Run the explicit Assisted-mode prompt enhancement pass before creating a job. */
export async function enhanceImagePrompt(
  request: NormalizedEnhancePromptRequest,
  signal: AbortSignal,
  transport: ProviderTransport = providerFetch,
): Promise<string> {
  const response = await transport('/v1/responses', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: request.orchestratorModel,
      input: [
        {
          role: 'developer',
          content: buildEnhancerPrompt({
            useQualityGuide: request.useQualityGuide,
            useStyleGuide: request.useStyleGuide,
          }),
        },
        { role: 'user', content: request.prompt },
      ],
      reasoning: { effort: 'low' },
      max_output_tokens: 4_000,
      stream: false,
    }),
  }, signal)
  const body = await response.json() as ResponsesApiResponse
  if (body.error) {
    throw new ProviderError(
      body.error.message ?? 'Prompt enhancement failed',
      body.error.code === 'moderation_blocked' ? 422 : 502,
      body.error.code ?? body.error.type ?? null,
      null,
      body.error.moderation_details ?? null,
    )
  }
  const refusal = extractRefusal(body)
  if (refusal) throw new ProviderError(refusal, 422, 'safety_refusal', null)
  const prompt = extractOutputText(body)
  if (!prompt) throw new ProviderError('Prompt enhancer returned no text', 422, 'empty_response', null)
  return prompt
}
