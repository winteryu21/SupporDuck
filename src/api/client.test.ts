import { afterEach, describe, expect, it, vi } from 'vitest'
import { apiLoadSettings } from './client.ts'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('API errors', () => {
  it('includes the first validation detail in the user-facing message', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      error: 'Generation parameters are invalid',
      code: 'VALIDATION_ERROR',
      details: [{
        path: 'moderation',
        message: 'Preserve and Adaptive modes require low or auto moderation',
      }],
    }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    })))

    await expect(apiLoadSettings()).rejects.toMatchObject({
      message: 'Generation parameters are invalid: moderation: Preserve and Adaptive modes require low or auto moderation',
      code: 'VALIDATION_ERROR',
    })
  })
})
