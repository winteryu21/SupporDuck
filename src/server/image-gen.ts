import { OAUTH_PROXY_URL } from './constants.ts'
import { buildEnhancerPrompt } from './prompts.ts'
import { ensureOAuthReady } from './oauth-proxy.ts'
import {
  DEFAULT_IMAGE_MODEL,
  DEFAULT_TEXT_MODEL,
  type ImageFormat,
  type NormalizedGenerateRequest,
} from '../shared/contracts.ts'

const UPSTREAM_TIMEOUT_MS = 4 * 60 * 1000

type ErrorPayload = {
  error?: {
    message?: string
    code?: string
    type?: string
  }
}

type ImageApiResponse = {
  data?: Array<{
    b64_json?: string
    revised_prompt?: string
  }>
  usage?: Record<string, unknown>
  model?: string
}

type ResponsesApiResponse = {
  output_text?: string
  output?: Array<{
    content?: Array<{
      type?: string
      text?: string
    }>
  }>
}

export type ProviderImageResult = {
  b64: string
  revisedPrompt: string | null
  usage: Record<string, unknown> | null
  responseId: string | null
  textPrompt: string
  imageModel: string
}

export class ProviderError extends Error {
  readonly status: number
  readonly code: string | null
  readonly retryAfterMs: number | null

  constructor(message: string, status: number, code: string | null, retryAfterMs: number | null) {
    super(message)
    this.name = 'ProviderError'
    this.status = status
    this.code = code
    this.retryAfterMs = retryAfterMs
  }
}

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
  return new ProviderError(message, response.status, code, parseRetryAfter(response.headers.get('retry-after')))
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

/** Run the single Auto-mode prompt enhancement pass. */
export async function enhanceImagePrompt(
  request: NormalizedGenerateRequest,
  signal: AbortSignal,
): Promise<string> {
  if (request.mode === 'direct') return request.prompt

  const response = await providerFetch('/v1/responses', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: request.model || DEFAULT_TEXT_MODEL,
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
    }),
  }, signal)
  const body = await response.json() as ResponsesApiResponse
  const prompt = extractOutputText(body)
  if (!prompt) throw new ProviderError('Prompt enhancer returned no text', 502, 'empty_response', null)
  return prompt
}

function detectReferenceType(buffer: Buffer): { mime: string; extension: string } {
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    return { mime: 'image/png', extension: 'png' }
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mime: 'image/jpeg', extension: 'jpg' }
  }
  if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') {
    return { mime: 'image/webp', extension: 'webp' }
  }
  return { mime: 'application/octet-stream', extension: 'bin' }
}

function appendImageOptions(form: FormData, request: NormalizedGenerateRequest, prompt: string): void {
  form.set('model', request.imageModel === 'auto' ? DEFAULT_IMAGE_MODEL : request.imageModel)
  form.set('prompt', prompt)
  form.set('quality', request.quality)
  form.set('size', request.size)
  form.set('output_format', request.format)
  form.set('moderation', request.moderation)
  form.set('background', request.background)
  if (request.outputCompression !== undefined && request.format !== 'png') {
    form.set('output_compression', String(request.outputCompression))
  }
}

/** Generate one image through the Image API, using Edits when references are present. */
export async function generateImage(
  request: NormalizedGenerateRequest,
  prompt: string,
  signal: AbortSignal,
): Promise<ProviderImageResult> {
  const imageModel = request.imageModel === 'auto' ? DEFAULT_IMAGE_MODEL : request.imageModel
  let response: Response

  if (request.references.length > 0) {
    const form = new FormData()
    appendImageOptions(form, request, prompt)
    request.references.forEach((encoded, index) => {
      const buffer = Buffer.from(encoded, 'base64')
      const type = detectReferenceType(buffer)
      const bytes = Uint8Array.from(buffer)
      form.append('image[]', new Blob([bytes], { type: type.mime }), `reference-${index}.${type.extension}`)
    })
    response = await providerFetch('/v1/images/edits', { method: 'POST', body: form }, signal)
  } else {
    response = await providerFetch('/v1/images/generations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: imageModel,
        prompt,
        quality: request.quality,
        size: request.size,
        output_format: request.format,
        moderation: request.moderation,
        background: request.background,
        ...(request.outputCompression !== undefined && request.format !== 'png'
          ? { output_compression: request.outputCompression }
          : {}),
        n: 1,
      }),
    }, signal)
  }

  const body = await response.json() as ImageApiResponse
  const first = body.data?.[0]
  if (!first?.b64_json) throw new ProviderError('Image API returned no image', 502, 'empty_response', null)

  return {
    b64: first.b64_json,
    revisedPrompt: first.revised_prompt ?? (prompt !== request.prompt ? prompt : null),
    usage: body.usage ?? null,
    responseId: response.headers.get('x-request-id'),
    textPrompt: prompt,
    imageModel: body.model ?? imageModel,
  }
}

export type { ImageFormat }
