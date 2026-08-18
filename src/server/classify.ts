export type ErrorCode =
  | 'BAD_REQUEST'
  | 'RATE_LIMITED'
  | 'USAGE_LIMIT'
  | 'MODERATION_REFUSED'
  | 'SAFETY_REFUSAL'
  | 'AUTH_CHATGPT_EXPIRED'
  | 'AUTH_API_KEY_INVALID'
  | 'NETWORK_FAILED'
  | 'TIMEOUT'
  | 'OAUTH_UNAVAILABLE'
  | 'UPSTREAM_5XX'
  | 'EMPTY_RESPONSE'
  | 'CANCELLED'
  | 'UNKNOWN'

export type ClassifiedError = {
  code: ErrorCode
  status: number
  message: string
  retryable: boolean
  retryAfterMs: number | null
}

type ErrorDetails = {
  raw: string
  status: number | null
  code: string | null
  retryAfterMs: number | null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function parseEmbeddedError(raw: string): { message: string | null; code: string | null } {
  const jsonStart = raw.indexOf('{')
  if (jsonStart === -1) return { message: null, code: null }

  try {
    const parsed = JSON.parse(raw.slice(jsonStart)) as unknown
    if (!isRecord(parsed)) return { message: null, code: null }
    const error = isRecord(parsed.error) ? parsed.error : parsed
    return {
      message: typeof error.message === 'string' ? error.message : null,
      code: typeof error.code === 'string'
        ? error.code
        : typeof error.type === 'string' ? error.type : null,
    }
  } catch {
    return { message: null, code: null }
  }
}

function getDetails(error: unknown): ErrorDetails {
  if (typeof error === 'string') {
    const embedded = parseEmbeddedError(error)
    return { raw: embedded.message ?? error, status: null, code: embedded.code, retryAfterMs: null }
  }

  if (error instanceof Error) {
    const record = error as Error & Record<string, unknown>
    const embedded = parseEmbeddedError(error.message)
    return {
      raw: embedded.message ?? error.message,
      status: typeof record.status === 'number' ? record.status : null,
      code: typeof record.code === 'string' ? record.code : embedded.code,
      retryAfterMs: typeof record.retryAfterMs === 'number' ? record.retryAfterMs : null,
    }
  }

  return { raw: String(error), status: null, code: null, retryAfterMs: null }
}

function result(
  code: ErrorCode,
  status: number,
  message: string,
  retryable: boolean,
  retryAfterMs: number | null,
): ClassifiedError {
  return { code, status, message, retryable, retryAfterMs }
}

/** Classify provider failures using stable codes and HTTP status before text fallbacks. */
export function classifyError(error: unknown): ClassifiedError {
  const details = getDetails(error)
  const msg = details.raw.toLowerCase()
  const code = details.code?.toLowerCase() ?? ''
  const retryAfterMs = details.retryAfterMs

  if (msg.includes('abort') || code === 'cancelled') {
    return result('CANCELLED', 499, 'Generation cancelled.', false, null)
  }

  if (
    code.includes('usage_limit') || code.includes('insufficient_quota') ||
    msg.includes('usage limit') || msg.includes('billing') || msg.includes('quota')
  ) {
    return result('USAGE_LIMIT', 429, details.raw || 'Usage limit reached.', false, null)
  }

  if (
    code === 'moderation_blocked' || code.includes('content_policy') ||
    msg.includes('moderation_blocked') || msg.includes('content blocked')
  ) {
    return result('MODERATION_REFUSED', 422, 'Content blocked by moderation.', false, null)
  }

  if (
    code.includes('image_generation_user_error') || code.includes('safety') ||
    msg.includes('safety filter') || msg.includes('output filter') ||
    msg.includes('safety refusal') || msg.includes('refused by safety')
  ) {
    return result('SAFETY_REFUSAL', 422, 'Image generation blocked by safety controls.', false, null)
  }

  if (code === 'empty_response') {
    return result('EMPTY_RESPONSE', 502, 'OpenAI returned no generated image.', false, null)
  }

  if (details.status === 429 || code.includes('rate_limit') || msg.includes('rate limit')) {
    return result('RATE_LIMITED', 429, 'Rate limited. Retrying automatically.', true, retryAfterMs)
  }

  if (code.includes('invalid_api_key') || msg.includes('incorrect api key') || msg.includes('invalid authentication')) {
    return result('AUTH_API_KEY_INVALID', 401, 'Invalid API credentials.', false, null)
  }

  if (
    details.status === 401 || code.includes('token_expired') ||
    msg.includes('token is expired') || msg.includes('sign in again') || msg.includes('unauthorized')
  ) {
    return result('AUTH_CHATGPT_EXPIRED', 401, 'ChatGPT authentication expired. Run Codex login again.', false, null)
  }

  if (code.includes('timeout') || msg.includes('etimedout') || msg.includes('timed out')) {
    return result('TIMEOUT', 504, 'OpenAI request timed out.', true, retryAfterMs)
  }

  if (
    msg.includes('econnrefused') || msg.includes('econnreset') ||
    msg.includes('network error') || msg.includes('fetch failed')
  ) {
    return result('NETWORK_FAILED', 503, 'Network connection failed.', true, retryAfterMs)
  }

  if ((msg.includes('oauth') && msg.includes('unavailable')) || msg.includes('proxy not ready')) {
    return result('OAUTH_UNAVAILABLE', 503, 'OAuth proxy is unavailable.', true, retryAfterMs)
  }

  if ((details.status !== null && details.status >= 500) || code.includes('server_error')) {
    return result('UPSTREAM_5XX', 502, 'OpenAI server error.', true, retryAfterMs)
  }

  if (
    details.status === 400 || code.includes('invalid_request') ||
    msg.includes('invalid parameter') || msg.includes('bad request')
  ) {
    return result('BAD_REQUEST', 400, details.raw || 'Invalid request parameters.', false, null)
  }

  return result('UNKNOWN', 500, details.raw.slice(0, 200) || 'Unknown generation error.', false, null)
}
