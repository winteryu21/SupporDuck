import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { existsSync, unlinkSync } from 'fs'
import { randomUUID } from 'crypto'
import { join } from 'path'
import { generateRequestSchema, type GeneratedImage } from '../shared/contracts.ts'
import { JobRepository } from './job-repository.ts'

function request(overrides: Record<string, unknown> = {}) {
  return generateRequestSchema.parse({
    prompt: 'A test image',
    approvedPrompt: 'A test image',
    promptMode: 'preserve',
    moderation: 'low',
    n: 2,
    background: 'opaque',
    ...overrides,
  })
}

function image(filename: string): GeneratedImage {
  return {
    image: '',
    filename,
    revisedPrompt: null,
    usage: null,
    width: 1024,
    height: 1024,
    format: 'png',
    requestedSize: '1024x1024',
    warningCodes: [],
  }
}

describe('JobRepository', () => {
  it('persists item progress and partial outcomes', () => {
    const repository = new JobRepository(':memory:')
    const job = repository.createJob(request(), { id: 'job_partial' })

    const first = repository.claimNextItem(null)
    const second = repository.claimNextItem(first?.jobId ?? null)
    expect(first?.jobId).toBe(job.id)
    expect(second?.jobId).toBe(job.id)

    repository.completeItem(first!.itemId, image('one.png'))
    repository.failItem(second!.itemId, {
      message: 'Blocked',
      code: 'SAFETY_REFUSAL',
      retryable: false,
    }, null)

    expect(repository.getJob(job.id)).toMatchObject({
      status: 'completed',
      outcome: 'partial',
      progress: { total: 2, succeeded: 1, failed: 1 },
    })
    repository.close()
  })

  it('round-robins work across jobs', () => {
    const repository = new JobRepository(':memory:')
    repository.createJob(request(), { id: 'job_a' })
    repository.createJob(request(), { id: 'job_b' })

    const claims = []
    let lastJobId: string | null = null
    for (let index = 0; index < 4; index++) {
      const claim = repository.claimNextItem(lastJobId)
      claims.push(claim?.jobId)
      lastJobId = claim?.jobId ?? null
    }

    expect(claims).toEqual(['job_a', 'job_b', 'job_a', 'job_b'])
    repository.close()
  })

  it('marks only running items as interrupted after restart', () => {
    const repository = new JobRepository(':memory:')
    const job = repository.createJob(request(), { id: 'job_restart' })
    repository.claimNextItem(null)

    expect(repository.interruptRunningItems()).toBe(1)
    expect(repository.getJob(job.id)).toMatchObject({
      status: 'queued',
      progress: { interrupted: 1, queued: 1 },
    })
    repository.close()
  })

  it('retries only unfinished images from a partial result', () => {
    const repository = new JobRepository(':memory:')
    const job = repository.createJob(request(), { id: 'job_retry_partial' })
    const first = repository.claimNextItem(null)!
    const second = repository.claimNextItem(first.jobId)!
    repository.completeItem(first.itemId, image('preserved.png'))
    repository.failItem(second.itemId, {
      message: 'Temporary server error',
      code: 'UPSTREAM_5XX',
      retryable: true,
    }, null)

    const retried = repository.retryJob(job.id, 'failed')
    expect(retried).toMatchObject({
      sourceJobId: job.id,
      progress: { total: 1, queued: 1 },
    })
    expect(repository.getJob(job.id)?.images[0].filename).toBe('preserved.png')
    repository.close()
  })

  it('recovers persisted running work as interrupted', () => {
    const databasePath = join(process.cwd(), 'node_modules', '.tmp', `jobs-${randomUUID()}.sqlite`)
    try {
      const firstProcess = new JobRepository(databasePath)
      const job = firstProcess.createJob(request({ n: 1 }), { id: 'job_persisted_restart' })
      firstProcess.claimNextItem(null)
      firstProcess.close()

      const secondProcess = new JobRepository(databasePath)
      expect(secondProcess.interruptRunningItems()).toBe(1)
      expect(secondProcess.getJob(job.id)).toMatchObject({
        status: 'interrupted',
        progress: { interrupted: 1 },
      })
      secondProcess.close()
    } finally {
      for (const suffix of ['', '-wal', '-shm']) {
        const path = `${databasePath}${suffix}`
        if (existsSync(path)) unlinkSync(path)
      }
    }
  })

  it('interrupts and normalizes jobs from the previous Images contract', () => {
    const databasePath = join(process.cwd(), 'node_modules', '.tmp', `jobs-${randomUUID()}.sqlite`)
    try {
      new JobRepository(databasePath).close()
      const database = new Database(databasePath)
      const now = Date.now()
      database.prepare(`
        INSERT INTO jobs (
          id, workspace_id, prompt, request_json, status, created_at, updated_at
        ) VALUES (?, NULL, ?, ?, 'queued', ?, ?)
      `).run('job_legacy_pipeline', 'Legacy prompt', JSON.stringify({
        prompt: 'Legacy prompt',
        approvedPrompt: 'Legacy prompt',
        enhancedPrompt: null,
        promptMode: 'faithful',
        orchestratorModel: 'gpt-5.6-terra',
        moderation: 'low',
        format: 'webp',
        encodingQuality: 82,
        pipelineVersion: 'oauth-images-v1',
        n: 1,
      }), now, now)
      database.prepare(`
        INSERT INTO job_items (id, job_id, item_index, status, updated_at)
        VALUES ('job_legacy_pipeline_item_0', 'job_legacy_pipeline', 0, 'queued', ?)
      `).run(now)
      database.close()

      const repository = new JobRepository(databasePath)
      expect(repository.interruptLegacyPipelineItems()).toBe(1)
      expect(repository.getJob('job_legacy_pipeline')).toMatchObject({
        status: 'interrupted',
        errorCode: 'PIPELINE_CHANGED',
        request: {
          prompt: 'Legacy prompt',
          approvedPrompt: 'Legacy prompt',
          promptMode: 'direct',
          moderation: 'provider_default',
          format: 'webp',
          encodingQuality: 82,
        },
        progress: { interrupted: 1 },
      })
      expect(repository.retryJob('job_legacy_pipeline', 'all')).toBeNull()
      repository.close()
    } finally {
      for (const suffix of ['', '-wal', '-shm']) {
        const path = `${databasePath}${suffix}`
        if (existsSync(path)) unlinkSync(path)
      }
    }
  })

  it('persists the global image concurrency setting', () => {
    const databasePath = join(process.cwd(), 'node_modules', '.tmp', `jobs-${randomUUID()}.sqlite`)
    try {
      const firstProcess = new JobRepository(databasePath)
      expect(firstProcess.getSettings()).toEqual({ maxConcurrent: 48 })
      firstProcess.setSettings({ maxConcurrent: 17 })
      firstProcess.close()

      const secondProcess = new JobRepository(databasePath)
      expect(secondProcess.getSettings()).toEqual({ maxConcurrent: 17 })
      secondProcess.close()
    } finally {
      for (const suffix of ['', '-wal', '-shm']) {
        const path = `${databasePath}${suffix}`
        if (existsSync(path)) unlinkSync(path)
      }
    }
  })
})
