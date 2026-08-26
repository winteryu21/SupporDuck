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
  recipeSettingsSchema,
  recipeSourceSchema,
  type BatchDispatchPolicy,
  type GeneratedImage,
  type GenerationBatchRef,
  type GenerationJob,
  type GenerationJobItem,
  type ImageFavorite,
  type ImageOrganizationUpdate,
  type LibraryCollection,
  type LibraryImageOrganization,
  type LibraryImageSummary,
  type LibraryImagesResponse,
  type LibrarySort,
  type LibraryTag,
  type JobProgress,
  type JobStatus,
  type NormalizedCreatePromptRecipe,
  type NormalizedGenerateRequest,
  type PromptRecipe,
  type PublicGenerateRequest,
  type RequestGroupFilter,
  type RequestGroupPageResponse,
  type RequestGroupsResponse,
  type RequestGroupSummary,
  type PromptMode,
  type ServerSettings,
} from '../shared/contracts.ts'
import { classifyPromptIntegrity, type PromptIntegrityStatus } from '../shared/prompt-integrity.ts'

const DEFAULT_DB_PATH = join(homedir(), '.supporduck', 'supporduck.sqlite')

type JobRow = {
  seq: number
  id: string
  workspace_id: string | null
  prompt: string
  request_json: string
  prompt_mode: PromptMode | null
  prepared_prompt: string | null
  status: JobStatus
  outcome: 'full' | 'partial' | null
  error: string | null
  error_code: string | null
  cancel_requested: number
  source_job_id: string | null
  batch_id: string | null
  batch_index: number | null
  item_total: number
  item_succeeded: number
  item_failed: number
  item_running: number
  item_queued: number
  item_retry_waiting: number
  item_cancelled: number
  item_interrupted: number
  item_attempt: number
  item_next_retry_at: number | null
  integrity_completed: number
  integrity_unchanged: number
  integrity_revised: number
  integrity_not_reported: number
  created_at: number
  updated_at: number
}

type BatchRow = {
  seq: number
  id: string
  workspace_id: string | null
  run_count: number
  dispatch_policy: BatchDispatchPolicy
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
  image_deleted_at: number | null
  prompt_integrity: PromptIntegrityStatus | null
  started_at: number | null
  completed_at: number | null
  updated_at: number
}

type ClaimedRow = ItemRow & {
  request_json: string
  prepared_prompt: string | null
}

type FavoriteRow = {
  workspace_id: string
  filename: string
  favorited_at: number
}

type LibraryTagRow = {
  id: string
  name: string
  image_count: number
  created_at: number
  updated_at: number
}

type LibraryCollectionRow = LibraryTagRow

type ImageTombstoneRow = {
  workspace_id: string
  filename: string
  deleted_at: number
  cleanup_pending: number
  cleanup_error: string | null
}

export type PendingImageDeletion = {
  workspaceId: string | null
  filename: string
  deletedAt: number
}

export type ImageDeletionResult = PendingImageDeletion & {
  affectedJobIds: string[]
  cleanupPending: boolean
}

type RecipeRow = {
  id: string
  name: string
  prompt: string
  settings_json: string
  source_json: string | null
  created_at: number
  updated_at: number
}

type LibraryImageRow = {
  id: number
  workspace_id: string
  filename: string
  created_at: number
  prompt: string
  revised_prompt: string | null
  prompt_mode: PromptMode
  orchestrator_model: string | null
  quality: LibraryImageSummary['quality']
  requested_size: string
  format: LibraryImageSummary['format']
  moderation: LibraryImageSummary['moderation']
  background: LibraryImageSummary['background']
  encoding_quality: number | null
  actual_width: number | null
  actual_height: number | null
  warning_codes_json: string
  reference_count: number
  use_web_search: number
  additional_orchestrator_instructions: string | null
  tag_ids_json: string
  collection_ids_json: string
  note: string | null
}

export type LibraryImagePage = Omit<LibraryImagesResponse, 'index'>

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

export type CreatedBatch = {
  batchId: string
  jobs: GenerationJob[]
}

const REQUEST_GROUP_PAGE_SIZE = 50

type RequestGroupRow = {
  group_key: string
  kind: 'job' | 'batch'
  group_id: string
  display_seq: number
  run_count: number
  dispatch_policy: BatchDispatchPolicy | null
  prompt: string
  created_at: number
  updated_at: number
  sort_seq: number
  total: number
  succeeded: number
  failed: number
  running: number
  queued: number
  retry_waiting: number
  cancelled: number
  interrupted: number
  attempt: number | null
  next_retry_at: number | null
  error: string | null
  error_code: string | null
  cancel_requested: number
  integrity_applicable: number
  integrity_completed: number
  integrity_unchanged: number
  integrity_revised: number
  integrity_not_reported: number
  filter: RequestGroupFilter
}

type RequestOverviewRow = RequestGroupRow & {
  active_groups: number
  completed_groups: number
  failed_groups: number
  all_total: number
  all_succeeded: number
  all_failed: number
  all_running: number
  all_queued: number
  all_retry_waiting: number
  all_cancelled: number
  all_interrupted: number
}

function requestGroupCte(workspaceId: string | null): string {
  const workspaceClause = workspaceId === null
    ? 'j.workspace_id IS NULL'
    : 'j.workspace_id = @workspaceId'
  return `
    WITH progress_grouped AS (
      SELECT
        CASE WHEN j.batch_id IS NULL THEN 'job:' || j.id ELSE 'batch:' || j.batch_id END AS group_key,
        CASE WHEN j.batch_id IS NULL THEN 'job' ELSE 'batch' END AS kind,
        COALESCE(j.batch_id, j.id) AS group_id,
        MAX(CASE WHEN j.batch_id IS NULL THEN j.seq ELSE b.seq END) AS display_seq,
        MAX(COALESCE(b.run_count, 1)) AS run_count,
        MAX(b.dispatch_policy) AS dispatch_policy,
        MIN(j.seq) AS prompt_job_seq,
        MIN(COALESCE(b.created_at, j.created_at)) AS created_at,
        MAX(j.updated_at) AS updated_at,
        MAX(j.seq) AS sort_seq,
        SUM(j.item_total) AS total,
        SUM(j.item_succeeded) AS succeeded,
        SUM(j.item_failed) AS failed,
        SUM(j.item_running) AS running,
        SUM(j.item_queued) AS queued,
        SUM(j.item_retry_waiting) AS retry_waiting,
        SUM(j.item_cancelled) AS cancelled,
        SUM(j.item_interrupted) AS interrupted,
        MAX(j.item_attempt) AS attempt,
        MIN(j.item_next_retry_at) AS next_retry_at,
        MAX(CASE WHEN j.error IS NOT NULL THEN j.seq END) AS error_job_seq,
        CASE
          WHEN SUM(CASE WHEN j.status IN ('queued', 'running', 'retry_wait') THEN 1 ELSE 0 END) > 0
            AND SUM(CASE
              WHEN j.status IN ('queued', 'running', 'retry_wait') AND j.cancel_requested = 0 THEN 1
              ELSE 0
            END) = 0
          THEN 1 ELSE 0
        END AS cancel_requested,
        MAX(CASE WHEN j.prompt_mode = 'preserve' THEN 1 ELSE 0 END) AS integrity_applicable,
        SUM(j.integrity_completed) AS integrity_completed,
        SUM(j.integrity_unchanged) AS integrity_unchanged,
        SUM(j.integrity_revised) AS integrity_revised,
        SUM(j.integrity_not_reported) AS integrity_not_reported
      FROM jobs j
      LEFT JOIN job_batches b ON b.id = j.batch_id
      WHERE ${workspaceClause}
      GROUP BY group_key, kind, group_id
    ),
    classified AS (
      SELECT progress_grouped.*,
        CASE
          WHEN running + queued + retry_waiting > 0 THEN 'active'
          WHEN succeeded > 0 THEN 'completed'
          ELSE 'failed'
        END AS filter
      FROM progress_grouped
    )
  `
}

