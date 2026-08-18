import { describe, expect, it } from 'vitest'
import { migratePersistedParams, useParamStore, validateCustomSize } from './useParamStore.ts'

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
  it('maps the legacy Direct and Auto modes to Preserve and Adaptive', () => {
    expect(migratePersistedParams({
      mode: 'direct',
      model: 'gpt-5.4-mini',
      moderation: 'auto',
      outputCompression: 82,
    })).toMatchObject({
      promptMode: 'preserve',
      orchestratorModel: 'gpt-5.4-mini',
      moderation: 'auto',
      encodingQuality: 82,
    })
    expect(migratePersistedParams({ mode: 'auto', moderation: 'low' })).toMatchObject({
      promptMode: 'adaptive',
      moderation: 'low',
    })
  })

  it('uses Preserve, Terra, and low moderation for a new state', () => {
    expect(migratePersistedParams({})).toMatchObject({
      promptMode: 'preserve',
      orchestratorModel: 'gpt-5.6-terra',
      moderation: 'low',
      useWebSearch: false,
    })
  })

  it('persists Web Search preference while Direct temporarily disables it', () => {
    expect(migratePersistedParams({
      promptMode: 'preserve',
      useWebSearch: true,
    }).useWebSearch).toBe(true)

    useParamStore.setState({ promptMode: 'preserve', useWebSearch: true })
    useParamStore.getState().setPromptMode('direct')
    useParamStore.getState().setPromptMode('adaptive')

    expect(useParamStore.getState().useWebSearch).toBe(true)
    useParamStore.getState().resetAll()
  })

  it('maps the retired Faithful and Assisted modes without losing intent', () => {
    expect(migratePersistedParams({ promptMode: 'faithful', moderation: 'low' })).toMatchObject({
      promptMode: 'direct',
      moderation: 'low',
    })
    expect(migratePersistedParams({ promptMode: 'assisted' })).toMatchObject({
      promptMode: 'adaptive',
      moderation: 'low',
    })
  })

  it('clamps legacy encoding quality to the local encoder range', () => {
    expect(migratePersistedParams({ outputCompression: 0 }).encodingQuality).toBe(1)
    expect(migratePersistedParams({ outputCompression: 101 }).encodingQuality).toBe(100)
  })

  it('keeps the Responses moderation choice across Direct mode', () => {
    useParamStore.setState({ promptMode: 'preserve', moderation: 'auto' })
    useParamStore.getState().setPromptMode('direct')
    useParamStore.getState().setPromptMode('preserve')

    expect(useParamStore.getState().moderation).toBe('auto')
    useParamStore.getState().resetAll()
  })

  it('repairs a stale provider-controlled value when entering Preserve', () => {
    expect(migratePersistedParams({
      promptMode: 'preserve',
      moderation: 'provider_default',
    }).moderation).toBe('low')

    useParamStore.setState({
      promptMode: 'direct',
      moderation: 'provider_default' as never,
    })
    useParamStore.getState().setPromptMode('preserve')

    expect(useParamStore.getState().moderation).toBe('low')
    useParamStore.getState().resetAll()
  })
})
