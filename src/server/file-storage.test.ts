import { describe, expect, it } from 'vitest'
import sharp from 'sharp'
import {
  buildImageMetadata,
  inspectImageOutput,
  prepareImageForStorage,
  type SaveImageOpts,
} from './file-storage.ts'

async function makePng(width: number, height: number): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 24, g: 48, b: 72, alpha: 1 },
    },
  }).png().toBuffer()
}

const saveOptions: SaveImageOpts = {
  originalPrompt: '  Original prompt  ',
  enhancedPrompt: null,
  approvedPrompt: '  Original prompt  ',
  sentPrompt: '  Original prompt  ',
  revisedPrompt: 'Provider revised prompt',
  promptMode: 'adaptive',
  developerPrompt: 'Orchestrate adaptively',
  developerPromptVersion: 'adaptive-orchestrator-v1',
  quality: 'low',
  size: '1024x1232',
  format: 'webp',
  background: 'auto',
  encodingQuality: 81,
  moderation: 'low',
  orchestratorModel: 'gpt-5.6-terra',
  requestedImageModel: 'managed',
  providerImageModel: null,
  transport: 'oauth_responses_image_generation',
  moderationDetails: { filtered: false },
  referenceCount: 2,
  workspaceId: null,
  usage: { total_tokens: 42 },
  responseId: 'resp_test',
}

describe('inspectImageOutput', () => {
  it('records actual dimensions and format without altering the image', async () => {
    const png = await sharp({
      create: {
        width: 32,
        height: 48,
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      },
    }).png().toBuffer()

    await expect(inspectImageOutput(png, '1024x1232', 'jpeg')).resolves.toEqual({
      width: 32,
      height: 48,
      format: 'png',
      warningCodes: ['OUTPUT_SIZE_MISMATCH', 'OUTPUT_FORMAT_MISMATCH'],
    })
  })

  it('does not flag an auto-size request', async () => {
    const png = await sharp({
      create: {
        width: 16,
        height: 16,
        channels: 3,
        background: { r: 255, g: 255, b: 255 },
      },
    }).png().toBuffer()

    const inspected = await inspectImageOutput(png, 'auto', 'png')
    expect(inspected.warningCodes).toEqual([])
  })
})

describe('prepareImageForStorage', () => {
  it('records a custom-size mismatch without resizing or cropping', async () => {
    const providerPng = await makePng(1024, 1536)
    const prepared = await prepareImageForStorage(providerPng, '1024x1232', 'webp', 81)

    expect(prepared.provider).toEqual({ width: 1024, height: 1536, format: 'png' })
    expect(prepared.stored).toEqual({ width: 1024, height: 1536, format: 'webp' })
    expect(prepared.warningCodes).toEqual(['OUTPUT_SIZE_MISMATCH'])

    const stored = await sharp(prepared.bytes).metadata()
    expect({ width: stored.width, height: stored.height, format: stored.format }).toEqual({
      width: 1024,
      height: 1536,
      format: 'webp',
    })
  })

  it.each(['png', 'jpeg', 'webp'] as const)(
    'encodes locally as %s while preserving dimensions',
    async (requestedFormat) => {
      const providerPng = await makePng(64, 96)
      const prepared = await prepareImageForStorage(providerPng, 'auto', requestedFormat, 76)

      expect(prepared.stored).toEqual({ width: 64, height: 96, format: requestedFormat })
      expect(prepared.warningCodes).toEqual([])
      if (requestedFormat === 'png') expect(prepared.bytes.equals(providerPng)).toBe(true)
    },
  )
})

describe('buildImageMetadata', () => {
  it('separates prompt, request, provider, and stored provenance in schema v4', async () => {
    const providerPng = await makePng(1024, 1536)
    const prepared = await prepareImageForStorage(providerPng, '1024x1232', 'webp', 81)
    const metadata = buildImageMetadata('generated.webp', saveOptions, prepared)

    expect(metadata).toMatchObject({
      schemaVersion: 4,
      promptProvenance: {
        original: '  Original prompt  ',
        enhanced: null,
        approved: '  Original prompt  ',
        sent: '  Original prompt  ',
        revised: 'Provider revised prompt',
        mode: 'adaptive',
      },
      developerInstruction: {
        text: 'Orchestrate adaptively',
        version: 'adaptive-orchestrator-v1',
        stage: 'orchestration',
      },
      request: {
        orchestratorModel: 'gpt-5.6-terra',
        imageModel: 'managed',
        moderation: 'low',
        size: '1024x1232',
        format: 'webp',
        referenceCount: 2,
      },
      providerOutput: {
        transport: 'oauth_responses_image_generation',
        responseId: 'resp_test',
        imageModel: null,
        width: 1024,
        height: 1536,
        format: 'png',
        moderationDetails: { filtered: false },
      },
      storedOutput: {
        filename: 'generated.webp',
        width: 1024,
        height: 1536,
        format: 'webp',
        encodingQuality: 81,
      },
      warningCodes: ['OUTPUT_SIZE_MISMATCH'],
    })
  })
})
