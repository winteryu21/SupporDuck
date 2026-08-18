import { describe, expect, it } from 'vitest'
import { classifyError } from './classify.ts'

describe('classifyError', () => {
  it('retries rate limits and server failures', () => {
    expect(classifyError(Object.assign(new Error('rate limit'), { status: 429 })).retryable).toBe(true)
    expect(classifyError(Object.assign(new Error('server error'), { status: 503 })).retryable).toBe(true)
  })

  it('does not mistake connection refusal for a safety refusal', () => {
    expect(classifyError(new Error('connect ECONNREFUSED 127.0.0.1:10531'))).toMatchObject({
      code: 'NETWORK_FAILED',
      retryable: true,
    })
  })

  it('distinguishes invalid credentials from an expired ChatGPT token', () => {
    expect(classifyError(Object.assign(new Error('invalid authentication'), {
      status: 401,
      code: 'invalid_api_key',
    }))).toMatchObject({ code: 'AUTH_API_KEY_INVALID', retryable: false })
  })

  it('does not retry moderation or safety failures', () => {
    expect(classifyError(Object.assign(new Error('blocked'), { code: 'moderation_blocked' }))).toMatchObject({
      code: 'MODERATION_REFUSED',
      retryable: false,
    })
    expect(classifyError(new Error('Blocked by safety filter'))).toMatchObject({
      code: 'SAFETY_REFUSAL',
      retryable: false,
    })
  })

  it('keeps Retry-After metadata', () => {
    const error = Object.assign(new Error('rate limit'), { status: 429, retryAfterMs: 12_000 })
    expect(classifyError(error).retryAfterMs).toBe(12_000)
  })
})
