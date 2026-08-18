import Database from 'better-sqlite3'
import { mkdirSync } from 'fs'
import { homedir } from 'os'
import { dirname, join } from 'path'
import { randomBytes } from 'crypto'
import {
  DEFAULT_ORCHESTRATOR_MODEL,
  DEFAULT_IMAGE_CONCURRENCY,
  MAX_IMAGE_CONCURRENCY,
  MIN_IMAGE_CONCURRENCY,
  MAX_AUTO_RETRIES,
  PIPELINE_VERSION,
  generateRequestSchema,
  type GeneratedImage,
  type GenerationJob,
  type GenerationJobItem,
  type JobProgress,
  type JobStatus,
  type NormalizedGenerateRequest,
  type PublicGenerateRequest,
  type PromptMode,
  type ServerSettings,
} from '../shared/contracts.ts'

const DEFAULT_DB_PATH = join(homedir(), '.supporduck', 'supporduck.sqlite')

type JobRow = {
  seq: number
  id: string
  workspace_id: string | null
  prompt: string
  request_json: string
  prepared_prompt: string | null
  status: JobStatus
  outcome: 'full' | 'partial' | null
  error: string | null
  error_code: string | null
  cancel_requested: number
  source_job_id: string | null
  created_at: number
  updated_at: number
}

type ItemRow = {
  id: string
  job_id: string
  item_index: number
  status: JobStatus
  attempt: number
  next_retry_at: number | null
  error: string | null
  error_code: string | null
  retryable: number
  image_json: string | null
  started_at: number | null
  completed_at: number | null
  updated_at: number
}

type ClaimedRow = ItemRow & {
  request_json: string
  prepared_prompt: string | null
}

export type ClaimedJobItem = {
  jobId: string
  itemId: string
  index: number
  attempt: number
  request: NormalizedGenerateRequest
}

export type ItemFailure = {
  message: string
  code: string
  retryable: boolean
}

export type LegacyJobImport = {
  id: string
  request: NormalizedGenerateRequest
  status: 'completed' | 'failed' | 'interrupted'
  images: GeneratedImage[]
  requestedCount: number
  error: string | null
  createdAt: number
}