function toRequestGroupSummary(row: RequestGroupRow): RequestGroupSummary {
  return {
    key: row.group_key,
    kind: row.kind,
    id: row.group_id,
    seq: row.display_seq,
    runCount: row.run_count,
    dispatchPolicy: row.dispatch_policy,
    prompt: row.prompt,
    progress: {
      total: row.total,
      succeeded: row.succeeded,
      failed: row.failed,
      running: row.running,
      queued: row.queued,
      retryWaiting: row.retry_waiting,
      cancelled: row.cancelled,
      interrupted: row.interrupted,
    },
    filter: row.filter,
    attempt: row.attempt ?? 0,
    maxRetries: MAX_AUTO_RETRIES,
    nextRetryAt: row.next_retry_at,
    error: row.error,
    errorCode: row.error_code,
    cancelRequested: row.cancel_requested === 1,
    integrity: {
      applicable: row.integrity_applicable === 1,
      completed: row.integrity_completed,
      unchanged: row.integrity_unchanged,
      revised: row.integrity_revised,
      notReported: row.integrity_not_reported,
    },
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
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

function libraryCursor(row: Pick<LibraryImageRow, 'created_at' | 'id'>): string {
  return `${row.created_at}:${row.id}`
}

function parseLibraryCursor(cursor: string): { createdAt: number; id: number } {
  const match = /^(\d+):(\d+)$/.exec(cursor)
  if (!match) throw new RangeError('Invalid Library cursor')
  const createdAt = Number(match[1])
  const id = Number(match[2])
  if (!Number.isSafeInteger(createdAt) || !Number.isSafeInteger(id)) {
    throw new RangeError('Invalid Library cursor')
  }
  return { createdAt, id }
}

function parseStringArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed)
      ? parsed.filter((value): value is string => typeof value === 'string')
      : []
  } catch {
    return []
  }
}

function normalizedLibraryLabel(value: string): string {
  return value.trim().replace(/\s+/g, ' ').normalize('NFKC').toLocaleLowerCase()
}

function toLibraryImageSummary(row: LibraryImageRow): LibraryImageSummary {
  let warningCodes: string[] = []
  try {
    const parsed = JSON.parse(row.warning_codes_json) as unknown
    if (Array.isArray(parsed)) warningCodes = parsed.filter((value): value is string => typeof value === 'string')
  } catch {
    // A damaged warning list must not hide an otherwise valid image.
  }
  return {
    filename: row.filename,
    workspaceId: row.workspace_id || null,
    createdAt: row.created_at,
    prompt: row.prompt,
    revisedPrompt: row.revised_prompt,
    promptMode: row.prompt_mode,
    orchestratorModel: row.orchestrator_model,
    quality: row.quality,
    requestedSize: row.requested_size,
    format: row.format,
    moderation: row.moderation,
    background: row.background,
    encodingQuality: row.encoding_quality,
    actualWidth: row.actual_width,
    actualHeight: row.actual_height,
    warningCodes,
    referenceCount: row.reference_count,
    useWebSearch: row.use_web_search === 1,
    additionalOrchestratorInstructions: row.additional_orchestrator_instructions,
    tagIds: parseStringArray(row.tag_ids_json),
    collectionIds: parseStringArray(row.collection_ids_json),
    note: row.note,
  }
}

