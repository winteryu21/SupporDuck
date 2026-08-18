import { describe, expect, it } from 'vitest'
import { validateCustomSize } from './useParamStore.ts'

describe('validateCustomSize', () => {
  it('accepts valid custom dimensions', () => {
    expect(validateCustomSize(1024, 1232)).toBeNull()
  })

  it('requires integer multiples of 16', () => {
    expect(validateCustomSize(1025, 1232)).toBe('Width and height must be multiples of 16')
    expect(validateCustomSize(1024.5, 1232)).toBe('Width and height must be integers')
  })

  it('enforces minimum dimensions and the pixel budget', () => {
    expect(validateCustomSize(240, 1024)).toBe('Minimum dimension is 256px')
    expect(validateCustomSize(4096, 4096)).toContain('exceeds 8.3MP limit')
  })
})
