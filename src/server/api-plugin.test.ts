import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServer, type Server } from 'http'
import type { AddressInfo } from 'net'
import {
  generateRequestSchema,
  type CapabilitiesResponse,
  type GeneratedImage,
  type LibraryImageSummary,
} from '../shared/contracts.ts'
import {
  buildCapabilities,
  handleApiRoute,
  type ApiRouteOptions,
} from './api-plugin.ts'
import { buildFileManagerCommand } from './file-manager.ts'
import type { ImageMeta } from './file-storage.ts'
import { JobRepository } from './job-repository.ts'
import { JobRunner } from './job-runner.ts'

const capabilities: CapabilitiesResponse = {
  orchestratorModels: ['gpt-5.6-terra'],
  defaults: { orchestratorModel: 'gpt-5.6-terra' },
  imageBackend: {
    type: 'managed',
    label: 'Managed by OpenAI',
    directModel: 'gpt-image-2',
    transports: {
      direct: 'oauth_images',
      orchestrated: 'oauth_responses',
    },
  },
  tools: {
    webSearch: { supportedModes: ['preserve', 'adaptive'] },
  },
  image: {
    formats: ['png', 'jpeg', 'webp'],
    qualities: ['auto', 'low', 'medium', 'high'],
    backgrounds: ['auto', 'opaque'],
    moderation: {
      direct: { configurable: false, control: 'provider' },
      orchestrated: { configurable: true, values: ['low', 'auto'] },
    },
    maxImages: 8,
    size: {
      maxEdge: 3840,
      minPixels: 655_360,
      maxPixels: 8_294_400,
      maxAspectRatio: 3,
      multiple: 16,
    },
  },
}

const unusedImage: GeneratedImage = {
  image: '',
  filename: 'unused.png',
  revisedPrompt: null,
  usage: null,
  width: 1024,
  height: 1232,
  format: 'png',
  requestedSize: '1024x1232',
  warningCodes: [],
}

let server: Server | null = null
let repository: JobRepository | null = null
let runner: JobRunner | null = null

afterEach(async () => {
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()))
  if (runner) await runner.stop()
  repository?.close()
  server = null
  repository = null
  runner = null
})

async function startApi(options: ApiRouteOptions = {}): Promise<string> {
  repository = new JobRepository(':memory:')
  runner = new JobRunner(repository, async () => unusedImage)
  server = createServer((request, response) => {
    void handleApiRoute(request, response, repository!, runner!, {
      capabilities: async () => capabilities,
      ...options,
    }).then((handled) => {
      if (!handled) {
        response.statusCode = 404
        response.end()
      }
    }).catch((error: unknown) => {
      const failure = error as { status?: unknown; code?: unknown; message?: unknown }
      response.writeHead(typeof failure.status === 'number' ? failure.status : 500, {
        'Content-Type': 'application/json',
      })
      response.end(JSON.stringify({
        error: typeof failure.message === 'string' ? failure.message : 'Request failed',
        code: typeof failure.code === 'string' ? failure.code : 'INTERNAL_ERROR',
      }))
    })
  })
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
  const address = server.address() as AddressInfo
  return `http://127.0.0.1:${address.port}`
}