function createId(prefix: string): string {
  return `${prefix}_${Date.now()}_${randomBytes(3).toString('hex')}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isCurrentPipeline(raw: string): boolean {
  try {
    const value = JSON.parse(raw) as unknown
    return isRecord(value) && value.pipelineVersion === PIPELINE_VERSION
  } catch {
    return false
  }
}

function stringValue(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.length > 0 ? value : fallback
}

/** Normalize persisted v1/v2 request JSON without rewriting the database row. */
function parseRequest(raw: string): NormalizedGenerateRequest {
  const value = JSON.parse(raw) as unknown
  const current = generateRequestSchema.safeParse(value)
  if (current.success) return current.data
  if (!isRecord(value)) throw new Error('Stored generation request is invalid')

  const prompt = stringValue(value.prompt, 'Legacy image request')
  const legacyMode = value.promptMode ?? value.mode
  const promptMode: PromptMode = legacyMode === 'faithful'
    ? 'direct'
    : legacyMode === 'direct' || legacyMode === 'preserve'
      ? 'preserve'
      : 'adaptive'
  const rawBackground = value.background
  const background = rawBackground === 'opaque' ? 'opaque' : 'auto'
  const format = value.format === 'jpeg' || value.format === 'webp' ? value.format : 'png'
  const encodingQuality = typeof value.encodingQuality === 'number'
    ? value.encodingQuality
    : typeof value.outputCompression === 'number' ? value.outputCompression : undefined

  return generateRequestSchema.parse({
    prompt,
    approvedPrompt: prompt,
    enhancedPrompt: null,
    promptMode,
    orchestratorModel: stringValue(
      value.orchestratorModel,
      stringValue(value.model, DEFAULT_ORCHESTRATOR_MODEL),
    ),
    quality: value.quality,
    size: value.size,
    format,
    moderation: promptMode === 'direct'
      ? 'provider_default'
      : value.moderation === 'auto' ? 'auto' : 'low',
    references: Array.isArray(value.references) ? value.references : [],
    background,
    ...(format !== 'png' && encodingQuality !== undefined
      ? { encodingQuality }
      : {}),
    n: value.n,
    workspaceId: typeof value.workspaceId === 'string' ? value.workspaceId : null,
    requestId: typeof value.requestId === 'string' ? value.requestId : undefined,
    useQualityGuide: promptMode === 'adaptive' && value.useQualityGuide === true,
    useStyleGuide: promptMode === 'adaptive' && value.useStyleGuide === true,
    useWebSearch: promptMode !== 'direct' && value.useWebSearch === true,
    pipelineVersion: PIPELINE_VERSION,
  })
}

function parseImage(raw: string | null): GeneratedImage | null {
  return raw ? JSON.parse(raw) as GeneratedImage : null
}

function toPublicRequest(request: NormalizedGenerateRequest): PublicGenerateRequest {
  const { references, ...rest } = request
  return { ...rest, referenceCount: references.length }
}

function emptyProgress(total: number): JobProgress {
  return {
    total,
    succeeded: 0,
    failed: 0,
    running: 0,
    queued: 0,
    retryWaiting: 0,
    cancelled: 0,
    interrupted: 0,
  }
}

/** SQLite control-plane repository for generation jobs and individual image items. */
export class JobRepository {
  private readonly db: Database.Database

  constructor(path = DEFAULT_DB_PATH) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
    this.db = new Database(path)
    this.db.pragma('journal_mode = WAL')
    this.db.pragma('foreign_keys = ON')
    this.migrate()
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS jobs (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        workspace_id TEXT,
        prompt TEXT NOT NULL,
        request_json TEXT NOT NULL,
        prepared_prompt TEXT,
        status TEXT NOT NULL,
        outcome TEXT,
        error TEXT,
        error_code TEXT,
        cancel_requested INTEGER NOT NULL DEFAULT 0,
        source_job_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS job_items (
        id TEXT PRIMARY KEY,
        job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        item_index INTEGER NOT NULL,
        status TEXT NOT NULL,
        attempt INTEGER NOT NULL DEFAULT 0,
        next_retry_at INTEGER,
        error TEXT,
        error_code TEXT,
        retryable INTEGER NOT NULL DEFAULT 0,
        image_json TEXT,
        started_at INTEGER,
        completed_at INTEGER,
        updated_at INTEGER NOT NULL,
        UNIQUE(job_id, item_index)
      );

      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_jobs_workspace_created
        ON jobs(workspace_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_job_items_schedulable
        ON job_items(status, next_retry_at, job_id, item_index);
    `)
  }

  close(): void {
    this.db.close()
  }

  getSettings(): ServerSettings {
    const row = this.db.prepare<[], { value: string }>(
      "SELECT value FROM app_settings WHERE key = 'maxConcurrent'",
    ).get()
    const parsed = row ? Number(row.value) : Number.NaN
    return {
      maxConcurrent: Number.isInteger(parsed) &&
        parsed >= MIN_IMAGE_CONCURRENCY && parsed <= MAX_IMAGE_CONCURRENCY
        ? parsed
        : DEFAULT_IMAGE_CONCURRENCY,
    }
  }

  setSettings(settings: ServerSettings): ServerSettings {
    this.db.prepare(`
      INSERT INTO app_settings (key, value, updated_at)
      VALUES ('maxConcurrent', @value, @now)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `).run({ value: String(settings.maxConcurrent), now: Date.now() })
    return this.getSettings()
  }

  createJob(
    request: NormalizedGenerateRequest,
    options: { id?: string; sourceJobId?: string | null } = {},
  ): GenerationJob {
    const id = options.id ?? request.requestId ?? createId('job')
    const existing = this.getJob(id)
    if (existing) return existing

    const now = Date.now()
    const insert = this.db.transaction(() => {
      this.db.prepare(`
        INSERT INTO jobs (
          id, workspace_id, prompt, request_json, status, source_job_id, created_at, updated_at
        ) VALUES (
          @id, @workspaceId, @prompt, @requestJson, 'queued', @sourceJobId, @now, @now
        )
      `).run({
        id,
        workspaceId: request.workspaceId,
        prompt: request.prompt,
        requestJson: JSON.stringify(request),
        sourceJobId: options.sourceJobId ?? null,
        now,
      })

      const insertItem = this.db.prepare(`
        INSERT INTO job_items (id, job_id, item_index, status, updated_at)
        VALUES (@id, @jobId, @itemIndex, 'queued', @now)
      `)
      for (let index = 0; index < request.n; index++) {
        insertItem.run({ id: `${id}_item_${index}`, jobId: id, itemIndex: index, now })
      }
    })
    insert()

    const job = this.getJob(id)
    if (!job) throw new Error(`Failed to create job ${id}`)
    return job
  }

  /** Import terminal browser-owned jobs once without scheduling upstream work. */
  importLegacyJob(input: LegacyJobImport): GenerationJob {
    const existing = this.getJob(input.id)
    if (existing) return existing

    const request = { ...input.request, n: input.requestedCount, requestId: input.id }
    const now = Date.now()
    const createdAt = Math.min(input.createdAt, now)
    const insert = this.db.transaction(() => {
      this.db.prepare(`
        INSERT INTO jobs (
          id, workspace_id, prompt, request_json, status, created_at, updated_at
        ) VALUES (
          @id, @workspaceId, @prompt, @requestJson, @status, @createdAt, @now
        )
      `).run({
        id: input.id,
        workspaceId: request.workspaceId,
        prompt: request.prompt,
        requestJson: JSON.stringify(request, (key, value) => (
          key === 'pipelineVersion' ? undefined : value
        )),
        status: input.status,
        createdAt,
        now,
      })

      const insertItem = this.db.prepare(`
        INSERT INTO job_items (
          id, job_id, item_index, status, attempt, error, error_code,
          retryable, image_json, completed_at, updated_at
        ) VALUES (
          @id, @jobId, @itemIndex, @status, @attempt, @error, @errorCode,
          0, @imageJson, @completedAt, @now
        )
      `)
      for (let index = 0; index < input.requestedCount; index++) {
        const image = input.images[index] ?? null
        const status: JobStatus = image
          ? 'completed'
          : input.status === 'interrupted' ? 'interrupted' : 'failed'
        const defaultError = status === 'interrupted'
          ? 'Interrupted during browser-owned queue migration'
          : 'Legacy generation did not produce an image'
        insertItem.run({
          id: `${input.id}_item_${index}`,
          jobId: input.id,
          itemIndex: index,
          status,
          attempt: status === 'interrupted' ? 0 : 1,
          error: image ? null : input.error ?? defaultError,
          errorCode: image ? null : status === 'interrupted' ? 'LEGACY_INTERRUPTED' : 'LEGACY_FAILED',
          imageJson: image ? JSON.stringify(image) : null,
          completedAt: createdAt,
          now,
        })
      }
      this.recalculateJob(input.id, now)
    })
    insert()

    const job = this.getJob(input.id)
    if (!job) throw new Error(`Failed to import legacy job ${input.id}`)
    return job
  }

  getJob(id: string): GenerationJob | null {
    const row = this.db.prepare<[{ id: string }], JobRow>(
      'SELECT * FROM jobs WHERE id = @id',
    ).get({ id })
    return row ? this.toJob(row) : null
  }

  listJobs(workspaceId: string | null, limit = 200): GenerationJob[] {
    const rows = workspaceId === null
      ? this.db.prepare<[{ limit: number }], JobRow>(`
          SELECT * FROM jobs WHERE workspace_id IS NULL ORDER BY created_at DESC LIMIT @limit
        `).all({ limit })
      : this.db.prepare<[{ workspaceId: string; limit: number }], JobRow>(`
          SELECT * FROM jobs WHERE workspace_id = @workspaceId ORDER BY created_at DESC LIMIT @limit
        `).all({ workspaceId, limit })
    return rows.map((row) => this.toJob(row))
  }

  getJobsByIds(ids: string[]): Record<string, GenerationJob | null> {
    const result: Record<string, GenerationJob | null> = {}
    for (const id of ids) result[id] = this.getJob(id)
    return result
  }

  getRequest(jobId: string): NormalizedGenerateRequest | null {
    const row = this.db.prepare<[{ id: string }], Pick<JobRow, 'request_json' | 'prepared_prompt'>>(
      'SELECT request_json, prepared_prompt FROM jobs WHERE id = @id',
    ).get({ id: jobId })
    return row ? parseRequest(row.request_json) : null
  }

  isLegacyPipelineJob(jobId: string): boolean {
    const row = this.db.prepare<[{ id: string }], Pick<JobRow, 'request_json'>>(
      'SELECT request_json FROM jobs WHERE id = @id',
    ).get({ id: jobId })
    return Boolean(row && !isCurrentPipeline(row.request_json))
  }

  getPreparedPrompt(jobId: string): string | null {
    const row = this.db.prepare<[{ id: string }], Pick<JobRow, 'prepared_prompt'>>(
      'SELECT prepared_prompt FROM jobs WHERE id = @id',
    ).get({ id: jobId })
    return row?.prepared_prompt ?? null
  }

  getNextRetryAt(): number | null {
    const row = this.db.prepare<[], { next_retry_at: number | null }>(`
      SELECT MIN(ji.next_retry_at) AS next_retry_at
      FROM job_items ji
      JOIN jobs j ON j.id = ji.job_id
      WHERE ji.status = 'retry_wait' AND j.cancel_requested = 0
    `).get()
    return row?.next_retry_at ?? null
  }

  setPreparedPrompt(jobId: string, prompt: string): void {
    this.db.prepare(`
      UPDATE jobs SET prepared_prompt = @prompt, updated_at = @now WHERE id = @jobId
    `).run({ jobId, prompt, now: Date.now() })
  }

  claimNextItem(lastJobId: string | null, now = Date.now()): ClaimedJobItem | null {
    const claim = this.db.transaction((): ClaimedJobItem | null => {
      const row = this.db.prepare<[
        { now: number; lastJobId: string },
      ], ClaimedRow>(`
        SELECT ji.*, j.request_json, j.prepared_prompt
        FROM job_items ji
        JOIN jobs j ON j.id = ji.job_id
        WHERE j.cancel_requested = 0
          AND (
            ji.status = 'queued'
            OR (ji.status = 'retry_wait' AND ji.next_retry_at <= @now)
          )
        ORDER BY
          CASE WHEN ji.job_id = @lastJobId THEN 1 ELSE 0 END,
          j.created_at ASC,
          ji.item_index ASC
        LIMIT 1
      `).get({ now, lastJobId: lastJobId ?? '' })

      if (!row) return null

      const update = this.db.prepare(`
        UPDATE job_items
        SET status = 'running', attempt = attempt + 1, next_retry_at = NULL,
            error = NULL, error_code = NULL, retryable = 0,
            started_at = @now, updated_at = @now
        WHERE id = @id AND status IN ('queued', 'retry_wait')
      `).run({ id: row.id, now })
      if (update.changes !== 1) return null

      this.db.prepare(`
        UPDATE jobs SET status = 'running', outcome = NULL, updated_at = @now WHERE id = @jobId
      `).run({ jobId: row.job_id, now })

      return {
        jobId: row.job_id,
        itemId: row.id,
        index: row.item_index,
        attempt: row.attempt + 1,
        request: parseRequest(row.request_json),
      }
    })
    return claim()
  }

  completeItem(itemId: string, image: GeneratedImage): void {
    const now = Date.now()
    const row = this.db.prepare<[{ id: string }], Pick<ItemRow, 'job_id'>>(
      'SELECT job_id FROM job_items WHERE id = @id',
    ).get({ id: itemId })
    if (!row) return

    this.db.prepare(`
      UPDATE job_items
      SET status = 'completed', image_json = @imageJson, error = NULL, error_code = NULL,
          retryable = 0, next_retry_at = NULL, completed_at = @now, updated_at = @now
      WHERE id = @itemId
    `).run({ itemId, imageJson: JSON.stringify(image), now })
    this.recalculateJob(row.job_id, now)
  }

  failItem(itemId: string, failure: ItemFailure, nextRetryAt: number | null): void {
    const now = Date.now()
    const row = this.db.prepare<[{ id: string }], Pick<ItemRow, 'job_id'>>(
      'SELECT job_id FROM job_items WHERE id = @id',
    ).get({ id: itemId })
    if (!row) return

    this.db.prepare(`
      UPDATE job_items
      SET status = @status, next_retry_at = @nextRetryAt,
          error = @message, error_code = @code, retryable = @retryable,
          completed_at = @completedAt, updated_at = @now
      WHERE id = @itemId
    `).run({
      itemId,
      status: nextRetryAt === null ? 'failed' : 'retry_wait',
      nextRetryAt,
      message: failure.message,
      code: failure.code,
      retryable: failure.retryable ? 1 : 0,
      completedAt: nextRetryAt === null ? now : null,
      now,
    })
    this.recalculateJob(row.job_id, now)
  }

  cancelJob(jobId: string): boolean {
    const now = Date.now()
    const update = this.db.transaction(() => {
      const result = this.db.prepare(`
        UPDATE jobs SET cancel_requested = 1, updated_at = @now
        WHERE id = @jobId AND status NOT IN ('completed', 'failed', 'cancelled', 'interrupted')
      `).run({ jobId, now })
      if (result.changes === 0) return false

      this.db.prepare(`
        UPDATE job_items
        SET status = 'cancelled', completed_at = @now, updated_at = @now,
            error = 'Cancelled by user', error_code = 'CANCELLED', retryable = 0,
            next_retry_at = NULL
        WHERE job_id = @jobId AND status IN ('queued', 'retry_wait')
      `).run({ jobId, now })
      this.recalculateJob(jobId, now)
      return true
    })
    return update()
  }

  markItemCancelled(itemId: string): void {
    const now = Date.now()
    const row = this.db.prepare<[{ id: string }], Pick<ItemRow, 'job_id'>>(
      'SELECT job_id FROM job_items WHERE id = @id',
    ).get({ id: itemId })
    if (!row) return

    this.db.prepare(`
      UPDATE job_items
      SET status = 'cancelled', completed_at = @now, updated_at = @now,
          error = 'Cancelled by user', error_code = 'CANCELLED', retryable = 0
      WHERE id = @itemId
    `).run({ itemId, now })
    this.recalculateJob(row.job_id, now)
  }

  isCancellationRequested(jobId: string): boolean {
    const row = this.db.prepare<[{ id: string }], Pick<JobRow, 'cancel_requested'>>(
      'SELECT cancel_requested FROM jobs WHERE id = @id',
    ).get({ id: jobId })
    return row?.cancel_requested === 1
  }

  interruptRunningItems(): number {
    const now = Date.now()
    const jobRows = this.db.prepare<[], Pick<ItemRow, 'job_id'>>(`
      SELECT DISTINCT job_id FROM job_items WHERE status = 'running'
    `).all()
    const result = this.db.prepare(`
      UPDATE job_items
      SET status = 'interrupted', completed_at = @now, updated_at = @now,
          error = 'Generation was interrupted by a server restart',
          error_code = 'SERVER_RESTART', retryable = 0
      WHERE status = 'running'
    `).run({ now })
    for (const row of jobRows) this.recalculateJob(row.job_id, now)
    return result.changes
  }

  /** Stop active jobs created for the removed Images API pipeline. */
  interruptLegacyPipelineItems(): number {
    const rows = this.db.prepare<[], Pick<JobRow, 'id' | 'request_json'>>(`
      SELECT id, request_json FROM jobs
      WHERE status IN ('queued', 'running', 'retry_wait')
    `).all()
    const legacyJobIds = rows.filter((row) => !isCurrentPipeline(row.request_json)).map((row) => row.id)
    if (legacyJobIds.length === 0) return 0

    const now = Date.now()
    let changed = 0
    const interrupt = this.db.transaction(() => {
      const update = this.db.prepare(`
        UPDATE job_items
        SET status = 'interrupted', completed_at = @now, updated_at = @now,
            error = 'Generation pipeline changed; review the prompt before generating again',
            error_code = 'PIPELINE_CHANGED', retryable = 0, next_retry_at = NULL
        WHERE job_id = @jobId AND status IN ('queued', 'running', 'retry_wait')
      `)
      for (const jobId of legacyJobIds) {
        changed += update.run({ jobId, now }).changes
        this.recalculateJob(jobId, now)
      }
    })
    interrupt()
    return changed
  }

  retryJob(jobId: string, scope: 'failed' | 'all'): GenerationJob | null {
    const row = this.db.prepare<[{ id: string }], Pick<JobRow, 'request_json'>>(
      'SELECT request_json FROM jobs WHERE id = @id',
    ).get({ id: jobId })
    if (!row || !isCurrentPipeline(row.request_json)) return null

    const source = this.getJob(jobId)
    const request = this.getRequest(jobId)
    if (!source || !request) return null

    const count = scope === 'all'
      ? source.progress.total
      : source.items.filter((item) => item.status !== 'completed').length
    if (count === 0) return null

    return this.createJob(
      { ...request, requestId: undefined, n: count },
      { sourceJobId: jobId },
    )
  }

  deleteJob(jobId: string): boolean {
    const result = this.db.prepare(`
      DELETE FROM jobs WHERE id = @jobId
        AND status IN ('completed', 'failed', 'cancelled', 'interrupted')
    `).run({ jobId })
    return result.changes === 1
  }

  private recalculateJob(jobId: string, now: number): void {
    const rows = this.db.prepare<[{ jobId: string }], ItemRow>(`
      SELECT * FROM job_items WHERE job_id = @jobId ORDER BY item_index
    `).all({ jobId })
    if (rows.length === 0) return

    const counts = new Map<JobStatus, number>()
    for (const row of rows) counts.set(row.status, (counts.get(row.status) ?? 0) + 1)
    const count = (status: JobStatus) => counts.get(status) ?? 0
    const succeeded = count('completed')
    const hasActive = count('running') + count('queued') + count('retry_wait') > 0
    const jobRow = this.db.prepare<[{ id: string }], Pick<JobRow, 'cancel_requested'>>(
      'SELECT cancel_requested FROM jobs WHERE id = @id',
    ).get({ id: jobId })

    let status: JobStatus
    if (count('running') > 0) status = 'running'
    else if (count('queued') > 0) status = 'queued'
    else if (count('retry_wait') > 0) status = 'retry_wait'
    else if (count('interrupted') > 0) status = 'interrupted'
    else if (jobRow?.cancel_requested === 1 && count('cancelled') > 0) status = 'cancelled'
    else if (succeeded > 0) status = 'completed'
    else if (count('cancelled') > 0) status = 'cancelled'
    else status = 'failed'

    const outcome = !hasActive && succeeded > 0
      ? (succeeded === rows.length ? 'full' : 'partial')
      : null
    const failedRow = rows.find((row) => row.status !== 'completed' && row.error)

    this.db.prepare(`
      UPDATE jobs
      SET status = @status, outcome = @outcome, error = @error,
          error_code = @errorCode, updated_at = @now
      WHERE id = @jobId
    `).run({
      jobId,
      status,
      outcome,
      error: failedRow?.error ?? null,
      errorCode: failedRow?.error_code ?? null,
      now,
    })
  }

  private toJob(row: JobRow): GenerationJob {
    const itemRows = this.db.prepare<[{ jobId: string }], ItemRow>(`
      SELECT * FROM job_items WHERE job_id = @jobId ORDER BY item_index
    `).all({ jobId: row.id })
    const request = parseRequest(row.request_json)
    const progress = emptyProgress(itemRows.length)
    const items: GenerationJobItem[] = itemRows.map((item): GenerationJobItem => {
      if (item.status === 'completed') progress.succeeded++
      else if (item.status === 'failed') progress.failed++
      else if (item.status === 'running') progress.running++
      else if (item.status === 'queued') progress.queued++
      else if (item.status === 'retry_wait') progress.retryWaiting++
      else if (item.status === 'cancelled') progress.cancelled++
      else if (item.status === 'interrupted') progress.interrupted++

      return {
        id: item.id,
        index: item.item_index,
        status: item.status,
        attempt: item.attempt,
        maxRetries: MAX_AUTO_RETRIES,
        nextRetryAt: item.next_retry_at,
        error: item.error,
        errorCode: item.error_code,
        retryable: item.retryable === 1,
        image: parseImage(item.image_json),
        startedAt: item.started_at,
        completedAt: item.completed_at,
      }
    })
    const images = items.flatMap((item) => item.image ? [item.image] : [])
    const nextRetryTimes = items.flatMap((item) => item.nextRetryAt === null ? [] : [item.nextRetryAt])

    return {
      id: row.id,
      seq: row.seq,
      workspaceId: row.workspace_id,
      prompt: row.prompt,
      request: toPublicRequest(request),
      status: row.status,
      outcome: row.outcome,
      progress,
      items,
      images,
      attempt: Math.max(0, ...items.map((item) => item.attempt)),
      maxRetries: MAX_AUTO_RETRIES,
      nextRetryAt: nextRetryTimes.length > 0 ? Math.min(...nextRetryTimes) : null,
      error: row.error,
      errorCode: row.error_code,
      cancelRequested: row.cancel_requested === 1,
      sourceJobId: row.source_job_id,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }
  }
}