function completedImageSummary(
  request: NormalizedGenerateRequest,
  image: GeneratedImage,
  fallbackCreatedAt: number,
): LibraryImageSummary {
  const filenameCreatedAt = Number(image.filename.split('_', 1)[0])
  return {
    filename: image.filename,
    workspaceId: request.workspaceId,
    createdAt: Number.isFinite(filenameCreatedAt) && filenameCreatedAt > 0
      ? filenameCreatedAt
      : fallbackCreatedAt,
    prompt: request.prompt,
    revisedPrompt: image.revisedPrompt,
    promptMode: request.promptMode,
    orchestratorModel: request.promptMode === 'direct' ? null : request.orchestratorModel,
    quality: request.quality,
    requestedSize: image.requestedSize,
    format: image.format ?? request.format,
    moderation: request.moderation,
    background: request.background,
    encodingQuality: request.encodingQuality ?? null,
    actualWidth: image.width,
    actualHeight: image.height,
    warningCodes: image.warningCodes,
    referenceCount: request.references.length,
    useWebSearch: request.useWebSearch,
    additionalOrchestratorInstructions: request.additionalOrchestratorInstructions ?? null,
    tagIds: request.tagIds,
    collectionIds: request.collectionIds,
    note: null,
  }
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
  private readonly requestGroupCache = new Map<string, RequestGroupsResponse>()

  constructor(path = DEFAULT_DB_PATH) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
    this.db = new Database(path)
    this.db.pragma('journal_mode = WAL')
    this.db.pragma('foreign_keys = ON')
    this.migrate()
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS job_batches (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        workspace_id TEXT,
        run_count INTEGER NOT NULL,
        dispatch_policy TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS jobs (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        workspace_id TEXT,
        prompt TEXT NOT NULL,
        request_json TEXT NOT NULL,
        prompt_mode TEXT,
        prepared_prompt TEXT,
        status TEXT NOT NULL,
        outcome TEXT,
        error TEXT,
        error_code TEXT,
        cancel_requested INTEGER NOT NULL DEFAULT 0,
        source_job_id TEXT,
        batch_id TEXT,
        batch_index INTEGER,
        item_total INTEGER NOT NULL DEFAULT 0,
        item_succeeded INTEGER NOT NULL DEFAULT 0,
        item_failed INTEGER NOT NULL DEFAULT 0,
        item_running INTEGER NOT NULL DEFAULT 0,
        item_queued INTEGER NOT NULL DEFAULT 0,
        item_retry_waiting INTEGER NOT NULL DEFAULT 0,
        item_cancelled INTEGER NOT NULL DEFAULT 0,
        item_interrupted INTEGER NOT NULL DEFAULT 0,
        item_attempt INTEGER NOT NULL DEFAULT 0,
        item_next_retry_at INTEGER,
        integrity_completed INTEGER NOT NULL DEFAULT 0,
        integrity_unchanged INTEGER NOT NULL DEFAULT 0,
        integrity_revised INTEGER NOT NULL DEFAULT 0,
        integrity_not_reported INTEGER NOT NULL DEFAULT 0,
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
        image_deleted_at INTEGER,
        prompt_integrity TEXT,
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

      CREATE TABLE IF NOT EXISTS image_favorites (
        workspace_id TEXT NOT NULL,
        filename TEXT NOT NULL,
        favorited_at INTEGER NOT NULL,
        PRIMARY KEY (workspace_id, filename)
      );

      CREATE TABLE IF NOT EXISTS library_tags (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        normalized_name TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS library_collections (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        normalized_name TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS image_tags (
        workspace_id TEXT NOT NULL,
        filename TEXT NOT NULL,
        tag_id TEXT NOT NULL REFERENCES library_tags(id) ON DELETE CASCADE,
        assigned_at INTEGER NOT NULL,
        PRIMARY KEY (workspace_id, filename, tag_id)
      );

      CREATE TABLE IF NOT EXISTS image_collections (
        workspace_id TEXT NOT NULL,
        filename TEXT NOT NULL,
        collection_id TEXT NOT NULL REFERENCES library_collections(id) ON DELETE CASCADE,
        assigned_at INTEGER NOT NULL,
        PRIMARY KEY (workspace_id, filename, collection_id)
      );

      CREATE TABLE IF NOT EXISTS image_notes (
        workspace_id TEXT NOT NULL,
        filename TEXT NOT NULL,
        note TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (workspace_id, filename)
      );

      CREATE TABLE IF NOT EXISTS prompt_recipes (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        prompt TEXT NOT NULL,
        settings_json TEXT NOT NULL,
        source_json TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS library_images (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workspace_id TEXT NOT NULL,
        filename TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        prompt TEXT NOT NULL,
        revised_prompt TEXT,
        prompt_mode TEXT NOT NULL,
        orchestrator_model TEXT,
        quality TEXT NOT NULL,
        requested_size TEXT NOT NULL,
        format TEXT NOT NULL,
        moderation TEXT NOT NULL,
        background TEXT NOT NULL,
        encoding_quality INTEGER,
        actual_width INTEGER,
        actual_height INTEGER,
        warning_codes_json TEXT NOT NULL,
        reference_count INTEGER NOT NULL,
        use_web_search INTEGER NOT NULL,
        additional_orchestrator_instructions TEXT,
        indexed_at INTEGER NOT NULL,
        UNIQUE(workspace_id, filename)
      );

      CREATE TABLE IF NOT EXISTS image_tombstones (
        workspace_id TEXT NOT NULL,
        filename TEXT NOT NULL,
        deleted_at INTEGER NOT NULL,
        cleanup_pending INTEGER NOT NULL DEFAULT 1,
        cleanup_error TEXT,
        PRIMARY KEY (workspace_id, filename)
      );

      CREATE INDEX IF NOT EXISTS idx_jobs_workspace_created
        ON jobs(workspace_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_jobs_workspace_status
        ON jobs(workspace_id, status, seq DESC);
      CREATE INDEX IF NOT EXISTS idx_job_items_schedulable
        ON job_items(status, next_retry_at, job_id, item_index);
      CREATE INDEX IF NOT EXISTS idx_image_favorites_recent
        ON image_favorites(favorited_at DESC);
      CREATE INDEX IF NOT EXISTS idx_image_tags_tag
        ON image_tags(tag_id, workspace_id, filename);
      CREATE INDEX IF NOT EXISTS idx_image_collections_collection
        ON image_collections(collection_id, workspace_id, filename);
      CREATE INDEX IF NOT EXISTS idx_image_notes_image
        ON image_notes(workspace_id, filename);
      CREATE INDEX IF NOT EXISTS idx_prompt_recipes_recent
        ON prompt_recipes(updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_library_images_workspace_newest
        ON library_images(workspace_id, created_at DESC, id DESC);
      CREATE INDEX IF NOT EXISTS idx_image_tombstones_cleanup
        ON image_tombstones(cleanup_pending, deleted_at);
    `)

    const jobColumns = this.db.prepare('PRAGMA table_info(jobs)').all() as Array<{ name: string }>
    const columnNames = new Set(jobColumns.map((column) => column.name))
    if (!columnNames.has('batch_id')) this.db.exec('ALTER TABLE jobs ADD COLUMN batch_id TEXT')
    if (!columnNames.has('batch_index')) this.db.exec('ALTER TABLE jobs ADD COLUMN batch_index INTEGER')
    if (!columnNames.has('prompt_mode')) this.db.exec('ALTER TABLE jobs ADD COLUMN prompt_mode TEXT')
    const progressColumns = {
      item_total: 'INTEGER NOT NULL DEFAULT 0',
      item_succeeded: 'INTEGER NOT NULL DEFAULT 0',
      item_failed: 'INTEGER NOT NULL DEFAULT 0',
      item_running: 'INTEGER NOT NULL DEFAULT 0',
      item_queued: 'INTEGER NOT NULL DEFAULT 0',
      item_retry_waiting: 'INTEGER NOT NULL DEFAULT 0',
      item_cancelled: 'INTEGER NOT NULL DEFAULT 0',
      item_interrupted: 'INTEGER NOT NULL DEFAULT 0',
      item_attempt: 'INTEGER NOT NULL DEFAULT 0',
      item_next_retry_at: 'INTEGER',
      integrity_completed: 'INTEGER NOT NULL DEFAULT 0',
      integrity_unchanged: 'INTEGER NOT NULL DEFAULT 0',
      integrity_revised: 'INTEGER NOT NULL DEFAULT 0',
      integrity_not_reported: 'INTEGER NOT NULL DEFAULT 0',
    } as const
    for (const [name, definition] of Object.entries(progressColumns)) {
      if (!columnNames.has(name)) this.db.exec(`ALTER TABLE jobs ADD COLUMN ${name} ${definition}`)
    }
    const itemColumns = this.db.prepare('PRAGMA table_info(job_items)').all() as Array<{ name: string }>
    const itemColumnNames = new Set(itemColumns.map((column) => column.name))
    if (!itemColumnNames.has('prompt_integrity')) {
      this.db.exec('ALTER TABLE job_items ADD COLUMN prompt_integrity TEXT')
    }
    if (!itemColumnNames.has('image_deleted_at')) {
      this.db.exec('ALTER TABLE job_items ADD COLUMN image_deleted_at INTEGER')
    }
    this.db.exec(`
      UPDATE jobs
      SET prompt_mode = CASE
        WHEN json_extract(request_json, '$.pipelineVersion') = '${PIPELINE_VERSION}'
          THEN json_extract(request_json, '$.promptMode')
        WHEN COALESCE(
          json_extract(request_json, '$.promptMode'),
          json_extract(request_json, '$.mode')
        ) IN ('direct', 'preserve')
          THEN 'preserve'
        WHEN COALESCE(
          json_extract(request_json, '$.promptMode'),
          json_extract(request_json, '$.mode')
        ) = 'faithful'
          THEN 'direct'
        ELSE 'adaptive'
      END
      WHERE prompt_mode IS NULL;

      UPDATE job_items AS ji
      SET prompt_integrity = (
        SELECT CASE
          WHEN COALESCE(json_extract(ji.image_json, '$.revisedPrompt'), '') = '' THEN 'not_reported'
          WHEN json_extract(ji.image_json, '$.revisedPrompt') =
            COALESCE(json_extract(j.request_json, '$.approvedPrompt'), j.prompt)
          THEN 'unchanged'
          ELSE 'revised'
        END
        FROM jobs j
        WHERE j.id = ji.job_id AND j.prompt_mode = 'preserve'
      )
      WHERE ji.prompt_integrity IS NULL
        AND ji.status = 'completed'
        AND ji.image_json IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM jobs j WHERE j.id = ji.job_id AND j.prompt_mode = 'preserve'
        );

      WITH item_progress AS MATERIALIZED (
        SELECT
          job_id,
          COUNT(*) AS total,
          SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS succeeded,
          SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
          SUM(CASE WHEN status = 'running' THEN 1 ELSE 0 END) AS running,
          SUM(CASE WHEN status = 'queued' THEN 1 ELSE 0 END) AS queued,
          SUM(CASE WHEN status = 'retry_wait' THEN 1 ELSE 0 END) AS retry_waiting,
          SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled,
          SUM(CASE WHEN status = 'interrupted' THEN 1 ELSE 0 END) AS interrupted,
          MAX(attempt) AS attempt,
          MIN(next_retry_at) AS next_retry_at,
          SUM(CASE WHEN prompt_integrity IS NOT NULL THEN 1 ELSE 0 END) AS integrity_completed,
          SUM(CASE WHEN prompt_integrity = 'unchanged' THEN 1 ELSE 0 END) AS integrity_unchanged,
          SUM(CASE WHEN prompt_integrity = 'revised' THEN 1 ELSE 0 END) AS integrity_revised,
          SUM(CASE WHEN prompt_integrity = 'not_reported' THEN 1 ELSE 0 END) AS integrity_not_reported
        FROM job_items
        GROUP BY job_id
      )
      UPDATE jobs AS j
      SET
        item_total = progress.total,
        item_succeeded = progress.succeeded,
        item_failed = progress.failed,
        item_running = progress.running,
        item_queued = progress.queued,
        item_retry_waiting = progress.retry_waiting,
        item_cancelled = progress.cancelled,
        item_interrupted = progress.interrupted,
        item_attempt = progress.attempt,
        item_next_retry_at = progress.next_retry_at,
        integrity_completed = progress.integrity_completed,
        integrity_unchanged = progress.integrity_unchanged,
        integrity_revised = progress.integrity_revised,
        integrity_not_reported = progress.integrity_not_reported
      FROM item_progress AS progress
      WHERE j.id = progress.job_id AND (
        j.item_total <> progress.total OR
        j.item_succeeded <> progress.succeeded OR
        j.item_failed <> progress.failed OR
        j.item_running <> progress.running OR
        j.item_queued <> progress.queued OR
        j.item_retry_waiting <> progress.retry_waiting OR
        j.item_cancelled <> progress.cancelled OR
        j.item_interrupted <> progress.interrupted OR
        j.item_attempt <> progress.attempt OR
        j.item_next_retry_at IS NOT progress.next_retry_at OR
        j.integrity_completed <> progress.integrity_completed OR
        j.integrity_unchanged <> progress.integrity_unchanged OR
        j.integrity_revised <> progress.integrity_revised OR
        j.integrity_not_reported <> progress.integrity_not_reported
      );
    `)
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_jobs_batch
        ON jobs(batch_id, batch_index);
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

  listImageFavorites(): ImageFavorite[] {
    const rows = this.db.prepare<[], FavoriteRow>(`
      SELECT favorites.workspace_id, favorites.filename, favorites.favorited_at
      FROM image_favorites favorites
      WHERE NOT EXISTS (
        SELECT 1
        FROM image_tombstones tombstones
        WHERE tombstones.workspace_id = favorites.workspace_id
          AND tombstones.filename = favorites.filename
      )
      ORDER BY favorited_at DESC
    `).all()
    return rows.map((row) => ({
      workspaceId: row.workspace_id || null,
      filename: row.filename,
      favoritedAt: row.favorited_at,
    }))
  }

  setImageFavorite(
    workspaceId: string | null,
    filename: string,
    favorite: boolean,
  ): ImageFavorite | null {
    const key = workspaceId ?? ''
    if (!favorite) {
      this.db.prepare(`
        DELETE FROM image_favorites
        WHERE workspace_id = @workspaceId AND filename = @filename
      `).run({ workspaceId: key, filename })
      return null
    }

    if (this.isImageDeleted(workspaceId, filename)) return null

    const favoritedAt = Date.now()
    this.db.prepare(`
      INSERT INTO image_favorites (workspace_id, filename, favorited_at)
      VALUES (@workspaceId, @filename, @favoritedAt)
      ON CONFLICT(workspace_id, filename) DO UPDATE SET favorited_at = excluded.favorited_at
    `).run({ workspaceId: key, filename, favoritedAt })
    return { workspaceId, filename, favoritedAt }
  }

  listLibraryTags(): LibraryTag[] {
    const rows = this.db.prepare<[], LibraryTagRow>(`
      SELECT
        tags.id,
        tags.name,
        COUNT(images.id) AS image_count,
        tags.created_at,
        tags.updated_at
      FROM library_tags tags
      LEFT JOIN image_tags assignments ON assignments.tag_id = tags.id
      LEFT JOIN library_images images
        ON images.workspace_id = assignments.workspace_id
        AND images.filename = assignments.filename
      GROUP BY tags.id
      ORDER BY lower(tags.name), tags.id
    `).all()
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      imageCount: row.image_count,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }))
  }

  createLibraryTag(name: string): LibraryTag {
    const displayName = name.trim().replace(/\s+/g, ' ')
    const normalizedName = normalizedLibraryLabel(displayName)
    const existing = this.db.prepare<[{ normalizedName: string }], LibraryTagRow>(`
      SELECT id, name, 0 AS image_count, created_at, updated_at
      FROM library_tags
      WHERE normalized_name = @normalizedName
    `).get({ normalizedName })
    if (existing) {
      return {
        id: existing.id,
        name: existing.name,
        imageCount: this.libraryTagImageCount(existing.id),
        createdAt: existing.created_at,
        updatedAt: existing.updated_at,
      }
    }

    const now = Date.now()
    const id = createId('tag')
    this.db.prepare(`
      INSERT INTO library_tags (id, name, normalized_name, created_at, updated_at)
      VALUES (@id, @name, @normalizedName, @now, @now)
    `).run({ id, name: displayName, normalizedName, now })
    return { id, name: displayName, imageCount: 0, createdAt: now, updatedAt: now }
  }

  listLibraryCollections(): LibraryCollection[] {
    const rows = this.db.prepare<[], LibraryCollectionRow>(`
      SELECT
        collections.id,
        collections.name,
        COUNT(images.id) AS image_count,
        collections.created_at,
        collections.updated_at
      FROM library_collections collections
      LEFT JOIN image_collections assignments ON assignments.collection_id = collections.id
      LEFT JOIN library_images images
        ON images.workspace_id = assignments.workspace_id
        AND images.filename = assignments.filename
      GROUP BY collections.id
      ORDER BY lower(collections.name), collections.id
    `).all()
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      imageCount: row.image_count,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }))
  }

  createLibraryCollection(name: string): LibraryCollection {
    const displayName = name.trim().replace(/\s+/g, ' ')
    const normalizedName = normalizedLibraryLabel(displayName)
    const existing = this.db.prepare<[{ normalizedName: string }], LibraryCollectionRow>(`
      SELECT id, name, 0 AS image_count, created_at, updated_at
      FROM library_collections
      WHERE normalized_name = @normalizedName
    `).get({ normalizedName })
    if (existing) {
      return {
        id: existing.id,
        name: existing.name,
        imageCount: this.libraryCollectionImageCount(existing.id),
        createdAt: existing.created_at,
        updatedAt: existing.updated_at,
      }
    }

    const now = Date.now()
    const id = createId('collection')
    this.db.prepare(`
      INSERT INTO library_collections (id, name, normalized_name, created_at, updated_at)
      VALUES (@id, @name, @normalizedName, @now, @now)
    `).run({ id, name: displayName, normalizedName, now })
    return { id, name: displayName, imageCount: 0, createdAt: now, updatedAt: now }
  }

  organizationIdsExist(tagIds: string[], collectionIds: string[]): boolean {
    return this.libraryIdsExist('library_tags', tagIds) &&
      this.libraryIdsExist('library_collections', collectionIds)
  }

  getImageOrganization(
    workspaceId: string | null,
    filename: string,
  ): LibraryImageOrganization {
    const params = { workspaceId: workspaceId ?? '', filename }
    const tagIds = this.db.prepare<typeof params, { id: string }>(`
      SELECT tag_id AS id FROM image_tags
      WHERE workspace_id = @workspaceId AND filename = @filename
      ORDER BY assigned_at, tag_id
    `).all(params).map((row) => row.id)
    const collectionIds = this.db.prepare<typeof params, { id: string }>(`
      SELECT collection_id AS id FROM image_collections
      WHERE workspace_id = @workspaceId AND filename = @filename
      ORDER BY assigned_at, collection_id
    `).all(params).map((row) => row.id)
    const note = this.db.prepare<typeof params, { note: string }>(`
      SELECT note FROM image_notes
      WHERE workspace_id = @workspaceId AND filename = @filename
    `).get(params)?.note ?? null
    return { tagIds, collectionIds, note }
  }

  updateImageOrganization(update: ImageOrganizationUpdate): void {
    const now = Date.now()
    const apply = this.db.transaction(() => {
      const removeTag = this.db.prepare(`
        DELETE FROM image_tags
        WHERE workspace_id = @workspaceId AND filename = @filename AND tag_id = @id
      `)
      const addTag = this.db.prepare(`
        INSERT OR IGNORE INTO image_tags (workspace_id, filename, tag_id, assigned_at)
        SELECT @workspaceId, @filename, id, @now FROM library_tags WHERE id = @id
      `)
      const removeCollection = this.db.prepare(`
        DELETE FROM image_collections
        WHERE workspace_id = @workspaceId AND filename = @filename AND collection_id = @id
      `)
      const addCollection = this.db.prepare(`
        INSERT OR IGNORE INTO image_collections (
          workspace_id, filename, collection_id, assigned_at
        ) SELECT @workspaceId, @filename, id, @now
          FROM library_collections WHERE id = @id
      `)
      const upsertNote = this.db.prepare(`
        INSERT INTO image_notes (workspace_id, filename, note, updated_at)
        VALUES (@workspaceId, @filename, @note, @now)
        ON CONFLICT(workspace_id, filename) DO UPDATE SET
          note = excluded.note,
          updated_at = excluded.updated_at
      `)
      const deleteNote = this.db.prepare(`
        DELETE FROM image_notes WHERE workspace_id = @workspaceId AND filename = @filename
      `)

      for (const image of update.images) {
        const params = { workspaceId: image.workspaceId ?? '', filename: image.filename, now }
        for (const id of update.removeTagIds) removeTag.run({ ...params, id })
        for (const id of update.addTagIds) addTag.run({ ...params, id })
        for (const id of update.removeCollectionIds) removeCollection.run({ ...params, id })
        for (const id of update.addCollectionIds) addCollection.run({ ...params, id })
        if (update.note !== undefined) {
          const note = update.note?.trim() ?? ''
          if (note) upsertNote.run({ ...params, note })
          else deleteNote.run(params)
        }
      }
    })
    apply()
  }

  isImageDeleted(workspaceId: string | null, filename: string): boolean {
    return this.db.prepare<[{ workspaceId: string; filename: string }], ImageTombstoneRow>(`
      SELECT *
      FROM image_tombstones
      WHERE workspace_id = @workspaceId AND filename = @filename
    `).get({ workspaceId: workspaceId ?? '', filename }) !== undefined
  }

  listDeletedImageFilenames(workspaceId: string | null): Set<string> {
    const rows = this.db.prepare<[{ workspaceId: string }], { filename: string }>(`
      SELECT filename
      FROM image_tombstones
      WHERE workspace_id = @workspaceId
    `).all({ workspaceId: workspaceId ?? '' })
    return new Set(rows.map((row) => row.filename))
  }

  hasImageArtifact(workspaceId: string | null, filename: string): boolean {
    const row = this.db.prepare<[{ workspaceId: string; filename: string }], { found: number }>(`
      SELECT 1 AS found
      WHERE EXISTS (
        SELECT 1 FROM image_tombstones
        WHERE workspace_id = @workspaceId AND filename = @filename
      ) OR EXISTS (
        SELECT 1 FROM library_images
        WHERE workspace_id = @workspaceId AND filename = @filename
      ) OR EXISTS (
        SELECT 1
        FROM job_items items
        JOIN jobs ON jobs.id = items.job_id
        WHERE COALESCE(jobs.workspace_id, '') = @workspaceId
          AND items.image_json IS NOT NULL
          AND json_extract(items.image_json, '$.filename') = @filename
      )
    `).get({ workspaceId: workspaceId ?? '', filename })
    return row !== undefined
  }

  markImageDeleted(workspaceId: string | null, filename: string): ImageDeletionResult {
    const workspaceKey = workspaceId ?? ''
    const markDeleted = this.db.transaction(() => {
      const existing = this.db.prepare<
        [{ workspaceId: string; filename: string }],
        ImageTombstoneRow
      >(`
        SELECT * FROM image_tombstones
        WHERE workspace_id = @workspaceId AND filename = @filename
      `).get({ workspaceId: workspaceKey, filename })
      const deletedAt = existing?.deleted_at ?? Date.now()

      this.db.prepare(`
        INSERT INTO image_tombstones (
          workspace_id, filename, deleted_at, cleanup_pending, cleanup_error
        ) VALUES (
          @workspaceId, @filename, @deletedAt, 1, NULL
        )
        ON CONFLICT(workspace_id, filename) DO NOTHING
      `).run({ workspaceId: workspaceKey, filename, deletedAt })

      const affectedRows = this.db.prepare<
        [{ workspaceId: string; filename: string }],
        { id: string }
      >(`
        SELECT DISTINCT jobs.id
        FROM job_items items
        JOIN jobs ON jobs.id = items.job_id
        WHERE COALESCE(jobs.workspace_id, '') = @workspaceId
          AND items.image_json IS NOT NULL
          AND json_extract(items.image_json, '$.filename') = @filename
      `).all({ workspaceId: workspaceKey, filename })

      this.db.prepare(`
        UPDATE job_items
        SET image_deleted_at = @deletedAt
        WHERE id IN (
          SELECT items.id
          FROM job_items items
          JOIN jobs ON jobs.id = items.job_id
          WHERE COALESCE(jobs.workspace_id, '') = @workspaceId
            AND items.image_json IS NOT NULL
            AND json_extract(items.image_json, '$.filename') = @filename
        )
      `).run({ workspaceId: workspaceKey, filename, deletedAt })
      this.db.prepare(`
        DELETE FROM library_images
        WHERE workspace_id = @workspaceId AND filename = @filename
      `).run({ workspaceId: workspaceKey, filename })
      this.db.prepare(`
        DELETE FROM image_favorites
        WHERE workspace_id = @workspaceId AND filename = @filename
      `).run({ workspaceId: workspaceKey, filename })
      this.db.prepare(`
        DELETE FROM image_tags
        WHERE workspace_id = @workspaceId AND filename = @filename
      `).run({ workspaceId: workspaceKey, filename })
      this.db.prepare(`
        DELETE FROM image_collections
        WHERE workspace_id = @workspaceId AND filename = @filename
      `).run({ workspaceId: workspaceKey, filename })
      this.db.prepare(`
        DELETE FROM image_notes
        WHERE workspace_id = @workspaceId AND filename = @filename
      `).run({ workspaceId: workspaceKey, filename })

      return {
        workspaceId,
        filename,
        deletedAt,
        affectedJobIds: affectedRows.map((row) => row.id),
        cleanupPending: existing?.cleanup_pending !== 0,
      }
    })
    return markDeleted()
  }

  listPendingImageDeletions(): PendingImageDeletion[] {
    const rows = this.db.prepare<[], ImageTombstoneRow>(`
      SELECT *
      FROM image_tombstones
      WHERE cleanup_pending = 1
      ORDER BY deleted_at ASC
    `).all()
    return rows.map((row) => ({
      workspaceId: row.workspace_id || null,
      filename: row.filename,
      deletedAt: row.deleted_at,
    }))
  }

  finishImageCleanup(
    workspaceId: string | null,
    filename: string,
    error: string | null,
  ): void {
    this.db.prepare(`
      UPDATE image_tombstones
      SET cleanup_pending = @cleanupPending, cleanup_error = @cleanupError
      WHERE workspace_id = @workspaceId AND filename = @filename
    `).run({
      workspaceId: workspaceId ?? '',
      filename,
      cleanupPending: error === null ? 0 : 1,
      cleanupError: error?.slice(0, 2_000) ?? null,
    })
  }

  listLibraryImageKeys(): Set<string> {
    const rows = this.db.prepare<[], Pick<LibraryImageRow, 'workspace_id' | 'filename'>>(`
      SELECT workspace_id, filename FROM library_images
    `).all()
    return new Set(rows.map((row) => `${row.workspace_id}\u0000${row.filename}`))
  }

  upsertLibraryImages(entries: LibraryImageSummary[]): void {
    if (entries.length === 0) return
    const insert = this.db.transaction((images: LibraryImageSummary[]) => {
      for (const image of images) this.writeLibraryImage(image)
    })
    insert(entries)
  }

  listLibraryImages(options: {
    workspaceId: string | null
    allWorkspaces?: boolean
    cursor?: string | null
    limit?: number
    sort?: LibrarySort
    query?: string
    tagIds?: string[]
    collectionIds?: string[]
    untagged?: boolean
  }): LibraryImagePage {
    const limit = Math.min(200, Math.max(1, Math.trunc(options.limit ?? 100)))
    const sort = options.sort ?? 'newest'
    const params: Record<string, string | number> = {
      workspaceId: options.workspaceId ?? '',
      limit: limit + 1,
    }
    const filters = options.allWorkspaces ? ['1 = 1'] : ['images.workspace_id = @workspaceId']
    const trimmedQuery = options.query?.trim().toLocaleLowerCase() ?? ''
    if (trimmedQuery) {
      filters.push(`(
        instr(lower(images.prompt), @query) > 0 OR
        instr(lower(COALESCE(images.revised_prompt, '')), @query) > 0 OR
        EXISTS (
          SELECT 1 FROM image_notes notes
          WHERE notes.workspace_id = images.workspace_id
            AND notes.filename = images.filename
            AND instr(lower(notes.note), @query) > 0
        ) OR
        EXISTS (
          SELECT 1
          FROM image_tags assignments
          JOIN library_tags tags ON tags.id = assignments.tag_id
          WHERE assignments.workspace_id = images.workspace_id
            AND assignments.filename = images.filename
            AND instr(lower(tags.name), @query) > 0
        ) OR
        EXISTS (
          SELECT 1
          FROM image_collections assignments
          JOIN library_collections collections ON collections.id = assignments.collection_id
          WHERE assignments.workspace_id = images.workspace_id
            AND assignments.filename = images.filename
            AND instr(lower(collections.name), @query) > 0
        )
      )`)
      params.query = trimmedQuery
    }
    const tagIds = [...new Set(options.tagIds ?? [])]
    if (tagIds.length > 0) {
      const placeholders = tagIds.map((id, index) => {
        const name = `tagId${index}`
        params[name] = id
        return `@${name}`
      })
      filters.push(`EXISTS (
        SELECT 1 FROM image_tags assignments
        WHERE assignments.workspace_id = images.workspace_id
          AND assignments.filename = images.filename
          AND assignments.tag_id IN (${placeholders.join(', ')})
      )`)
    }
    const collectionIds = [...new Set(options.collectionIds ?? [])]
    if (collectionIds.length > 0) {
      const placeholders = collectionIds.map((id, index) => {
        const name = `collectionId${index}`
        params[name] = id
        return `@${name}`
      })
      filters.push(`EXISTS (
        SELECT 1 FROM image_collections assignments
        WHERE assignments.workspace_id = images.workspace_id
          AND assignments.filename = images.filename
          AND assignments.collection_id IN (${placeholders.join(', ')})
      )`)
    }
    if (options.untagged) {
      filters.push(`NOT EXISTS (
        SELECT 1 FROM image_tags assignments
        WHERE assignments.workspace_id = images.workspace_id
          AND assignments.filename = images.filename
      ) AND NOT EXISTS (
        SELECT 1 FROM image_collections assignments
        WHERE assignments.workspace_id = images.workspace_id
          AND assignments.filename = images.filename
      )`)
    }
    const countFilters = [...filters]
    if (options.cursor) {
      const cursor = parseLibraryCursor(options.cursor)
      params.cursorCreatedAt = cursor.createdAt
      params.cursorId = cursor.id
      filters.push(sort === 'newest'
        ? '(images.created_at < @cursorCreatedAt OR (images.created_at = @cursorCreatedAt AND images.id < @cursorId))'
        : '(images.created_at > @cursorCreatedAt OR (images.created_at = @cursorCreatedAt AND images.id > @cursorId))')
    }
    const direction = sort === 'newest' ? 'DESC' : 'ASC'
    const rows = this.db.prepare(`
      SELECT
        images.*,
        COALESCE((
          SELECT json_group_array(assignments.tag_id)
          FROM image_tags assignments
          WHERE assignments.workspace_id = images.workspace_id
            AND assignments.filename = images.filename
        ), '[]') AS tag_ids_json,
        COALESCE((
          SELECT json_group_array(assignments.collection_id)
          FROM image_collections assignments
          WHERE assignments.workspace_id = images.workspace_id
            AND assignments.filename = images.filename
        ), '[]') AS collection_ids_json,
        (
          SELECT notes.note
          FROM image_notes notes
          WHERE notes.workspace_id = images.workspace_id
            AND notes.filename = images.filename
        ) AS note
      FROM library_images images
      WHERE ${filters.join(' AND ')}
      ORDER BY images.created_at ${direction}, images.id ${direction}
      LIMIT @limit
    `).all(params) as LibraryImageRow[]
    const page = rows.slice(0, limit)
    const count = this.db.prepare(`
      SELECT COUNT(*) AS total FROM library_images images
      WHERE ${countFilters.join(' AND ')}
    `).get(params) as { total: number }
    return {
      entries: page.map(toLibraryImageSummary),
      nextCursor: rows.length > limit && page.length > 0 ? libraryCursor(page[page.length - 1]) : null,
      total: count.total,
    }
  }

  listPromptRecipes(): PromptRecipe[] {
    const rows = this.db.prepare<[], RecipeRow>(`
      SELECT * FROM prompt_recipes ORDER BY updated_at DESC
    `).all()
    return rows.flatMap((row) => {
      try {
        return [this.toPromptRecipe(row)]
      } catch (error) {
        console.warn(`[library] Ignoring invalid recipe ${row.id}:`, error)
        return []
      }
    })
  }

  createPromptRecipe(input: NormalizedCreatePromptRecipe): PromptRecipe {
    const id = createId('recipe')
    const now = Date.now()
    this.db.prepare(`
      INSERT INTO prompt_recipes (
        id, name, prompt, settings_json, source_json, created_at, updated_at
      ) VALUES (
        @id, @name, @prompt, @settingsJson, @sourceJson, @now, @now
      )
    `).run({
      id,
      name: input.name,
      prompt: input.prompt,
      settingsJson: JSON.stringify(input.settings),
      sourceJson: input.source ? JSON.stringify(input.source) : null,
      now,
    })
    return {
      id,
      name: input.name,
      prompt: input.prompt,
      settings: input.settings,
      source: input.source,
      createdAt: now,
      updatedAt: now,
    }
  }

  deletePromptRecipe(id: string): boolean {
    return this.db.prepare('DELETE FROM prompt_recipes WHERE id = @id').run({ id }).changes === 1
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
          id, workspace_id, prompt, request_json, prompt_mode, status, source_job_id,
          item_total, item_queued, created_at, updated_at
        ) VALUES (
          @id, @workspaceId, @prompt, @requestJson, @promptMode, 'queued', @sourceJobId,
          @itemTotal, @itemTotal, @now, @now
        )
      `).run({
        id,
        workspaceId: request.workspaceId,
        prompt: request.prompt,
        requestJson: JSON.stringify(request),
        promptMode: request.promptMode,
        sourceJobId: options.sourceJobId ?? null,
        itemTotal: request.n,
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
    this.invalidateRequestGroups()

    const job = this.getJob(id)
    if (!job) throw new Error(`Failed to create job ${id}`)
    return job
  }

  /** Create repeated runs atomically while retaining image-granular child jobs. */
  createBatch(
    request: NormalizedGenerateRequest,
    runs: number,
    dispatchPolicy: BatchDispatchPolicy,
  ): CreatedBatch {
    const batchId = createId('batch')
    const now = Date.now()
    const insert = this.db.transaction(() => {
      this.db.prepare(`
        INSERT INTO job_batches (
          id, workspace_id, run_count, dispatch_policy, created_at, updated_at
        ) VALUES (
          @id, @workspaceId, @runCount, @dispatchPolicy, @now, @now
        )
      `).run({
        id: batchId,
        workspaceId: request.workspaceId,
        runCount: runs,
        dispatchPolicy,
        now,
      })

      const insertJob = this.db.prepare(`
        INSERT INTO jobs (
          id, workspace_id, prompt, request_json, prompt_mode, status, source_job_id,
          batch_id, batch_index, item_total, item_queued, created_at, updated_at
        ) VALUES (
          @id, @workspaceId, @prompt, @requestJson, @promptMode, 'queued', NULL,
          @batchId, @batchIndex, @itemTotal, @itemTotal, @now, @now
        )
      `)
      const insertItem = this.db.prepare(`
        INSERT INTO job_items (id, job_id, item_index, status, updated_at)
        VALUES (@id, @jobId, @itemIndex, 'queued', @now)
      `)
      const requestJson = JSON.stringify({ ...request, requestId: undefined })

      for (let index = 0; index < runs; index++) {
        const jobId = `${batchId}_run_${index + 1}`
        insertJob.run({
          id: jobId,
          workspaceId: request.workspaceId,
          prompt: request.prompt,
          requestJson,
          promptMode: request.promptMode,
          batchId,
          batchIndex: index,
          itemTotal: request.n,
          now,
        })
        for (let itemIndex = 0; itemIndex < request.n; itemIndex++) {
          insertItem.run({
            id: `${jobId}_item_${itemIndex}`,
            jobId,
            itemIndex,
            now,
          })
        }
      }
    })
    insert()
    this.invalidateRequestGroups()

    return { batchId, jobs: this.listBatchJobs(batchId) }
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
          id, workspace_id, prompt, request_json, prompt_mode, status, created_at, updated_at
        ) VALUES (
          @id, @workspaceId, @prompt, @requestJson, @promptMode, @status, @createdAt, @now
        )
      `).run({
        id: input.id,
        workspaceId: request.workspaceId,
        prompt: request.prompt,
        requestJson: JSON.stringify(request, (key, value) => (
          key === 'pipelineVersion' ? undefined : value
        )),
        promptMode: request.promptMode,
        status: input.status,
        createdAt,
        now,
      })

      const insertItem = this.db.prepare(`
        INSERT INTO job_items (
          id, job_id, item_index, status, attempt, error, error_code,
          retryable, image_json, prompt_integrity, completed_at, updated_at
        ) VALUES (
          @id, @jobId, @itemIndex, @status, @attempt, @error, @errorCode,
          0, @imageJson, @promptIntegrity, @completedAt, @now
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
          promptIntegrity: image && request.promptMode === 'preserve'
            ? classifyPromptIntegrity(request.approvedPrompt, image.revisedPrompt)
            : null,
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
    const recentRows = workspaceId === null
      ? this.db.prepare<[{ limit: number }], JobRow>(`
          SELECT * FROM jobs WHERE workspace_id IS NULL ORDER BY seq DESC LIMIT @limit
        `).all({ limit })
      : this.db.prepare<[{ workspaceId: string; limit: number }], JobRow>(`
          SELECT * FROM jobs WHERE workspace_id = @workspaceId ORDER BY seq DESC LIMIT @limit
        `).all({ workspaceId, limit })
    const activeRows = workspaceId === null
      ? this.db.prepare<[], JobRow>(`
          SELECT * FROM jobs
          WHERE workspace_id IS NULL AND status IN ('queued', 'running', 'retry_wait')
        `).all()
      : this.db.prepare<[{ workspaceId: string }], JobRow>(`
          SELECT * FROM jobs
          WHERE workspace_id = @workspaceId AND status IN ('queued', 'running', 'retry_wait')
        `).all({ workspaceId })

    const rows = new Map([...recentRows, ...activeRows].map((row) => [row.id, row]))
    const batchIds = new Set([...rows.values()].flatMap((row) => row.batch_id ? [row.batch_id] : []))
    const batchRows = this.db.prepare<[{ batchId: string }], JobRow>(
      'SELECT * FROM jobs WHERE batch_id = @batchId',
    )
    for (const batchId of batchIds) {
      for (const row of batchRows.all({ batchId })) rows.set(row.id, row)
    }

    return [...rows.values()]
      .sort((left, right) => right.seq - left.seq)
      .map((row) => this.toJob(row))
  }

  listRequestGroups(
    workspaceId: string | null,
    limit = REQUEST_GROUP_PAGE_SIZE,
  ): RequestGroupsResponse {
    const cacheKey = `${workspaceId ?? ''}\u0000${limit}`
    const cached = this.requestGroupCache.get(cacheKey)
    if (cached) return cached
    const rows = this.db.prepare(`
      ${requestGroupCte(workspaceId)},
      ranked AS (
        SELECT classified.*,
          ROW_NUMBER() OVER (PARTITION BY filter ORDER BY sort_seq DESC) AS page_index
        FROM classified
      ),
      stats AS (
        SELECT
          SUM(CASE WHEN filter = 'active' THEN 1 ELSE 0 END) AS active_groups,
          SUM(CASE WHEN filter = 'completed' THEN 1 ELSE 0 END) AS completed_groups,
          SUM(CASE WHEN filter = 'failed' THEN 1 ELSE 0 END) AS failed_groups,
          COALESCE(SUM(total), 0) AS all_total,
          COALESCE(SUM(succeeded), 0) AS all_succeeded,
          COALESCE(SUM(failed), 0) AS all_failed,
          COALESCE(SUM(running), 0) AS all_running,
          COALESCE(SUM(queued), 0) AS all_queued,
          COALESCE(SUM(retry_waiting), 0) AS all_retry_waiting,
          COALESCE(SUM(cancelled), 0) AS all_cancelled,
          COALESCE(SUM(interrupted), 0) AS all_interrupted
        FROM classified
      )
      SELECT ranked.*, prompt_job.prompt, error_job.error, error_job.error_code, stats.*
      FROM ranked
      JOIN jobs prompt_job ON prompt_job.seq = ranked.prompt_job_seq
      LEFT JOIN jobs error_job ON error_job.seq = ranked.error_job_seq
      CROSS JOIN stats
      WHERE ranked.filter = 'active' OR ranked.page_index <= @limit
      ORDER BY ranked.sort_seq DESC
    `).all({ ...(workspaceId === null ? {} : { workspaceId }), limit }) as RequestOverviewRow[]

    const first = rows[0]
    const counts = {
      active: first?.active_groups ?? 0,
      completed: first?.completed_groups ?? 0,
      failed: first?.failed_groups ?? 0,
    }
    const progress = {
      total: first?.all_total ?? 0,
      succeeded: first?.all_succeeded ?? 0,
      failed: first?.all_failed ?? 0,
      running: first?.all_running ?? 0,
      queued: first?.all_queued ?? 0,
      retryWaiting: first?.all_retry_waiting ?? 0,
      cancelled: first?.all_cancelled ?? 0,
      interrupted: first?.all_interrupted ?? 0,
    }
    const completedRows = rows.filter((row) => row.filter === 'completed')
    const failedRows = rows.filter((row) => row.filter === 'failed')

    const response = {
      groups: rows.map(toRequestGroupSummary),
      counts,
      progress,
      nextCursor: {
        completed: counts.completed > completedRows.length
          ? completedRows.at(-1)?.sort_seq ?? null
          : null,
        failed: counts.failed > failedRows.length
          ? failedRows.at(-1)?.sort_seq ?? null
          : null,
      },
    }
    this.requestGroupCache.set(cacheKey, response)
    return response
  }

  listRequestGroupPage(
    workspaceId: string | null,
    filter: Exclude<RequestGroupFilter, 'active'>,
    before: number,
    limit = REQUEST_GROUP_PAGE_SIZE,
  ): RequestGroupPageResponse {
    const rows = this.db.prepare(`
      ${requestGroupCte(workspaceId)}
      SELECT classified.*, prompt_job.prompt, error_job.error, error_job.error_code
      FROM classified
      JOIN jobs prompt_job ON prompt_job.seq = classified.prompt_job_seq
      LEFT JOIN jobs error_job ON error_job.seq = classified.error_job_seq
      WHERE filter = @filter AND sort_seq < @before
      ORDER BY sort_seq DESC
      LIMIT @limit
    `).all({
      ...(workspaceId === null ? {} : { workspaceId }),
      filter,
      before,
      limit: limit + 1,
    }) as RequestGroupRow[]
    const page = rows.slice(0, limit)
    return {
      groups: page.map(toRequestGroupSummary),
      nextCursor: rows.length > limit ? page.at(-1)?.sort_seq ?? null : null,
    }
  }

  listBatchJobs(batchId: string): GenerationJob[] {
    const rows = this.db.prepare<[{ batchId: string }], JobRow>(`
      SELECT * FROM jobs WHERE batch_id = @batchId ORDER BY batch_index ASC
    `).all({ batchId })
    const itemRows = this.db.prepare<[{ batchId: string }], ItemRow>(`
      SELECT ji.*
      FROM job_items ji
      JOIN jobs j ON j.id = ji.job_id
      WHERE j.batch_id = @batchId
      ORDER BY ji.job_id, ji.item_index
    `).all({ batchId })
    const itemsByJob = new Map<string, ItemRow[]>()
    for (const item of itemRows) {
      const items = itemsByJob.get(item.job_id)
      if (items) items.push(item)
      else itemsByJob.set(item.job_id, [item])
    }
    const batchRow = this.db.prepare<[{ id: string }], BatchRow>(
      'SELECT * FROM job_batches WHERE id = @id',
    ).get({ id: batchId }) ?? null

    return rows.map((row) => this.toJob(row, {
      itemRows: itemsByJob.get(row.id) ?? [],
      batchRow,
    }))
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
        LEFT JOIN job_batches b ON b.id = j.batch_id
        WHERE j.cancel_requested = 0
          AND (
            ji.status = 'queued'
            OR (ji.status = 'retry_wait' AND ji.next_retry_at <= @now)
          )
          AND (
            j.batch_id IS NULL
            OR COALESCE(b.dispatch_policy, 'global') = 'global'
            OR j.batch_index = (
              SELECT MIN(next_job.batch_index)
              FROM jobs next_job
              WHERE next_job.batch_id = j.batch_id
                AND next_job.status IN ('queued', 'running', 'retry_wait')
            )
          )
        ORDER BY
          CASE WHEN ji.job_id = @lastJobId THEN 1 ELSE 0 END,
          j.seq ASC,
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

      this.recalculateJob(row.job_id, now)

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
    const row = this.db.prepare<[{ id: string }], Pick<ItemRow, 'job_id'> & { request_json: string }>(`
      SELECT ji.job_id, j.request_json
      FROM job_items ji
      JOIN jobs j ON j.id = ji.job_id
      WHERE ji.id = @id
    `).get({ id: itemId })
    if (!row) return
    const request = parseRequest(row.request_json)
    const promptIntegrity = request.promptMode === 'preserve'
      ? classifyPromptIntegrity(request.approvedPrompt, image.revisedPrompt)
      : null

    const complete = this.db.transaction(() => {
      this.db.prepare(`
        UPDATE job_items
        SET status = 'completed', image_json = @imageJson, error = NULL, error_code = NULL,
            prompt_integrity = @promptIntegrity, retryable = 0, next_retry_at = NULL,
            completed_at = @now, updated_at = @now
        WHERE id = @itemId
      `).run({ itemId, imageJson: JSON.stringify(image), promptIntegrity, now })
      this.writeLibraryImage(completedImageSummary(request, image, now))
      this.assignImageOrganization(
        request.workspaceId,
        image.filename,
        request.tagIds,
        request.collectionIds,
        now,
      )
      this.recalculateJob(row.job_id, now)
    })
    complete()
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

  cancelBatch(batchId: string): string[] {
    const rows = this.db.prepare<[{ batchId: string }], Pick<JobRow, 'id'>>(`
      SELECT id FROM jobs
      WHERE batch_id = @batchId
        AND status NOT IN ('completed', 'failed', 'cancelled', 'interrupted')
    `).all({ batchId })
    return rows.flatMap((row) => this.cancelJob(row.id) ? [row.id] : [])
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
    if (result.changes === 1) this.invalidateRequestGroups()
    return result.changes === 1
  }

  deleteBatch(batchId: string): boolean {
    const jobs = this.listBatchJobs(batchId)
    if (jobs.length === 0 || jobs.some((job) => (
      job.status === 'queued' || job.status === 'running' || job.status === 'retry_wait'
    ))) return false

    const remove = this.db.transaction(() => {
      this.db.prepare('DELETE FROM jobs WHERE batch_id = @batchId').run({ batchId })
      return this.db.prepare('DELETE FROM job_batches WHERE id = @batchId').run({ batchId })
    })
    const removed = remove().changes === 1
    if (removed) this.invalidateRequestGroups()
    return removed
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
    const nextRetryAt = rows.flatMap((row) => (
      row.next_retry_at === null ? [] : [row.next_retry_at]
    )).sort((left, right) => left - right)[0] ?? null
    const integrityCompleted = rows.filter((row) => row.prompt_integrity !== null).length
    const integrityUnchanged = rows.filter((row) => row.prompt_integrity === 'unchanged').length
    const integrityRevised = rows.filter((row) => row.prompt_integrity === 'revised').length
    const integrityNotReported = rows.filter((row) => row.prompt_integrity === 'not_reported').length

    this.db.prepare(`
      UPDATE jobs
      SET status = @status, outcome = @outcome, error = @error,
          error_code = @errorCode,
          item_total = @itemTotal,
          item_succeeded = @itemSucceeded,
          item_failed = @itemFailed,
          item_running = @itemRunning,
          item_queued = @itemQueued,
          item_retry_waiting = @itemRetryWaiting,
          item_cancelled = @itemCancelled,
          item_interrupted = @itemInterrupted,
          item_attempt = @itemAttempt,
          item_next_retry_at = @itemNextRetryAt,
          integrity_completed = @integrityCompleted,
          integrity_unchanged = @integrityUnchanged,
          integrity_revised = @integrityRevised,
          integrity_not_reported = @integrityNotReported,
          updated_at = @now
      WHERE id = @jobId
    `).run({
      jobId,
      status,
      outcome,
      error: failedRow?.error ?? null,
      errorCode: failedRow?.error_code ?? null,
      itemTotal: rows.length,
      itemSucceeded: succeeded,
      itemFailed: count('failed'),
      itemRunning: count('running'),
      itemQueued: count('queued'),
      itemRetryWaiting: count('retry_wait'),
      itemCancelled: count('cancelled'),
      itemInterrupted: count('interrupted'),
      itemAttempt: Math.max(0, ...rows.map((row) => row.attempt)),
      itemNextRetryAt: nextRetryAt,
      integrityCompleted,
      integrityUnchanged,
      integrityRevised,
      integrityNotReported,
      now,
    })
    this.invalidateRequestGroups()
  }

  private invalidateRequestGroups(): void {
    this.requestGroupCache.clear()
  }

  private libraryTagImageCount(id: string): number {
    const row = this.db.prepare<[{ id: string }], { total: number }>(`
      SELECT COUNT(*) AS total
      FROM image_tags assignments
      JOIN library_images images
        ON images.workspace_id = assignments.workspace_id
        AND images.filename = assignments.filename
      WHERE assignments.tag_id = @id
    `).get({ id })
    return row?.total ?? 0
  }

  private libraryCollectionImageCount(id: string): number {
    const row = this.db.prepare<[{ id: string }], { total: number }>(`
      SELECT COUNT(*) AS total
      FROM image_collections assignments
      JOIN library_images images
        ON images.workspace_id = assignments.workspace_id
        AND images.filename = assignments.filename
      WHERE assignments.collection_id = @id
    `).get({ id })
    return row?.total ?? 0
  }

  private libraryIdsExist(
    table: 'library_tags' | 'library_collections',
    ids: string[],
  ): boolean {
    const uniqueIds = [...new Set(ids)]
    if (uniqueIds.length === 0) return true
    const params: Record<string, string> = {}
    const placeholders = uniqueIds.map((id, index) => {
      const name = `id${index}`
      params[name] = id
      return `@${name}`
    })
    const row = this.db.prepare(`
      SELECT COUNT(*) AS total FROM ${table}
      WHERE id IN (${placeholders.join(', ')})
    `).get(params) as { total: number }
    return row.total === uniqueIds.length
  }

  private assignImageOrganization(
    workspaceId: string | null,
    filename: string,
    tagIds: string[],
    collectionIds: string[],
    assignedAt: number,
  ): void {
    const params = { workspaceId: workspaceId ?? '', filename, assignedAt }
    const assignTag = this.db.prepare(`
      INSERT OR IGNORE INTO image_tags (workspace_id, filename, tag_id, assigned_at)
      SELECT @workspaceId, @filename, id, @assignedAt FROM library_tags WHERE id = @id
    `)
    const assignCollection = this.db.prepare(`
      INSERT OR IGNORE INTO image_collections (
        workspace_id, filename, collection_id, assigned_at
      ) SELECT @workspaceId, @filename, id, @assignedAt
        FROM library_collections WHERE id = @id
    `)
    for (const id of tagIds) assignTag.run({ ...params, id })
    for (const id of collectionIds) assignCollection.run({ ...params, id })
  }

  private writeLibraryImage(image: LibraryImageSummary): void {
    this.db.prepare(`
      INSERT INTO library_images (
        workspace_id, filename, created_at, prompt, revised_prompt, prompt_mode,
        orchestrator_model, quality, requested_size, format, moderation, background,
        encoding_quality, actual_width, actual_height, warning_codes_json, reference_count,
        use_web_search, additional_orchestrator_instructions, indexed_at
      ) SELECT
        @workspaceId, @filename, @createdAt, @prompt, @revisedPrompt, @promptMode,
        @orchestratorModel, @quality, @requestedSize, @format, @moderation, @background,
        @encodingQuality, @actualWidth, @actualHeight, @warningCodesJson, @referenceCount,
        @useWebSearch, @additionalOrchestratorInstructions, @indexedAt
      WHERE NOT EXISTS (
        SELECT 1
        FROM image_tombstones
        WHERE workspace_id = @workspaceId AND filename = @filename
      )
      ON CONFLICT(workspace_id, filename) DO UPDATE SET
        created_at = excluded.created_at,
        prompt = excluded.prompt,
        revised_prompt = excluded.revised_prompt,
        prompt_mode = excluded.prompt_mode,
        orchestrator_model = excluded.orchestrator_model,
        quality = excluded.quality,
        requested_size = excluded.requested_size,
        format = excluded.format,
        moderation = excluded.moderation,
        background = excluded.background,
        encoding_quality = excluded.encoding_quality,
        actual_width = excluded.actual_width,
        actual_height = excluded.actual_height,
        warning_codes_json = excluded.warning_codes_json,
        reference_count = excluded.reference_count,
        use_web_search = excluded.use_web_search,
        additional_orchestrator_instructions = excluded.additional_orchestrator_instructions,
        indexed_at = excluded.indexed_at
    `).run({
      workspaceId: image.workspaceId ?? '',
      filename: image.filename,
      createdAt: image.createdAt,
      prompt: image.prompt,
      revisedPrompt: image.revisedPrompt,
      promptMode: image.promptMode,
      orchestratorModel: image.orchestratorModel,
      quality: image.quality,
      requestedSize: image.requestedSize,
      format: image.format,
      moderation: image.moderation,
      background: image.background,
      encodingQuality: image.encodingQuality,
      actualWidth: image.actualWidth,
      actualHeight: image.actualHeight,
      warningCodesJson: JSON.stringify(image.warningCodes),
      referenceCount: image.referenceCount,
      useWebSearch: image.useWebSearch ? 1 : 0,
      additionalOrchestratorInstructions: image.additionalOrchestratorInstructions,
      indexedAt: Date.now(),
    })
  }

  private toJob(
    row: JobRow,
    preloaded?: { itemRows: ItemRow[]; batchRow: BatchRow | null },
  ): GenerationJob {
    const itemRows = preloaded?.itemRows ?? this.db.prepare<[{ jobId: string }], ItemRow>(`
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
        imageDeletedAt: item.image_deleted_at,
        startedAt: item.started_at,
        completedAt: item.completed_at,
      }
    })
    const images = items.flatMap((item) => (
      item.image && item.imageDeletedAt === null ? [item.image] : []
    ))
    const nextRetryTimes = items.flatMap((item) => item.nextRetryAt === null ? [] : [item.nextRetryAt])
    const batchRow = row.batch_id === null ? null : preloaded?.batchRow ?? (
      this.db.prepare<[{ id: string }], BatchRow>(
          'SELECT * FROM job_batches WHERE id = @id',
        ).get({ id: row.batch_id }) ?? null
    )
    const batch: GenerationBatchRef | null = batchRow && row.batch_index !== null
      ? {
          id: batchRow.id,
          seq: batchRow.seq,
          index: row.batch_index,
          runCount: batchRow.run_count,
          dispatchPolicy: batchRow.dispatch_policy,
        }
      : null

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
      batch,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }
  }

  private toPromptRecipe(row: RecipeRow): PromptRecipe {
    return {
      id: row.id,
      name: row.name,
      prompt: row.prompt,
      settings: recipeSettingsSchema.parse(JSON.parse(row.settings_json) as unknown),
      source: row.source_json
        ? recipeSourceSchema.parse(JSON.parse(row.source_json) as unknown)
        : null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }
  }
}
