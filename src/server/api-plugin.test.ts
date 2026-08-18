import { afterEach, describe, expect, it } from 'vitest'
import { createServer, type Server } from 'http'
import type { AddressInfo } from 'net'
import type { CapabilitiesResponse, GeneratedImage } from '../shared/contracts.ts'
import { buildCapabilities, handleApiRoute } from './api-plugin.ts'
import { JobRepository } from './job-repository.ts'
import { JobRunner } from './job-runner.ts'

const capabilities: CapabilitiesResponse = {
  orchestratorModels: ['gpt-5.6-terra'],
  defaults: { orchestratorModel: 'gpt-5.6-terra' },
  imageBackend: { type: 'managed', label: 'Managed by OpenAI' },
  image: {
    formats: ['png', 'jpeg', 'webp'],
    qualities: ['auto', 'low', 'medium', 'high'],
    backgrounds: ['auto', 'opaque'],
    moderation: ['low', 'auto'],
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
      imageBackend: { type: 'managed' },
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
})