describe('durable job API', () => {
  it('builds native file-manager commands with Windows file selection', () => {
    const filepath = 'C:\\Users\\Example User\\image.png'
    expect(buildFileManagerCommand(filepath, 'win32')).toEqual({
      command: 'explorer.exe',
      args: ['/select,', filepath],
    })
    expect(buildFileManagerCommand('/Users/example/image.png', 'darwin')).toEqual({
      command: 'open',
      args: ['-R', '/Users/example/image.png'],
    })
    expect(buildFileManagerCommand('/home/example/image.png', 'linux')).toEqual({
      command: 'xdg-open',
      args: ['/home/example'],
    })
  })

  it('opens an image folder only after validating the stored image', async () => {
    const opened: string[] = []
    let failLaunch = false
    const baseUrl = await startApi({
      imageExists: () => true,
      openImageFolder: async (filepath) => {
        if (failLaunch) throw new Error('Explorer unavailable')
        opened.push(filepath)
      },
    })

    const open = () => fetch(`${baseUrl}/api/open-folder`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId: 'ws_test', filename: 'result.png' }),
    })
    const response = await open()
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ ok: true })
    expect(opened).toHaveLength(1)
    expect(opened[0]).toMatch(/[\\/]generated[\\/]ws_test[\\/]result\.png$/)

    failLaunch = true
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const failed = await open()
    errorLog.mockRestore()
    expect(failed.status).toBe(500)
    await expect(failed.json()).resolves.toMatchObject({ code: 'OPEN_FOLDER_FAILED' })
  })

  it('reports only provider orchestrators in Terra, Sol, Luna priority order', () => {
    expect(buildCapabilities([
      'gpt-5.5',
      'gpt-5.6-luna',
      'gpt-image-2',
      'gpt-5.6-sol',
      'gpt-5.6-terra',
    ])).toMatchObject({
      orchestratorModels: [
        'gpt-5.6-terra',
        'gpt-5.6-sol',
        'gpt-5.6-luna',
        'gpt-5.5',
      ],
      defaults: { orchestratorModel: 'gpt-5.6-terra' },
      imageBackend: {
        type: 'managed',
        directModel: 'gpt-image-2',
        transports: {
          direct: 'oauth_images',
          orchestrated: 'oauth_responses',
        },
      },
      tools: {
        webSearch: { supportedModes: ['preserve', 'adaptive'] },
      },
    })
  })

  it('creates, lists, cancels, retries, and removes a job', async () => {
    const baseUrl = await startApi()
    const createResponse = await fetch(`${baseUrl}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: 'A measured studio product photograph',
        approvedPrompt: 'A measured studio product photograph',
        promptMode: 'preserve',
        moderation: 'low',
        orchestratorModel: 'gpt-5.6-terra',
        size: '1024x1232',
        format: 'png',
        n: 2,
        workspaceId: 'ws_test',
      }),
    })
    expect(createResponse.status).toBe(202)
    const created = await createResponse.json() as { jobId: string }

    const listed = await fetch(`${baseUrl}/api/jobs?workspaceId=ws_test`).then((response) => response.json())
    expect(listed.jobs).toHaveLength(1)
    expect(listed.jobs[0].id).toBe(created.jobId)
    expect(listed.jobs[0].status).toBe('queued')
    expect(listed.jobs[0].progress.total).toBe(2)

    const overview = await fetch(`${baseUrl}/api/request-groups?workspaceId=ws_test`)
      .then((response) => response.json())
    expect(overview).toMatchObject({
      counts: { active: 1, completed: 0, failed: 0 },
      progress: { total: 2, queued: 2 },
      groups: [expect.objectContaining({ kind: 'job', id: created.jobId, filter: 'active' })],
    })
    await expect(fetch(`${baseUrl}/api/jobs/${created.jobId}`).then((response) => response.json()))
      .resolves.toMatchObject({ job: { id: created.jobId } })

    const cancelResponse = await fetch(`${baseUrl}/api/jobs/${created.jobId}/cancel`, { method: 'POST' })
    expect(cancelResponse.status).toBe(200)
    const cancelled = await cancelResponse.json()
    expect(cancelled.job.status).toBe('cancelled')

    const retryResponse = await fetch(`${baseUrl}/api/jobs/${created.jobId}/retry`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope: 'failed' }),
    })
    expect(retryResponse.status).toBe(202)
    const retried = await retryResponse.json()
    expect(retried.job.sourceJobId).toBe(created.jobId)
    expect(retried.job.progress.total).toBe(2)

    const deleteResponse = await fetch(`${baseUrl}/api/jobs/${created.jobId}`, { method: 'DELETE' })
    expect(deleteResponse.status).toBe(200)
  })

  it('creates and manages an atomic batch without changing global dispatch', async () => {
    const baseUrl = await startApi()
    const createResponse = await fetch(`${baseUrl}/api/generate-batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        request: {
          prompt: 'One repeated visual study',
          approvedPrompt: 'One repeated visual study',
          promptMode: 'preserve',
          moderation: 'low',
          orchestratorModel: 'gpt-5.6-terra',
          n: 2,
          workspaceId: 'ws_batch',
        },
        runs: 3,
        dispatchPolicy: 'global',
      }),
    })
    expect(createResponse.status).toBe(202)
    const created = await createResponse.json() as { batchId: string; jobIds: string[] }
    expect(created.jobIds).toHaveLength(3)

    const listed = await fetch(`${baseUrl}/api/jobs?workspaceId=ws_batch`).then((response) => response.json())
    expect(listed.jobs).toHaveLength(3)
    expect(listed.jobs).toEqual(expect.arrayContaining([
      expect.objectContaining({
        batch: expect.objectContaining({
          id: created.batchId,
          runCount: 3,
          dispatchPolicy: 'global',
        }),
      }),
    ]))
    await expect(fetch(`${baseUrl}/api/batches/${created.batchId}`).then((response) => response.json()))
      .resolves.toMatchObject({ jobs: expect.arrayContaining([expect.objectContaining({
        batch: expect.objectContaining({ id: created.batchId }),
      })]) })

    const cancelled = await fetch(`${baseUrl}/api/batches/${created.batchId}/cancel`, { method: 'POST' })
    expect(cancelled.status).toBe(200)
    await expect(cancelled.json()).resolves.toMatchObject({
      jobs: expect.arrayContaining([expect.objectContaining({ status: 'cancelled' })]),
    })

    const removed = await fetch(`${baseUrl}/api/batches/${created.batchId}`, { method: 'DELETE' })
    expect(removed.status).toBe(200)
    expect(repository?.listJobs('ws_batch')).toHaveLength(0)
  })

  it('restores a legacy request instead of retrying it through the new pipeline', async () => {
    const baseUrl = await startApi()
    repository!.importLegacyJob({
      id: 'job_legacy_review',
      request: generateRequestSchema.parse({
        prompt: 'Legacy original',
        approvedPrompt: 'Legacy original',
        enhancedPrompt: null,
        promptMode: 'adaptive',
        moderation: 'low',
        orchestratorModel: 'gpt-5.6-terra',
        size: '1024x1232',
        n: 1,
      }),
      status: 'failed',
      images: [],
      requestedCount: 1,
      error: 'Legacy failure',
      createdAt: Date.now(),
    })

    const response = await fetch(`${baseUrl}/api/jobs/job_legacy_review/retry`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope: 'failed' }),
    })
    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({
      code: 'PROMPT_REVIEW_REQUIRED',
      restore: {
        prompt: 'Legacy original',
        promptMode: 'adaptive',
        size: '1024x1232',
      },
    })
    expect(repository?.listJobs(null)).toHaveLength(1)
  })

  it('returns structured validation details without creating work', async () => {
    const baseUrl = await startApi()
    const response = await fetch(`${baseUrl}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: 'test',
        approvedPrompt: 'test',
        promptMode: 'preserve',
        moderation: 'low',
        size: '1025x1232',
      }),
    })
    expect(response.status).toBe(400)
    const error = await response.json()
    expect(error.code).toBe('VALIDATION_ERROR')
    expect(error.details).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: 'size' }),
    ]))
    expect(repository?.listJobs(null)).toHaveLength(0)
  })

  it('preserves Direct prompt bytes without requiring an orchestrator model', async () => {
    const baseUrl = await startApi()
    const original = '  Exact prompt\nwith trailing space. '
    const created = await fetch(`${baseUrl}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: original,
        approvedPrompt: original,
        promptMode: 'direct',
        moderation: 'provider_default',
        orchestratorModel: 'gpt-5.6-terra',
      }),
    })
    expect(created.status).toBe(202)
    expect(repository?.listJobs(null)[0]).toMatchObject({
      prompt: original,
      request: { prompt: original, approvedPrompt: original },
    })

    const unusedOrchestrator = await fetch(`${baseUrl}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: 'Prompt',
        approvedPrompt: 'Prompt',
        promptMode: 'direct',
        moderation: 'provider_default',
        orchestratorModel: 'gpt-5.6-sol',
      }),
    })
    expect(unusedOrchestrator.status).toBe(202)

    const unsupportedAdaptive = await fetch(`${baseUrl}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: 'Prompt',
        enhancedPrompt: null,
        approvedPrompt: 'Prompt',
        promptMode: 'adaptive',
        moderation: 'low',
        orchestratorModel: 'gpt-5.6-sol',
      }),
    })
    expect(unsupportedAdaptive.status).toBe(400)
    await expect(unsupportedAdaptive.json()).resolves.toMatchObject({
      code: 'UNSUPPORTED_ORCHESTRATOR_MODEL',
    })

    const directWithSearch = await fetch(`${baseUrl}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: 'Prompt',
        approvedPrompt: 'Prompt',
        promptMode: 'direct',
        moderation: 'provider_default',
        useWebSearch: true,
      }),
    })
    expect(directWithSearch.status).toBe(400)
    await expect(directWithSearch.json()).resolves.toMatchObject({
      code: 'VALIDATION_ERROR',
      details: expect.arrayContaining([
        expect.objectContaining({ path: 'useWebSearch' }),
      ]),
    })
  })

  it('persists and applies the global image concurrency setting', async () => {
    const baseUrl = await startApi()
    const initial = await fetch(`${baseUrl}/api/settings`).then((response) => response.json())
    expect(initial).toEqual({ maxConcurrent: 48 })

    const updated = await fetch(`${baseUrl}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ maxConcurrent: 128 }),
    })
    expect(updated.status).toBe(200)
    await expect(updated.json()).resolves.toEqual({ maxConcurrent: 128 })
    expect(repository?.getSettings()).toEqual({ maxConcurrent: 128 })
    expect(runner?.getMaxConcurrent()).toBe(128)

    const invalid = await fetch(`${baseUrl}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ maxConcurrent: 129 }),
    })
    expect(invalid.status).toBe(400)
  })

  it('serves compact Library pages with search and index progress', async () => {
    const baseUrl = await startApi({
      libraryIndexState: () => ({ status: 'indexing', indexed: 2, total: 10 }),
    })
    const image = (filename: string, createdAt: number, prompt: string): LibraryImageSummary => ({
      filename,
      workspaceId: 'ws_library',
      createdAt,
      prompt,
      revisedPrompt: null,
      promptMode: 'preserve',
      orchestratorModel: 'gpt-5.6-terra',
      quality: 'high',
      requestedSize: '1024x1232',
      format: 'png',
      moderation: 'low',
      background: 'auto',
      encodingQuality: null,
      actualWidth: 1024,
      actualHeight: 1536,
      warningCodes: ['OUTPUT_SIZE_MISMATCH'],
      referenceCount: 0,
      useWebSearch: false,
      additionalOrchestratorInstructions: null,
      tagIds: [],
      collectionIds: [],
      note: null,
    })
    repository!.upsertLibraryImages([
      image('newest.png', 300, 'Distinctive copper sculpture'),
      image('older.png', 200, 'A quiet landscape'),
    ])

    const response = await fetch(
      `${baseUrl}/api/library/images?workspaceId=ws_library&limit=1&query=COPPER`,
    )
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      total: 1,
      nextCursor: null,
      entries: [expect.objectContaining({ filename: 'newest.png' })],
      index: { status: 'indexing', indexed: 2, total: 10 },
    })

    const invalid = await fetch(
      `${baseUrl}/api/library/images?workspaceId=ws_library&cursor=not-a-cursor`,
    )
    expect(invalid.status).toBe(400)
    await expect(invalid.json()).resolves.toMatchObject({ code: 'INVALID_LIBRARY_QUERY' })
  })

  it('creates and assigns Library collections and tags through the API', async () => {
    const baseUrl = await startApi({ imageExists: () => true })
    repository!.upsertLibraryImages([
      {
        filename: 'organized.png',
        workspaceId: 'ws_library',
        createdAt: 300,
        prompt: 'A clean product portrait',
        revisedPrompt: null,
        promptMode: 'preserve',
        orchestratorModel: 'gpt-5.6-terra',
        quality: 'high',
        requestedSize: '1024x1232',
        format: 'png',
        moderation: 'low',
        background: 'auto',
        encodingQuality: null,
        actualWidth: 1024,
        actualHeight: 1536,
        warningCodes: [],
        referenceCount: 0,
        useWebSearch: false,
        additionalOrchestratorInstructions: null,
        tagIds: [],
        collectionIds: [],
        note: null,
      },
    ])

    const tagResponse = await fetch(`${baseUrl}/api/library/tags`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Product' }),
    })
    const tag = (await tagResponse.json()).tag as { id: string }
    const collectionResponse = await fetch(`${baseUrl}/api/library/collections`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Launch' }),
    })
    const collection = (await collectionResponse.json()).collection as { id: string }

    const update = await fetch(`${baseUrl}/api/library/organization`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        images: [{ workspaceId: 'ws_library', filename: 'organized.png' }],
        addTagIds: [tag.id],
        addCollectionIds: [collection.id],
        note: 'Use on the launch page',
      }),
    })
    expect(update.status).toBe(200)

    const catalog = await fetch(`${baseUrl}/api/library/organization`)
    await expect(catalog.json()).resolves.toMatchObject({
      tags: [expect.objectContaining({ id: tag.id, imageCount: 1 })],
      collections: [expect.objectContaining({ id: collection.id, imageCount: 1 })],
    })
    const imageOrganization = await fetch(
      `${baseUrl}/api/library/organization/image?workspaceId=ws_library&filename=organized.png`,
    )
    await expect(imageOrganization.json()).resolves.toEqual({
      tagIds: [tag.id],
      collectionIds: [collection.id],
      note: 'Use on the launch page',
    })
    const filtered = await fetch(
      `${baseUrl}/api/library/images?workspaceId=ws_library&tagId=${tag.id}`,
    )
    await expect(filtered.json()).resolves.toMatchObject({
      total: 1,
      entries: [expect.objectContaining({ filename: 'organized.png' })],
    })

    const invalidGeneration = await fetch(`${baseUrl}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: 'A test image',
        approvedPrompt: 'A test image',
        promptMode: 'preserve',
        moderation: 'low',
        tagIds: ['tag_missing'],
      }),
    })
    expect(invalidGeneration.status).toBe(400)
    await expect(invalidGeneration.json()).resolves.toMatchObject({ code: 'INVALID_ORGANIZATION' })
  })

  it('permanently deletes an image artifact while retaining its completed request slot', async () => {
    const cleaned: Array<{ workspaceId: string | null; filename: string }> = []
    const baseUrl = await startApi({
      imageExists: () => true,
      deleteImageFiles: async (workspaceId, filename) => {
        cleaned.push({ workspaceId, filename })
      },
    })
    const filename = 'completed-result.png'
    const job = repository!.createJob(generateRequestSchema.parse({
      prompt: 'A completed image to delete',
      approvedPrompt: 'A completed image to delete',
      promptMode: 'preserve',
      moderation: 'low',
      orchestratorModel: 'gpt-5.6-terra',
      workspaceId: 'ws_library',
      n: 1,
    }), { id: 'job_delete_image' })
    const claim = repository!.claimNextItem(null)
    repository!.completeItem(claim!.itemId, { ...unusedImage, filename })
    repository!.setImageFavorite('ws_library', filename, true)

    const response = await fetch(`${baseUrl}/api/library/images`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId: 'ws_library', filename }),
    })
    expect(response.status).toBe(200)
    const deleted = await response.json()
    expect(deleted).toMatchObject({
      ok: true,
      workspaceId: 'ws_library',
      filename,
      affectedJobIds: [job.id],
      cleanupPending: false,
    })
    expect(cleaned).toEqual([{ workspaceId: 'ws_library', filename }])
    expect(repository!.getJob(job.id)).toMatchObject({
      status: 'completed',
      progress: { succeeded: 1, failed: 0 },
      images: [],
      items: [expect.objectContaining({
        image: expect.objectContaining({ filename }),
        imageDeletedAt: deleted.deletedAt,
      })],
    })
    expect(repository!.listImageFavorites()).toEqual([])
    expect(repository!.listLibraryImages({ workspaceId: 'ws_library' }).total).toBe(0)

    const invalid = await fetch(`${baseUrl}/api/library/images`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId: 'ws_library', filename: '../completed-result.png' }),
    })
    expect(invalid.status).toBe(400)
  })

  it('stores favorites and reusable prompt recipes through the library API', async () => {
    const metadata: ImageMeta = {
      schemaVersion: 5,
      filename: 'favorite.png',
      prompt: 'A favorite image',
      userPrompt: 'A favorite image',
      revisedPrompt: null,
      mode: 'preserve',
      quality: 'high',
      size: '1024x1232',
      format: 'png',
      background: 'auto',
      outputCompression: null,
      moderation: 'low',
      model: 'gpt-5.6-terra',
      provider: 'openai',
      workspaceId: 'ws_library',
      createdAt: Date.now(),
      usage: null,
      webSearchCalls: 0,
      responseId: null,
    }
    const baseUrl = await startApi({
      imageExists: () => true,
      loadImageMetadata: async () => metadata,
    })

    const favoriteResponse = await fetch(`${baseUrl}/api/favorites`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        workspaceId: 'ws_library',
        filename: 'favorite.png',
        favorite: true,
      }),
    })
    expect(favoriteResponse.status).toBe(200)
    await expect(fetch(`${baseUrl}/api/favorites`).then((response) => response.json()))
      .resolves.toMatchObject({
        favorites: [expect.objectContaining({
          workspaceId: 'ws_library',
          filename: 'favorite.png',
          entry: expect.objectContaining({ prompt: 'A favorite image' }),
        })],
      })

    const recipeResponse = await fetch(`${baseUrl}/api/recipes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Favorite setup',
        prompt: '  A favorite image\nwith spacing.  ',
        settings: {
          promptMode: 'preserve',
          orchestratorModel: 'gpt-5.6-terra',
          quality: 'high',
          size: '1024x1232',
          format: 'png',
          moderation: 'low',
          background: 'auto',
          encodingQuality: null,
          n: 2,
          useQualityGuide: false,
          useStyleGuide: false,
          useWebSearch: false,
          referenceCount: 0,
        },
        source: {
          workspaceId: 'ws_library',
          filename: 'favorite.png',
          promptSource: 'original',
        },
      }),
    })
    expect(recipeResponse.status).toBe(201)
    const created = await recipeResponse.json() as { recipe: { id: string } }
    await expect(fetch(`${baseUrl}/api/recipes`).then((response) => response.json()))
      .resolves.toMatchObject({
        recipes: [expect.objectContaining({
          name: 'Favorite setup',
          prompt: '  A favorite image\nwith spacing.  ',
        })],
      })

    const deleted = await fetch(`${baseUrl}/api/recipes/${created.recipe.id}`, { method: 'DELETE' })
    expect(deleted.status).toBe(200)
  })
})
