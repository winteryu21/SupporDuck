import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { existsSync, unlinkSync } from 'fs'
import { randomUUID } from 'crypto'
import { join } from 'path'
import {
  generateRequestSchema,
  type GeneratedImage,
  type LibraryImageSummary,
  type NormalizedCreatePromptRecipe,
} from '../shared/contracts.ts'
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

function libraryImage(
  filename: string,
  createdAt: number,
  overrides: Partial<LibraryImageSummary> = {},
): LibraryImageSummary {
  return {
    filename,
    workspaceId: 'ws_library',
    createdAt,
    prompt: `Prompt for ${filename}`,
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
    ...overrides,
  }
}

function recipe(overrides: Partial<NormalizedCreatePromptRecipe> = {}): NormalizedCreatePromptRecipe {
  return {
    name: 'Studio portrait setup',
    prompt: 'A precise studio portrait',
    settings: {
      promptMode: 'preserve',
      orchestratorModel: 'gpt-5.6-terra',
      quality: 'high',
      size: '1024x1232',
      format: 'png',
      moderation: 'low',
      background: 'auto',
      encodingQuality: null,
      n: 4,
      useQualityGuide: false,
      useStyleGuide: false,
      useWebSearch: true,
      referenceCount: 0,
    },
    source: null,
    ...overrides,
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

  it('creates globally dispatched batch runs in one durable group', () => {
    const repository = new JobRepository(':memory:')
    const batch = repository.createBatch(request({ n: 1 }), 3, 'global')

    expect(batch.jobs).toHaveLength(3)
    expect(batch.jobs.map((job) => job.batch)).toEqual([
      expect.objectContaining({ id: batch.batchId, index: 0, runCount: 3, dispatchPolicy: 'global' }),
      expect.objectContaining({ id: batch.batchId, index: 1, runCount: 3, dispatchPolicy: 'global' }),
      expect.objectContaining({ id: batch.batchId, index: 2, runCount: 3, dispatchPolicy: 'global' }),
    ])

    const claims = [
      repository.claimNextItem(null),
      repository.claimNextItem(batch.jobs[0].id),
      repository.claimNextItem(batch.jobs[1].id),
    ]
    expect(new Set(claims.map((claim) => claim?.jobId))).toEqual(
      new Set(batch.jobs.map((job) => job.id)),
    )
    repository.close()
  })

  it('keeps a batch complete when the recent-job limit cuts through its runs', () => {
    const repository = new JobRepository(':memory:')
    const batch = repository.createBatch(request({ n: 1 }), 3, 'global')

    const listed = repository.listJobs(null, 1)
    expect(listed.map((job) => job.id)).toEqual(batch.jobs.map((job) => job.id).reverse())
    repository.close()
  })

  it('counts all request groups while paging lightweight terminal summaries', () => {
    const repository = new JobRepository(':memory:')
    for (let index = 0; index < 4; index++) {
      const job = repository.createJob(request({ n: 1 }), { id: `complete_${index}` })
      const claim = repository.claimNextItem(null)!
      expect(claim.jobId).toBe(job.id)
      repository.completeItem(claim.itemId, image(`${index}.png`))
    }
    for (let index = 0; index < 3; index++) {
      const job = repository.createJob(request({ n: 1 }), { id: `failed_${index}` })
      const claim = repository.claimNextItem(null)!
      expect(claim.jobId).toBe(job.id)
      repository.failItem(claim.itemId, {
        message: 'Rejected',
        code: 'SAFETY_REFUSAL',
        retryable: false,
      }, null)
    }

    const overview = repository.listRequestGroups(null, 2)
    expect(overview.counts).toEqual({ active: 0, completed: 4, failed: 3 })
    expect(overview.progress).toMatchObject({ total: 7, succeeded: 4, failed: 3 })
    expect(overview.groups.filter((group) => group.filter === 'completed')).toHaveLength(2)
    expect(overview.groups.filter((group) => group.filter === 'failed')).toHaveLength(2)
    expect(overview.nextCursor.completed).not.toBeNull()
    expect(overview.nextCursor.failed).not.toBeNull()

    const older = repository.listRequestGroupPage(
      null,
      'completed',
      overview.nextCursor.completed!,
      2,
    )
    expect(older.groups).toHaveLength(2)
    expect(older.nextCursor).toBeNull()
    repository.close()
  })

  it('reuses idle request summaries and invalidates them on item transitions', () => {
    const repository = new JobRepository(':memory:')
    repository.createJob(request({ n: 1 }), { id: 'cached_summary' })

    const queued = repository.listRequestGroups(null)
    expect(repository.listRequestGroups(null)).toBe(queued)
    expect(queued.progress).toMatchObject({ queued: 1, running: 0 })

    const claim = repository.claimNextItem(null)!
    const running = repository.listRequestGroups(null)
    expect(running).not.toBe(queued)
    expect(running.progress).toMatchObject({ queued: 0, running: 1 })

    repository.completeItem(claim.itemId, image('cached.png'))
    const completed = repository.listRequestGroups(null)
    expect(completed).not.toBe(running)
    expect(completed.progress).toMatchObject({ running: 0, succeeded: 1 })
    repository.close()
  })

  it('classifies a partially successful batch as completed with its aggregate rate inputs', () => {
    const repository = new JobRepository(':memory:')
    const batch = repository.createBatch(request({ n: 1 }), 2, 'global')
    const first = repository.claimNextItem(null)!
    const second = repository.claimNextItem(first.jobId)!
    repository.completeItem(first.itemId, image('success.png'))
    repository.failItem(second.itemId, {
      message: 'Rejected',
      code: 'SAFETY_REFUSAL',
      retryable: false,
    }, null)

    const overview = repository.listRequestGroups(null)
    expect(overview.counts).toEqual({ active: 0, completed: 1, failed: 0 })
    expect(overview.groups).toEqual([
      expect.objectContaining({
        kind: 'batch',
        id: batch.batchId,
        filter: 'completed',
        progress: expect.objectContaining({ total: 2, succeeded: 1, failed: 1 }),
      }),
    ])
    repository.close()
  })

  it('summarizes stored Preserve prompt integrity without reparsing image metadata', () => {
    const repository = new JobRepository(':memory:')
    const job = repository.createJob(request({ n: 3 }), { id: 'job_integrity' })
    const claims = [
      repository.claimNextItem(null)!,
      repository.claimNextItem(job.id)!,
      repository.claimNextItem(job.id)!,
    ]

    repository.completeItem(claims[0].itemId, {
      ...image('unchanged.png'),
      revisedPrompt: 'A test image',
    })
    repository.completeItem(claims[1].itemId, {
      ...image('revised.png'),
      revisedPrompt: 'A revised test image',
    })
    repository.completeItem(claims[2].itemId, image('not-reported.png'))

    expect(repository.listRequestGroups(null).groups[0].integrity).toEqual({
      applicable: true,
      completed: 3,
      unchanged: 1,
      revised: 1,
      notReported: 1,
    })
    repository.close()
  })

  it('holds later run-by-run jobs until the current run is terminal', () => {
    const repository = new JobRepository(':memory:')
    const batch = repository.createBatch(request({ n: 2 }), 2, 'run_by_run')
    const first = repository.claimNextItem(null)!
    const second = repository.claimNextItem(first.jobId)!

    expect(first.jobId).toBe(batch.jobs[0].id)
    expect(second.jobId).toBe(batch.jobs[0].id)
    expect(repository.claimNextItem(second.jobId)).toBeNull()

    repository.completeItem(first.itemId, image('first.png'))
    repository.completeItem(second.itemId, image('second.png'))
    expect(repository.claimNextItem(batch.jobs[0].id)?.jobId).toBe(batch.jobs[1].id)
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

  it('backfills prompt integrity for legacy Direct jobs using Preserve semantics', () => {
    const databasePath = join(process.cwd(), 'node_modules', '.tmp', `jobs-${randomUUID()}.sqlite`)
    try {
      new JobRepository(databasePath).close()
      const database = new Database(databasePath)
      const now = Date.now()
      const legacyRequest = {
        prompt: 'A test image',
        mode: 'direct',
        model: 'gpt-5.6-terra',
        quality: 'high',
        size: '1024x1024',
        format: 'png',
        moderation: 'low',
        background: 'opaque',
        n: 1,
        workspaceId: null,
      }
      database.prepare(`
        INSERT INTO jobs (
          id, workspace_id, prompt, request_json, status, outcome, created_at, updated_at
        ) VALUES ('job_legacy_direct', NULL, 'A test image', ?, 'completed', 'full', ?, ?)
      `).run(JSON.stringify(legacyRequest), now, now)
      database.prepare(`
        INSERT INTO job_items (
          id, job_id, item_index, status, attempt, image_json, completed_at, updated_at
        ) VALUES ('job_legacy_direct_item_0', 'job_legacy_direct', 0, 'completed', 1, ?, ?, ?)
      `).run(JSON.stringify({ ...image('legacy.png'), revisedPrompt: 'A test image' }), now, now)
      database.close()

      const repository = new JobRepository(databasePath)
      expect(repository.getJob('job_legacy_direct')?.request.promptMode).toBe('preserve')
      expect(repository.listRequestGroups(null).groups[0].integrity).toEqual({
        applicable: true,
        completed: 1,
        unchanged: 1,
        revised: 0,
        notReported: 0,
      })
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

  it('stores favorites independently from immutable image metadata', () => {
    const repository = new JobRepository(':memory:')

    expect(repository.listImageFavorites()).toEqual([])
    repository.setImageFavorite(null, 'scratch.png', true)
    repository.setImageFavorite('ws_library', 'workspace.webp', true)
    expect(repository.listImageFavorites()).toEqual(expect.arrayContaining([
      expect.objectContaining({ workspaceId: null, filename: 'scratch.png' }),
      expect.objectContaining({ workspaceId: 'ws_library', filename: 'workspace.webp' }),
    ]))

    repository.setImageFavorite(null, 'scratch.png', false)
    expect(repository.listImageFavorites()).toEqual([
      expect.objectContaining({ workspaceId: 'ws_library', filename: 'workspace.webp' }),
    ])
    repository.close()
  })

  it('indexes a generated image in the same completion transaction', () => {
    const repository = new JobRepository(':memory:')
    const job = repository.createJob(request({
      workspaceId: 'ws_library',
      n: 1,
      additionalOrchestratorInstructions: 'Keep the original composition.',
    }), { id: 'job_library_completion' })
    const claim = repository.claimNextItem(null)
    repository.completeItem(claim!.itemId, image('1787000000000_result.png'))

    expect(repository.getJob(job.id)?.status).toBe('completed')
    expect(repository.listLibraryImages({ workspaceId: 'ws_library' })).toMatchObject({
      total: 1,
      nextCursor: null,
      entries: [expect.objectContaining({
        filename: '1787000000000_result.png',
        prompt: 'A test image',
        additionalOrchestratorInstructions: 'Keep the original composition.',
      })],
    })
    repository.close()
  })

  it('inherits generation organization and queries tags, collections, notes, and scope', () => {
    const repository = new JobRepository(':memory:')
    const portrait = repository.createLibraryTag('Portrait')
    expect(repository.createLibraryTag('  portrait  ').id).toBe(portrait.id)
    const campaign = repository.createLibraryCollection('Spring campaign')
    const job = repository.createJob(request({
      workspaceId: 'ws_library',
      n: 1,
      tagIds: [portrait.id],
      collectionIds: [campaign.id],
    }), { id: 'job_organized_completion' })
    const claim = repository.claimNextItem(null)
    repository.completeItem(claim!.itemId, image('1787000000002_organized.png'))
    repository.upsertLibraryImages([
      libraryImage('other-workspace.png', 100, { workspaceId: 'ws_other' }),
      libraryImage('unorganized.png', 90),
    ])

    expect(repository.getImageOrganization('ws_library', '1787000000002_organized.png')).toEqual({
      tagIds: [portrait.id],
      collectionIds: [campaign.id],
      note: null,
    })
    expect(repository.listLibraryImages({
      workspaceId: 'ws_library',
      tagIds: [portrait.id],
    }).entries).toEqual([
      expect.objectContaining({ filename: '1787000000002_organized.png' }),
    ])
    expect(repository.listLibraryImages({
      workspaceId: 'ws_library',
      untagged: true,
    }).entries.map((entry) => entry.filename)).toEqual(['unorganized.png'])
    expect(repository.listLibraryImages({
      workspaceId: 'ws_library',
      allWorkspaces: true,
    }).total).toBe(3)

    repository.updateImageOrganization({
      images: [{ workspaceId: 'ws_library', filename: '1787000000002_organized.png' }],
      addTagIds: [],
      removeTagIds: [],
      addCollectionIds: [],
      removeCollectionIds: [],
      note: 'Hero option for the launch page',
    })
    expect(repository.listLibraryImages({
      workspaceId: 'ws_library',
      query: 'LAUNCH PAGE',
    }).entries).toEqual([
      expect.objectContaining({
        filename: '1787000000002_organized.png',
        note: 'Hero option for the launch page',
      }),
    ])
    expect(repository.listLibraryTags()).toEqual([
      expect.objectContaining({ id: portrait.id, imageCount: 1 }),
    ])
    expect(repository.listLibraryCollections()).toEqual([
      expect.objectContaining({ id: campaign.id, imageCount: 1 }),
    ])

    repository.markImageDeleted('ws_library', '1787000000002_organized.png')
    expect(repository.getImageOrganization('ws_library', '1787000000002_organized.png')).toEqual({
      tagIds: [],
      collectionIds: [],
      note: null,
    })
    expect(repository.getJob(job.id)?.status).toBe('completed')
    repository.close()
  })

  it('tombstones deleted images without changing completed request progress', () => {
    const repository = new JobRepository(':memory:')
    const filename = '1787000000001_deleted.png'
    const job = repository.createJob(request({
      workspaceId: 'ws_library',
      n: 1,
    }), { id: 'job_deleted_artifact' })
    const claim = repository.claimNextItem(null)
    repository.completeItem(claim!.itemId, image(filename))
    repository.setImageFavorite('ws_library', filename, true)

    const deletion = repository.markImageDeleted('ws_library', filename)
    const deletedJob = repository.getJob(job.id)
    expect(deletion).toMatchObject({
      workspaceId: 'ws_library',
      filename,
      affectedJobIds: [job.id],
      cleanupPending: true,
    })
    expect(deletedJob).toMatchObject({
      status: 'completed',
      outcome: 'full',
      progress: { total: 1, succeeded: 1, failed: 0 },
      images: [],
      items: [expect.objectContaining({
        status: 'completed',
        image: expect.objectContaining({ filename }),
        imageDeletedAt: deletion.deletedAt,
      })],
    })
    expect(repository.listLibraryImages({ workspaceId: 'ws_library' }).total).toBe(0)
    expect(repository.listImageFavorites()).toEqual([])
    expect(repository.listPendingImageDeletions()).toEqual([expect.objectContaining({ filename })])

    repository.upsertLibraryImages([libraryImage(filename, Date.now())])
    expect(repository.listLibraryImages({ workspaceId: 'ws_library' }).total).toBe(0)
    expect(repository.markImageDeleted('ws_library', filename).deletedAt).toBe(deletion.deletedAt)

    repository.finishImageCleanup('ws_library', filename, null)
    expect(repository.listPendingImageDeletions()).toEqual([])
    expect(repository.isImageDeleted('ws_library', filename)).toBe(true)
    expect(repository.hasImageArtifact('ws_library', filename)).toBe(true)
    repository.close()
  })

  it('paginates and searches compact Library rows without cursor gaps', () => {
    const repository = new JobRepository(':memory:')
    repository.upsertLibraryImages([
      libraryImage('same-time-a.png', 300),
      libraryImage('same-time-b.png', 300, { prompt: 'Distinctive copper sculpture' }),
      libraryImage('older.png', 200),
      libraryImage('oldest.png', 100),
    ])

    const first = repository.listLibraryImages({ workspaceId: 'ws_library', limit: 2 })
    expect(first.entries.map((entry) => entry.filename)).toEqual(['same-time-b.png', 'same-time-a.png'])
    expect(first.nextCursor).not.toBeNull()

    const second = repository.listLibraryImages({
      workspaceId: 'ws_library',
      limit: 2,
      cursor: first.nextCursor,
    })
    expect(second.entries.map((entry) => entry.filename)).toEqual(['older.png', 'oldest.png'])
    expect(second.nextCursor).toBeNull()

    const search = repository.listLibraryImages({ workspaceId: 'ws_library', query: 'COPPER' })
    expect(search).toMatchObject({
      total: 1,
      entries: [expect.objectContaining({ filename: 'same-time-b.png' })],
    })
    repository.close()
  })

  it('persists prompt recipes and their source provenance', () => {
    const databasePath = join(process.cwd(), 'node_modules', '.tmp', `library-${randomUUID()}.sqlite`)
    try {
      const firstProcess = new JobRepository(databasePath)
      const created = firstProcess.createPromptRecipe(recipe({
        source: {
          workspaceId: 'ws_library',
          filename: 'source.png',
          promptSource: 'revised',
        },
        settings: {
          ...recipe().settings,
          referenceCount: 2,
        },
      }))
      firstProcess.close()

      const secondProcess = new JobRepository(databasePath)
      expect(secondProcess.listPromptRecipes()).toEqual([
        expect.objectContaining({
          id: created.id,
          name: 'Studio portrait setup',
          source: expect.objectContaining({ promptSource: 'revised' }),
          settings: expect.objectContaining({ referenceCount: 2, n: 4 }),
        }),
      ])
      expect(secondProcess.deletePromptRecipe(created.id)).toBe(true)
      expect(secondProcess.listPromptRecipes()).toEqual([])
      secondProcess.close()
    } finally {
      for (const suffix of ['', '-wal', '-shm']) {
        const path = `${databasePath}${suffix}`
        if (existsSync(path)) unlinkSync(path)
      }
    }
  })
})
