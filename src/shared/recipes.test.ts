import { describe, expect, it } from 'vitest'
import { recipeToComposerRestore, toRecipeSettings } from './recipes.ts'

describe('prompt recipes', () => {
  it('normalizes Direct settings without carrying unsupported controls', () => {
    expect(toRecipeSettings({
      promptMode: 'direct',
      format: 'png',
      moderation: 'low',
      useQualityGuide: true,
      useStyleGuide: true,
      useWebSearch: true,
      referenceCount: 2,
    })).toMatchObject({
      promptMode: 'direct',
      moderation: 'provider_default',
      encodingQuality: null,
      useQualityGuide: false,
      useStyleGuide: false,
      useWebSearch: false,
      referenceCount: 2,
    })
  })

  it('restores the exact saved prompt and generation settings', () => {
    const prompt = '  Preserve spacing\nand punctuation.  '
    const restore = recipeToComposerRestore({
      id: 'recipe_test',
      name: 'Exact prompt',
      prompt,
      settings: toRecipeSettings({
        promptMode: 'adaptive',
        orchestratorModel: 'gpt-5.6-sol',
        quality: 'high',
        size: '1024x1232',
        format: 'webp',
        encodingQuality: 83,
        moderation: 'auto',
        n: 6,
        useQualityGuide: true,
        useStyleGuide: true,
        useWebSearch: true,
      }),
      source: null,
      createdAt: 1,
      updatedAt: 1,
    })

    expect(restore).toEqual({
      prompt,
      promptMode: 'adaptive',
      orchestratorModel: 'gpt-5.6-sol',
      quality: 'high',
      size: '1024x1232',
      format: 'webp',
      moderation: 'auto',
      background: 'auto',
      encodingQuality: 83,
      n: 6,
      useQualityGuide: true,
      useStyleGuide: true,
      useWebSearch: true,
    })
  })

  it('restores Preserve-only additional orchestrator instructions', () => {
    const settings = toRecipeSettings({
      promptMode: 'preserve',
      additionalOrchestratorInstructions: 'Relay without translating proper nouns.',
    })
    const restore = recipeToComposerRestore({
      id: 'recipe_custom_preserve',
      name: 'Custom Preserve',
      prompt: 'Keep this prompt exact.',
      settings,
      source: null,
      createdAt: 1,
      updatedAt: 1,
    })

    expect(restore.additionalOrchestratorInstructions).toBe(
      'Relay without translating proper nouns.',
    )
  })
})
