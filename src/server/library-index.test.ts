import { describe, expect, it } from 'vitest'
import type { ImageMeta } from './file-storage.ts'
import { imageMetaToLibrarySummary } from './library-index.ts'

describe('imageMetaToLibrarySummary', () => {
  it('keeps one original prompt while preserving list and recipe settings', () => {
    const metadata = {
      filename: '1787000000000_image.webp',
      prompt: 'Sent prompt',
      userPrompt: 'Original prompt',
      revisedPrompt: 'Revised prompt',
      mode: 'preserve',
      quality: 'high',
      size: '1024x1232',
      format: 'webp',
      background: 'opaque',
      outputCompression: 82,
      moderation: 'low',
      model: 'gpt-5.6-terra',
      provider: 'oauth-responses',
      workspaceId: 'ws_library',
      createdAt: 1_787_000_000_000,
      usage: null,
      webSearchCalls: 1,
      responseId: 'resp_library',
      warningCodes: ['OUTPUT_SIZE_MISMATCH'],
      promptProvenance: {
        original: 'Original prompt',
        enhanced: null,
        approved: 'Original prompt',
        sent: 'Sent prompt',
        revised: 'Revised prompt',
        mode: 'preserve',
      },
      request: {
        orchestratorModel: 'gpt-5.6-terra',
        quality: 'high',
        size: '1024x1232',
        format: 'webp',
        encodingQuality: 82,
        background: 'opaque',
        moderation: 'low',
        referenceCount: 2,
        useWebSearch: true,
        additionalOrchestratorInstructions: 'Keep the framing.',
      },
      providerOutput: {
        transport: 'oauth_responses_image_generation',
        responseId: 'resp_library',
        imageModel: null,
        width: 1024,
        height: 1536,
        format: 'png',
        usage: null,
        moderationDetails: null,
      },
      storedOutput: {
        filename: '1787000000000_image.webp',
        width: 1024,
        height: 1536,
        format: 'webp',
        encodingQuality: 82,
      },
    } satisfies ImageMeta

    expect(imageMetaToLibrarySummary(metadata)).toEqual({
      filename: '1787000000000_image.webp',
      workspaceId: 'ws_library',
      createdAt: 1_787_000_000_000,
      prompt: 'Original prompt',
      revisedPrompt: 'Revised prompt',
      promptMode: 'preserve',
      orchestratorModel: 'gpt-5.6-terra',
      quality: 'high',
      requestedSize: '1024x1232',
      format: 'webp',
      moderation: 'low',
      background: 'opaque',
      encodingQuality: 82,
      actualWidth: 1024,
      actualHeight: 1536,
      warningCodes: ['OUTPUT_SIZE_MISMATCH'],
      referenceCount: 2,
      useWebSearch: true,
      additionalOrchestratorInstructions: 'Keep the framing.',
    })
  })
})
