type ErrorCode =
  | 'MODERATION_REFUSED'
  | 'AUTH_CHATGPT_EXPIRED'
  | 'AUTH_API_KEY_INVALID'
  | 'NETWORK_FAILED'
  | 'OAUTH_UNAVAILABLE'
  | 'UPSTREAM_5XX'
  | 'SAFETY_REFUSAL'
  | 'UNKNOWN'

type ClassifiedError = {
  code: ErrorCode
  status: number
  message: string
}

/**
 * Classify an error message into a known error category.
 * Used for consistent error responses and client-side handling.
 */
export function classifyError(raw: string): ClassifiedError {
  const msg = raw.toLowerCase()

  if (msg.includes('moderation_blocked') || msg.includes('moderation refused')) {
    return { code: 'MODERATION_REFUSED', status: 422, message: 'Content was blocked by moderation. Try rephrasing your prompt.' }
  }
  if (msg.includes('token is expired') || msg.includes('sign in again')) {
    return { code: 'AUTH_CHATGPT_EXPIRED', status: 401, message: 'Auth token expired. Run: npx @openai/codex login' }
  }
  if (msg.includes('incorrect api key') || msg.includes('invalid authentication')) {
    return { code: 'AUTH_API_KEY_INVALID', status: 401, message: 'Invalid API key. Check your configuration.' }
  }
  if (msg.includes('econnrefused') || msg.includes('econnreset') || msg.includes('network error')) {
    return { code: 'NETWORK_FAILED', status: 503, message: 'Network error. Check your connection.' }
  }
  if ((msg.includes('oauth') && msg.includes('unavailable')) || msg.includes('not ready')) {
    return { code: 'OAUTH_UNAVAILABLE', status: 503, message: 'OAuth proxy is not ready. Please wait or restart.' }
  }
  if (/5\d{2}/.test(msg)) {
    return { code: 'UPSTREAM_5XX', status: 502, message: 'OpenAI returned a server error. Try again shortly.' }
  }

  return { code: 'UNKNOWN', status: 500, message: raw.slice(0, 300) }
}
