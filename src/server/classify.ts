export type ErrorCode =
  | 'BAD_REQUEST'
  | 'RATE_LIMITED'
  | 'USAGE_LIMIT'
  | 'MODERATION_REFUSED'
  | 'SAFETY_REFUSAL'
  | 'AUTH_CHATGPT_EXPIRED'
  | 'AUTH_API_KEY_INVALID'
  | 'NETWORK_FAILED'
  | 'OAUTH_UNAVAILABLE'
  | 'UPSTREAM_5XX'
  | 'UNKNOWN'

type ClassifiedError = {
  code: ErrorCode
  status: number
  message: string
  retryable: boolean
}

/**
 * Try to extract a meaningful message from JSON embedded in the raw error string.
 * e.g. `OAuth proxy returned 429: {"error":{"type":"usage_limit_reached","message":"..."}}`
 */
function extractJsonMessage(raw: string): string | null {
  const jsonStart = raw.indexOf('{')
  if (jsonStart === -1) return null

  try {
    const parsed = JSON.parse(raw.slice(jsonStart))
    if (parsed?.error?.message) return parsed.error.message as string
    if (parsed?.error?.type) return parsed.error.type as string
    if (parsed?.message) return parsed.message as string
  } catch {
    // Not valid JSON
  }
  return null
}

/**
 * Classify an error message into a known error category.
 * `retryable` indicates whether the client should auto-retry.
 */
export function classifyError(raw: string): ClassifiedError {
  const msg = raw.toLowerCase()
  const jsonMsg = extractJsonMessage(raw)

  // Log raw error for debugging — helps distinguish misclassifications
  console.log(`[classify] raw: ${raw.slice(0, 200)}`)

  // ── SSE stream errors (highest priority — most specific) ─────────
  // Format from stream-parser: "Stream error [code]: message"
  if (msg.includes('stream error')) {
    // Image generation specifically failed (safety/content filter)
    if (msg.includes('image_generation_failed')) {
      return { code: 'SAFETY_REFUSAL', status: 422, retryable: true, message: 'Image generation blocked by safety filter.' }
    }
    // Rate limit hit during stream
    if (msg.includes('rate_limit_error') || msg.includes('rate_limit')) {
      return { code: 'RATE_LIMITED', status: 429, retryable: false, message: 'Rate limited. Please wait and try again.' }
    }
    // OpenAI masks image safety/content filter rejections as server_error
    if (msg.includes('server_error')) {
      return { code: 'SAFETY_REFUSAL', status: 422, retryable: true, message: 'Likely blocked by safety filter.' }
    }
    // Invalid request surfaced via stream
    if (msg.includes('invalid_request_error')) {
      return { code: 'BAD_REQUEST', status: 400, retryable: false, message: jsonMsg ?? 'Invalid request parameters.' }
    }
    // Unknown stream error — retryable since it may be transient
    return { code: 'UPSTREAM_5XX', status: 502, retryable: true, message: `Stream error: ${raw.slice(0, 100)}` }
  }

  // ── HTTP-level errors from OAuth proxy ───────────────────────────

  // Rate limiting (429)
  if (msg.includes('429') || msg.includes('rate_limit') || msg.includes('rate limit')) {
    return { code: 'RATE_LIMITED', status: 429, retryable: false, message: 'Rate limited. Please wait and try again.' }
  }

  // Usage / billing limit
  if (msg.includes('usage_limit') || msg.includes('billing') || msg.includes('quota') || msg.includes('insufficient_quota')) {
    return { code: 'USAGE_LIMIT', status: 429, retryable: false, message: jsonMsg ?? 'Usage limit reached. Check your OpenAI plan.' }
  }

  // Moderation
  if (msg.includes('moderation_blocked') || msg.includes('moderation refused') || msg.includes('content_policy')) {
    return { code: 'MODERATION_REFUSED', status: 422, retryable: true, message: 'Content blocked by moderation.' }
  }

  // Safety refusal (output filter)
  if (msg.includes('safety') || msg.includes('output filter') || msg.includes('refused')) {
    return { code: 'SAFETY_REFUSAL', status: 422, retryable: true, message: 'Blocked by safety filter.' }
  }

  // Auth - token expired
  if (msg.includes('token is expired') || msg.includes('sign in again') || msg.includes('unauthorized')) {
    return { code: 'AUTH_CHATGPT_EXPIRED', status: 401, retryable: false, message: 'Auth expired. Run: npx @openai/codex login' }
  }

  // Auth - invalid key
  if (msg.includes('incorrect api key') || msg.includes('invalid authentication') || msg.includes('invalid_api_key')) {
    return { code: 'AUTH_API_KEY_INVALID', status: 401, retryable: false, message: 'Invalid API key.' }
  }

  // Network failures
  if (msg.includes('econnrefused') || msg.includes('econnreset') || msg.includes('etimedout') || msg.includes('network error') || msg.includes('fetch failed')) {
    return { code: 'NETWORK_FAILED', status: 503, retryable: true, message: 'Network error.' }
  }

  // OAuth proxy not running
  if ((msg.includes('oauth') && msg.includes('unavailable')) || msg.includes('not ready')) {
    return { code: 'OAUTH_UNAVAILABLE', status: 503, retryable: false, message: 'OAuth proxy not ready. Please wait or restart.' }
  }

  // Bad request / input validation (400)
  if (msg.includes('400') || msg.includes('invalid') || msg.includes('compression') || msg.includes('parameter')) {
    return { code: 'BAD_REQUEST', status: 400, retryable: false, message: jsonMsg ?? 'Invalid request parameters.' }
  }

  // Upstream server error (5xx — genuine server failures)
  if (/\b5\d{2}\b/.test(msg) && !msg.includes('port')) {
    return { code: 'UPSTREAM_5XX', status: 502, retryable: true, message: 'OpenAI server error.' }
  }

  // Unknown — prefer extracted JSON message over raw text
  return { code: 'UNKNOWN', status: 500, retryable: false, message: jsonMsg ?? raw.slice(0, 120) }
}
