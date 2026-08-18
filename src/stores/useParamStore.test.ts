import { describe, expect, it } from 'vitest'
import { migratePersistedParams, validateCustomSize } from './useParamStore.ts'

describe('validateCustomSize', () => {
  it('accepts valid custom dimensions', () => {
    expect(validateCustomSize(1024, 1232)).toBeNull()
  })

  it('requires integer multiples of 16', () => {
    expect(validateCustomSize(1025, 1232)).toBe('Width and height must be multiples of 16')
    expect(validateCustomSize(1024.5, 1232)).toBe('Width and height must be integers')
  })

  it('enforces the documented pixel, edge, and aspect-ratio limits', () => {
    expect(validateCustomSize(256, 1024)).toBe('Aspect ratio must not exceed 3:1')
    expect(validateCustomSize(512, 1024)).toBe('Total pixels must be at least 655,360')
    expect(validateCustomSize(4096, 2048)).toBe('Maximum edge length is 3840px')
  })
})

describe('parameter persistence migration', () => {
  it('maps Direct and Auto while retiring unsupported moderation choices', () => {
    expect(migratePersistedParams({
      mode: 'direct',
      model: 'gpt-5.4-mini',
      moderation: 'auto',
      outputCompression: 82,
    })).toMatchObject({
      promptMode: 'faithful',
      orchestratorModel: 'gpt-5.4-mini',
      moderation: 'provider_default',
      encodingQuality: 82,
    })
    expect(migratePersistedParams({ mode: 'auto', moderation: 'low' })).toMatchObject({
      promptMode: 'assisted',
      moderation: 'provider_default',
    })
  })

  it('uses Faithful, Terra, and provider-controlled moderation for a new state', () => {
    expect(migratePersistedParams({})).toMatchObject({
      promptMode: 'faithful',
      orchestratorModel: 'gpt-5.6-terra',
      moderation: 'provider_default',
    })
  })

  it('clamps legacy encoding quality to the local encoder range', () => {
    expect(migratePersistedParams({ outputCompression: 0 }).encodingQuality).toBe(1)
    expect(migratePersistedParams({ outputCompression: 101 }).encodingQuality).toBe(100)
  })
})
