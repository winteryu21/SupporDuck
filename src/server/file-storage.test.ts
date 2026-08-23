import { describe, expect, it } from 'vitest'
import sharp from 'sharp'
import { access, mkdir, rm, writeFile } from 'fs/promises'
import { randomUUID } from 'crypto'
import { join } from 'path'
import {
  buildImageMetadata,
  deleteGeneratedImageFiles,
  getThumbFilename,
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
  developerPromptVersion: 'adaptive-orchestrator-v2',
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
  useWebSearch: true,
  webSearchCalls: 1,
  webSearchSources: [{ url: 'https://example.com/reference', title: 'Reference' }],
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

describe('deleteGeneratedImageFiles', () => {
  it('removes the full-resolution image and current or legacy companion files idempotently', async () => {
    const baseDir = join(process.cwd(), 'node_modules', '.tmp', `delete-image-${randomUUID()}`)
    const workspaceId = 'ws_delete'
    const filename = 'result.png'
    const workspaceDir = join(baseDir, workspaceId)
    const thumb = getThumbFilename(filename)
    const paths = [
      join(workspaceDir, filename),
      join(workspaceDir, '.meta', `${filename}.json`),
      join(workspaceDir, `${filename}.json`),
      join(workspaceDir, '.thumbs', thumb),
      join(workspaceDir, thumb),
    ]

    try {
      await Promise.all([
        mkdir(join(workspaceDir, '.meta'), { recursive: true }),
        mkdir(join(workspaceDir, '.thumbs'), { recursive: true }),
      ])
      await Promise.all(paths.map((path) => writeFile(path, 'test')))

      await deleteGeneratedImageFiles(workspaceId, filename, baseDir)
      await Promise.all(paths.map(async (path) => {
        await expect(access(path)).rejects.toThrow()
      }))
      await expect(deleteGeneratedImageFiles(workspaceId, filename, baseDir)).resolves.toBeUndefined()
    } finally {
      const expectedRoot = join(process.cwd(), 'node_modules', '.tmp')
      if (baseDir.startsWith(expectedRoot)) await rm(baseDir, { recursive: true, force: true })
    }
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
  it('separates prompt, request, provider, search, and stored provenance in schema v5', async () => {
    const providerPng = await makePng(1024, 1536)
    const prepared = await prepareImageForStorage(providerPng, '1024x1232', 'webp', 81)
    const metadata = buildImageMetadata('generated.webp', saveOptions, prepared)

    expect(metadata).toMatchObject({
      schemaVersion: 5,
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
        version: 'adaptive-orchestrator-v2',
        stage: 'orchestration',
      },
      request: {
        orchestratorModel: 'gpt-5.6-terra',
        imageModel: 'managed',
        moderation: 'low',
        size: '1024x1232',
        format: 'webp',
        referenceCount: 2,
        useWebSearch: true,
      },
      providerOutput: {
        transport: 'oauth_responses_image_generation',
        responseId: 'resp_test',
        imageModel: null,
        width: 1024,
        height: 1536,
        format: 'png',
        moderationDetails: { filtered: false },
        webSearchCalls: 1,
        webSearchSources: [{ url: 'https://example.com/reference', title: 'Reference' }],
      },
      storedOutput: {
        filename: 'generated.webp',
        width: 1024,
        height: 1536,
        format: 'webp',
        encodingQuality: 81,
      },
      warningCodes: ['OUTPUT_SIZE_MISMATCH'],
      webSearchCalls: 1,
    })
  })
})
