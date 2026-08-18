import { afterEach, describe, expect, it } from 'vitest'
import { createServer, type Server } from 'http'
import type { AddressInfo } from 'net'
import {
  generateRequestSchema,
  type CapabilitiesResponse,
  type GeneratedImage,
} from '../shared/contracts.ts'
import { buildCapabilities, handleApiRoute } from './api-plugin.ts'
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

async function startApi(): Promise<string> {
  repository = new JobRepository(':memory:')
  runner = new JobRunner(repository, async () => unusedImage)
  server = createServer((request, response) => {
    void handleApiRoute(request, response, repository!, runner!, {
      capabilities: async () => capabilities,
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
      body: JSON.stringify({ maxConcurrent: 12 }),
    })
    expect(updated.status).toBe(200)
    await expect(updated.json()).resolves.toEqual({ maxConcurrent: 12 })
    expect(repository?.getSettings()).toEqual({ maxConcurrent: 12 })
    expect(runner?.getMaxConcurrent()).toBe(12)

    const invalid = await fetch(`${baseUrl}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ maxConcurrent: 49 }),
    })
    expect(invalid.status).toBe(400)
  })
})
