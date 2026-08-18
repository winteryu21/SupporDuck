import { afterEach, describe, expect, it } from 'vitest'
import { createServer, type Server } from 'http'
import type { AddressInfo } from 'net'
import {
  generateRequestSchema,
  type CapabilitiesResponse,
  type GeneratedImage,
} from '../shared/contracts.ts'
import { buildCapabilities, handleApiRoute } from './api-plugin.ts'
import { ProviderError } from './image-gen.ts'
import { JobRepository } from './job-repository.ts'
import { JobRunner } from './job-runner.ts'

const capabilities: CapabilitiesResponse = {
  orchestratorModels: ['gpt-5.6-terra'],
  defaults: { orchestratorModel: 'gpt-5.6-terra' },
  imageBackend: {
    type: 'managed',
    label: 'gpt-image-2',
    model: 'gpt-image-2',
    transport: 'oauth_images',
  },
  image: {
    formats: ['png', 'jpeg', 'webp'],
    qualities: ['auto', 'low', 'medium', 'high'],
    backgrounds: ['auto', 'opaque'],
    moderation: { configurable: false, control: 'provider' },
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

async function startApi(options: {
  enhancePrompt?: (prompt: string) => Promise<string>
} = {}): Promise<string> {
  repository = new JobRepository(':memory:')
  runner = new JobRunner(repository, async () => unusedImage)
  server = createServer((request, response) => {
    void handleApiRoute(request, response, repository!, runner!, {
      capabilities: async () => capabilities,
      enhancePrompt: options.enhancePrompt
        ? async (input) => options.enhancePrompt!(input.prompt)
        : async (input) => `Enhanced: ${input.prompt}`,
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
        model: 'gpt-image-2',
        transport: 'oauth_images',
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
        promptMode: 'faithful',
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

  it('enhances the exact original text without creating a job', async () => {
    let received = ''
    const baseUrl = await startApi({
      enhancePrompt: async (prompt) => {
        received = prompt
        return 'Editable enhanced prompt'
      },
    })
    const original = '  Preserve whitespace\nand line breaks.  '
    const response = await fetch(`${baseUrl}/api/prompts/enhance`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: original,
        orchestratorModel: 'gpt-5.6-terra',
        useQualityGuide: true,
      }),
    })

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      enhancedPrompt: 'Editable enhanced prompt',
      orchestratorModel: 'gpt-5.6-terra',
    })
    expect(received).toBe(original)
    expect(repository?.listJobs(null)).toHaveLength(0)
  })

  it('returns explicit enhancer refusals and rejects unavailable models', async () => {
    const baseUrl = await startApi({
      enhancePrompt: async () => {
        throw new ProviderError('Refused', 422, 'safety_refusal', null)
      },
    })
    const refused = await fetch(`${baseUrl}/api/prompts/enhance`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'Original', orchestratorModel: 'gpt-5.6-terra' }),
    })
    expect(refused.status).toBe(422)
    await expect(refused.json()).resolves.toMatchObject({
      code: 'SAFETY_REFUSAL',
      retryable: false,
    })

    const unsupported = await fetch(`${baseUrl}/api/prompts/enhance`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'Original', orchestratorModel: 'gpt-5.6-sol' }),
    })
    expect(unsupported.status).toBe(400)
    await expect(unsupported.json()).resolves.toMatchObject({
      code: 'UNSUPPORTED_ORCHESTRATOR_MODEL',
    })
  })

  it('restores a legacy request instead of retrying it through the new pipeline', async () => {
    const baseUrl = await startApi()
    repository!.importLegacyJob({
      id: 'job_legacy_review',
      request: generateRequestSchema.parse({
        prompt: 'Legacy original',
        approvedPrompt: 'Legacy enhanced',
        enhancedPrompt: 'Legacy enhanced',
        promptMode: 'assisted',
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
        promptMode: 'assisted',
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
        promptMode: 'faithful',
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

  it('preserves Faithful prompt bytes without requiring an enhancer model', async () => {
    const baseUrl = await startApi()
    const original = '  Exact prompt\nwith trailing space. '
    const created = await fetch(`${baseUrl}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: original,
        approvedPrompt: original,
        promptMode: 'faithful',
        orchestratorModel: 'gpt-5.6-terra',
      }),
    })
    expect(created.status).toBe(202)
    expect(repository?.listJobs(null)[0]).toMatchObject({
      prompt: original,
      request: { prompt: original, approvedPrompt: original },
    })

    const unusedEnhancer = await fetch(`${baseUrl}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: 'Prompt',
        approvedPrompt: 'Prompt',
        promptMode: 'faithful',
        orchestratorModel: 'gpt-5.6-sol',
      }),
    })
    expect(unusedEnhancer.status).toBe(202)

    const unsupportedAssisted = await fetch(`${baseUrl}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: 'Prompt',
        enhancedPrompt: 'Enhanced prompt',
        approvedPrompt: 'Enhanced prompt',
        promptMode: 'assisted',
        orchestratorModel: 'gpt-5.6-sol',
      }),
    })
    expect(unsupportedAssisted.status).toBe(400)
    await expect(unsupportedAssisted.json()).resolves.toMatchObject({
      code: 'UNSUPPORTED_ORCHESTRATOR_MODEL',
    })
  })
})
