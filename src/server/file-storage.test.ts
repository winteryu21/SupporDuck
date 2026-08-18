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
  enhancedPrompt: 'Enhanced prompt',
  approvedPrompt: 'User-edited approved prompt',
  sentPrompt: 'User-edited approved prompt',
  revisedPrompt: 'Provider revised prompt',
  promptMode: 'assisted',
  developerPrompt: 'Enhance explicitly',
  developerPromptVersion: 'prompt-enhancer-v1',
  quality: 'low',
  size: '1024x1232',
  format: 'webp',
  background: 'auto',
  encodingQuality: 81,
  moderation: 'provider_default',
  orchestratorModel: 'gpt-5.6-terra',
  requestedImageModel: 'gpt-image-2',
  providerImageModel: null,
  transport: 'oauth_images_generation',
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
  it('separates prompt, request, provider, and stored provenance in schema v3', async () => {
    const providerPng = await makePng(1024, 1536)
    const prepared = await prepareImageForStorage(providerPng, '1024x1232', 'webp', 81)
    const metadata = buildImageMetadata('generated.webp', saveOptions, prepared)

    expect(metadata).toMatchObject({
      schemaVersion: 3,
      promptProvenance: {
        original: '  Original prompt  ',
        enhanced: 'Enhanced prompt',
        approved: 'User-edited approved prompt',
        sent: 'User-edited approved prompt',
        revised: 'Provider revised prompt',
        mode: 'assisted',
      },
      developerInstruction: {
        text: 'Enhance explicitly',
        version: 'prompt-enhancer-v1',
        stage: 'enhancement',
      },
      request: {
        orchestratorModel: 'gpt-5.6-terra',
        imageModel: 'gpt-image-2',
        moderation: 'provider_default',
        size: '1024x1232',
        format: 'webp',
        referenceCount: 2,
      },
      providerOutput: {
        transport: 'oauth_images_generation',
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
