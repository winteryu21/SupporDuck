import type { IncomingMessage, ServerResponse } from 'http'
import type { Plugin } from 'vite'
import { createReadStream, existsSync } from 'fs'
import { spawn } from 'child_process'
import { basename, dirname, isAbsolute, relative, resolve } from 'path'
import { z } from 'zod'
import {
  DEFAULT_ORCHESTRATOR_MODEL,
  IMAGE_FORMATS,
  MAX_IMAGES_PER_JOB,
  batchGenerateRequestSchema,
  createLibraryCollectionSchema,
  createLibraryTagSchema,
  createPromptRecipeSchema,
  generateRequestSchema,
  imageFavoriteInputSchema,
  libraryImageRefSchema,
  imageOrganizationUpdateSchema,
  serverSettingsSchema,
  type CapabilitiesResponse,
  type DeleteStoredImageResponse,
  type ErrorResponse,
  type HealthResponse,
  type JobsResponse,
  type LibraryIndexState,
  type NormalizedGenerateRequest,
} from '../shared/contracts.ts'
import {
  deleteGeneratedImageFiles,
  getImagePath,
  getMetaPath,
  getThumbPath,
  loadHistory,
  loadImageMetadata,
  migrateExistingThumbnails,
  type ImageMeta,
} from './file-storage.ts'
import { GenerationService } from './generation-service.ts'
import { JobRepository, type LegacyJobImport } from './job-repository.ts'
import { JobRunner } from './job-runner.ts'
import { LibraryIndexer } from './library-indexer.ts'
import {
  ensureOAuthReady,
  getOAuthModels,
  startOAuthProxy,
  stopOAuthProxy,
} from './oauth-proxy.ts'
import { DEFAULT_IMAGE_MODEL, OAUTH_PROXY_PORT } from './constants.ts'

const MAX_BODY_BYTES = 160 * 1024 * 1024
const legacyImportSchema = z.object({
  jobs: z.array(z.object({
    id: z.string().max(128).regex(/^[A-Za-z0-9_-]+$/),
    request: generateRequestSchema,
    status: z.enum(['completed', 'failed', 'interrupted']),
    images: z.array(z.object({
      image: z.string().default(''),
      filename: z.string().min(1).max(255).refine((value) => basename(value) === value),
      revisedPrompt: z.string().nullable(),
      usage: z.record(z.string(), z.unknown()).nullable(),
      width: z.number().int().positive().nullable().default(null),
      height: z.number().int().positive().nullable().default(null),
      format: z.enum(IMAGE_FORMATS).nullable().default(null),
      requestedSize: z.string().default('auto'),
      warningCodes: z.array(z.string()).default([]),
    })).max(MAX_IMAGES_PER_JOB),
    requestedCount: z.number().int().min(1).max(MAX_IMAGES_PER_JOB),
    error: z.string().nullable().default(null),
    createdAt: z.number().int().positive(),
  })).max(200),
})
const deleteStoredImageSchema = z.object({
  workspaceId: z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/).nullable().default(null),
  filename: z.string().min(1).max(255)
    .refine((value) => basename(value) === value && value !== '.' && value !== '..')
    .refine((value) => /\.(png|jpe?g|webp)$/i.test(value)),
})

class HttpError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'HttpError'
    this.status = status
    this.code = code
  }
}

/** Read and parse a bounded JSON body from an incoming request. */
async function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = []
    let length = 0
    let settled = false

    req.on('data', (chunk: Buffer) => {
      if (settled) return
      length += chunk.length
      if (length > MAX_BODY_BYTES) {
        settled = true
        req.resume()
        rejectBody(new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large'))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (settled) return
      settled = true
      const raw = Buffer.concat(chunks).toString('utf8')
      if (!raw) {
        resolveBody({})
        return
      }
      try {
        resolveBody(JSON.parse(raw) as unknown)
      } catch {
        rejectBody(new HttpError(400, 'INVALID_JSON', 'Request body must be valid JSON'))
      }
    })
    req.on('error', (error) => {
      if (settled) return
      settled = true
      rejectBody(error)
    })
  })
}

/** Send a JSON response. */
function json(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  res.end(JSON.stringify(data))
}

function sendRouteError(res: ServerResponse, error: unknown): void {
  if (error instanceof HttpError) {
    json(res, error.status, { error: error.message, code: error.code } satisfies ErrorResponse)
    return
  }
  const message = error instanceof Error ? error.message : String(error)
  console.error('[api] Request failed:', error)
  json(res, 500, { error: message, code: 'INTERNAL_ERROR' } satisfies ErrorResponse)
}

/** Spawn a detached desktop command and resolve only after the process starts. */
function spawnDetached(command: string, args: string[]): Promise<void> {
  return new Promise((resolveSpawn, reject) => {
    const child = spawn(command, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      shell: false,
    })

    child.once('error', reject)
    child.once('spawn', () => {
      child.unref()
      resolveSpawn()
    })
  })
}

/** Open a file manager window with the generated image selected when supported. */
function openInFileManager(filepath: string): Promise<void> {
  if (process.platform === 'win32') {
    return spawnDetached('explorer.exe', [`/select,${filepath}`])
  }
  if (process.platform === 'darwin') {
    return spawnDetached('open', ['-R', filepath])
  }
  return spawnDetached('xdg-open', [dirname(filepath)])
}

function isWorkspaceId(value: string | null): boolean {
  return value === null || /^[A-Za-z0-9_-]{1,128}$/.test(value)
}

/** Resolve a generated image path and reject path traversal. */
function resolveGeneratedImagePath(workspaceId: string | null, filename: string): string | null {
  if (!isWorkspaceId(workspaceId)) return null
  if (basename(filename) !== filename || filename === '.' || filename === '..') return null

  const workspaceDir = resolve(dirname(getImagePath(workspaceId, '__path_probe__')))
  const filepath = resolve(getImagePath(workspaceId, filename))
  const relativePath = relative(workspaceDir, filepath)

  if (!relativePath || relativePath.startsWith('..') || isAbsolute(relativePath)) return null
  return filepath
}

function decodePathPart(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    throw new HttpError(400, 'INVALID_PATH', 'URL path contains invalid encoding')
  }
}

export function buildCapabilities(reported: string[]): CapabilitiesResponse {
  const priority = (model: string): number => {
    if (model.endsWith('-terra')) return 0
    if (model.endsWith('-sol')) return 1
    if (model.endsWith('-luna')) return 2
    return 3
  }
  const orchestratorModels = [...new Set(
    reported.filter((model) => !model.startsWith('gpt-image-')),
  )].sort((left, right) => priority(left) - priority(right))
  const defaultModel = orchestratorModels.includes(DEFAULT_ORCHESTRATOR_MODEL)
    ? DEFAULT_ORCHESTRATOR_MODEL
    : orchestratorModels[0] ?? null
  const imageModel = reported.includes(DEFAULT_IMAGE_MODEL) ? DEFAULT_IMAGE_MODEL : null

  return {
    orchestratorModels,
    defaults: {
      orchestratorModel: defaultModel,
    },
    imageBackend: {
      type: 'managed',
      label: 'Managed by OpenAI',
      directModel: imageModel,
      transports: {
        direct: 'oauth_images',
        orchestrated: 'oauth_responses',
      },
    },
    tools: {
      webSearch: {
        supportedModes: ['preserve', 'adaptive'],
      },
    },
    image: {
      formats: [...IMAGE_FORMATS],
      qualities: ['auto', 'low', 'medium', 'high'],
      backgrounds: ['auto', 'opaque'],
      moderation: {
        direct: {
          configurable: false,
          control: 'provider',
        },
        orchestrated: {
          configurable: true,
          values: ['low', 'auto'],
        },
      },
      maxImages: MAX_IMAGES_PER_JOB,
      size: {
        maxEdge: 3840,
        minPixels: 655_360,
        maxPixels: 8_294_400,
        maxAspectRatio: 3,
        multiple: 16,
      },
    },
  }
}

async function readCapabilities(): Promise<CapabilitiesResponse> {
  return buildCapabilities(await getOAuthModels())
}

function assertSupportedOrchestrator(
  model: string,
  capabilities: CapabilitiesResponse,
): void {
  if (!capabilities.orchestratorModels.includes(model)) {
    throw new HttpError(
      400,
      'UNSUPPORTED_ORCHESTRATOR_MODEL',
      `${model} is not available from the OAuth proxy`,
    )
  }
}

function assertDirectImageBackend(capabilities: CapabilitiesResponse): void {
  if (!capabilities.imageBackend.directModel) {
    throw new HttpError(
      503,
      'IMAGE_BACKEND_UNAVAILABLE',
      `${DEFAULT_IMAGE_MODEL} is not available from the OAuth proxy`,
    )
  }
}

function assertGenerationCapabilities(
  request: NormalizedGenerateRequest,
  capabilities: CapabilitiesResponse,
): void {
  if (request.promptMode === 'direct') assertDirectImageBackend(capabilities)
  else assertSupportedOrchestrator(request.orchestratorModel, capabilities)
}

function serveFile(
  res: ServerResponse,
  path: string,
  contentType?: string,
  cacheControl = 'public, max-age=31536000, immutable',
): void {
  res.writeHead(200, {
    ...(contentType ? { 'Content-Type': contentType } : {}),
    'Cache-Control': cacheControl,
  })
  createReadStream(path).on('error', (error) => {
    if (!res.headersSent) sendRouteError(res, error)
    else res.destroy(error)
  }).pipe(res)
}

type DeleteImageFiles = typeof deleteGeneratedImageFiles

async function cleanDeletedImage(
  repository: JobRepository,
  workspaceId: string | null,
  filename: string,
  deleteImageFiles: DeleteImageFiles,
): Promise<boolean> {
  try {
    await deleteImageFiles(workspaceId, filename)
    repository.finishImageCleanup(workspaceId, filename, null)
    return false
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    repository.finishImageCleanup(workspaceId, filename, message)
    console.warn(`[storage] Image cleanup pending for ${filename}:`, error)
    return true
  }
}

async function retryPendingImageDeletions(
  repository: JobRepository,
  signal: AbortSignal,
): Promise<void> {
  for (const deletion of repository.listPendingImageDeletions()) {
    if (signal.aborted) return
    await cleanDeletedImage(
      repository,
      deletion.workspaceId,
      deletion.filename,
      deleteGeneratedImageFiles,
    )
  }
}

/** Serve generated images and their sidecars from the local image store. */
function handleImageRoute(
  req: IncomingMessage,
  res: ServerResponse,
  repository: JobRepository,
): void {
  const url = new URL(req.url ?? '/', 'http://localhost')
  const parts = url.pathname.split('/').filter(Boolean).map(decodePathPart)
  if (parts.length < 1 || parts.length > 2) {
    throw new HttpError(404, 'NOT_FOUND', 'Image not found')
  }

  const workspaceId = parts.length === 1 || parts[0] === '_scratchpad' ? null : parts[0]
  const filename = parts.length === 1 ? parts[0] : parts[1]
  const filepath = resolveGeneratedImagePath(workspaceId, filename)
  if (!filepath) throw new HttpError(400, 'INVALID_PATH', 'Invalid image path')
  if (repository.isImageDeleted(workspaceId, filename)) {
    throw new HttpError(410, 'IMAGE_DELETED', 'Image has been deleted')
  }

  if (url.searchParams.has('meta')) {
    const newMetaPath = getMetaPath(workspaceId, filename)
    const legacyMetaPath = getImagePath(workspaceId, `${filename}.json`)
    const metaPath = existsSync(newMetaPath) ? newMetaPath : legacyMetaPath
    if (!existsSync(metaPath)) throw new HttpError(404, 'NOT_FOUND', 'Metadata not found')
    serveFile(res, metaPath, 'application/json; charset=utf-8', 'no-store')
    return
  }

  if (url.searchParams.has('thumb')) {
    const thumbPath = getThumbPath(workspaceId, filename)
    if (existsSync(thumbPath)) {
      serveFile(res, thumbPath, 'image/webp')
      return
    }
  }

  if (!existsSync(filepath)) throw new HttpError(404, 'NOT_FOUND', 'Image not found')
  const ext = filename.split('.').pop()?.toLowerCase()
  const contentType = ext === 'jpeg' || ext === 'jpg'
    ? 'image/jpeg'
    : ext === 'webp' ? 'image/webp' : 'image/png'
  serveFile(res, filepath, contentType)
}

/** Route the JSON API without introducing a second HTTP process or framework. */
export type ApiRouteOptions = {
  capabilities?: () => Promise<CapabilitiesResponse>
  deleteImageFiles?: DeleteImageFiles
  imageExists?: (path: string) => boolean
  loadImageMetadata?: (workspaceId: string | null, filename: string) => Promise<ImageMeta | null>
  libraryIndexState?: () => LibraryIndexState
}

export async function handleApiRoute(
  req: IncomingMessage,
  res: ServerResponse,
  repository: JobRepository,
  runner: JobRunner,
  options: ApiRouteOptions = {},
): Promise<boolean> {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`)
  const method = req.method ?? 'GET'

  if (method === 'POST' && url.pathname === '/api/generate-batch') {
    const parsed = batchGenerateRequestSchema.safeParse(await readBody(req))
    if (!parsed.success) {
      json(res, 400, {
        error: 'Batch generation parameters are invalid',
        code: 'VALIDATION_ERROR',
        details: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      } satisfies ErrorResponse)
      return true
    }

    const capabilities = await (options.capabilities ?? readCapabilities)()
    assertGenerationCapabilities(parsed.data.request, capabilities)
    if (!repository.organizationIdsExist(
      parsed.data.request.tagIds,
      parsed.data.request.collectionIds,
    )) {
      throw new HttpError(400, 'INVALID_ORGANIZATION', 'A selected tag or collection no longer exists')
    }
    const batch = repository.createBatch(
      parsed.data.request,
      parsed.data.runs,
      parsed.data.dispatchPolicy,
    )
    runner.wake()
    json(res, 202, {
      batchId: batch.batchId,
      jobIds: batch.jobs.map((job) => job.id),
    })
    return true
  }

  if (method === 'POST' && url.pathname === '/api/generate') {
    const parsed = generateRequestSchema.safeParse(await readBody(req))
    if (!parsed.success) {
      json(res, 400, {
        error: 'Generation parameters are invalid',
        code: 'VALIDATION_ERROR',
        details: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      } satisfies ErrorResponse)
      return true
    }

    const capabilities = await (options.capabilities ?? readCapabilities)()
    assertGenerationCapabilities(parsed.data, capabilities)
    if (!repository.organizationIdsExist(parsed.data.tagIds, parsed.data.collectionIds)) {
      throw new HttpError(400, 'INVALID_ORGANIZATION', 'A selected tag or collection no longer exists')
    }
    const job = repository.createJob(parsed.data)
    runner.wake()
    json(res, 202, { jobId: job.id })
    return true
  }

  if (method === 'GET' && url.pathname === '/api/request-groups') {
    const workspaceId = url.searchParams.get('workspaceId') || null
    if (!isWorkspaceId(workspaceId)) {
      throw new HttpError(400, 'INVALID_WORKSPACE', 'Invalid workspaceId')
    }
    json(res, 200, repository.listRequestGroups(workspaceId))
    return true
  }

  if (method === 'GET' && url.pathname === '/api/request-groups/page') {
    const workspaceId = url.searchParams.get('workspaceId') || null
    if (!isWorkspaceId(workspaceId)) {
      throw new HttpError(400, 'INVALID_WORKSPACE', 'Invalid workspaceId')
    }
    const parsed = z.object({
      filter: z.enum(['completed', 'failed']),
      before: z.coerce.number().int().positive(),
    }).safeParse({
      filter: url.searchParams.get('filter'),
      before: url.searchParams.get('before'),
    })
    if (!parsed.success) {
      throw new HttpError(400, 'INVALID_REQUEST_PAGE', 'Request page parameters are invalid')
    }
    json(res, 200, repository.listRequestGroupPage(
      workspaceId,
      parsed.data.filter,
      parsed.data.before,
    ))
    return true
  }

  if (method === 'GET' && url.pathname === '/api/jobs') {
    const ids = (url.searchParams.get('ids') ?? '').split(',').filter(Boolean).slice(0, 200)
    const workspaceId = url.searchParams.get('workspaceId') || null
    if (!isWorkspaceId(workspaceId)) {
      throw new HttpError(400, 'INVALID_WORKSPACE', 'Invalid workspaceId')
    }
    const jobs = ids.length > 0
      ? ids.flatMap((id) => {
          const job = repository.getJob(id)
          return job ? [job] : []
        })
      : repository.listJobs(workspaceId)
    const response: JobsResponse = {
      jobs,
      byId: ids.length > 0
        ? repository.getJobsByIds(ids)
        : Object.fromEntries(jobs.map((job) => [job.id, job])),
    }
    json(res, 200, response)
    return true
  }

  if (method === 'POST' && url.pathname === '/api/jobs/import-legacy') {
    const parsed = legacyImportSchema.safeParse(await readBody(req))
    if (!parsed.success) {
      throw new HttpError(400, 'INVALID_LEGACY_JOBS', 'Legacy jobs are invalid')
    }
    const imported = parsed.data.jobs.map((job) => (
      repository.importLegacyJob(job satisfies LegacyJobImport)
    ))
    json(res, 200, { imported: imported.length })
    return true
  }

  const batchAction = /^\/api\/batches\/([^/]+)\/cancel$/.exec(url.pathname)
  if (method === 'POST' && batchAction) {
    const batchId = decodePathPart(batchAction[1])
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(batchId)) {
      throw new HttpError(400, 'INVALID_BATCH_ID', 'Invalid batch ID')
    }
    if (!runner.cancelBatch(batchId)) {
      throw new HttpError(409, 'NOT_CANCELLABLE', 'Batch has no active runs to cancel')
    }
    json(res, 200, { jobs: repository.listBatchJobs(batchId) })
    return true
  }

  const batchDelete = /^\/api\/batches\/([^/]+)$/.exec(url.pathname)
  if (method === 'GET' && batchDelete) {
    const batchId = decodePathPart(batchDelete[1])
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(batchId)) {
      throw new HttpError(400, 'INVALID_BATCH_ID', 'Invalid batch ID')
    }
    const jobs = repository.listBatchJobs(batchId)
    if (jobs.length === 0) throw new HttpError(404, 'BATCH_NOT_FOUND', 'Batch not found')
    json(res, 200, { jobs })
    return true
  }
  if (method === 'DELETE' && batchDelete) {
    const batchId = decodePathPart(batchDelete[1])
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(batchId)) {
      throw new HttpError(400, 'INVALID_BATCH_ID', 'Invalid batch ID')
    }
    if (!repository.deleteBatch(batchId)) {
      throw new HttpError(409, 'NOT_DELETABLE', 'Only terminal batches can be removed')
    }
    json(res, 200, { ok: true })
    return true
  }

  const jobAction = /^\/api\/jobs\/([^/]+)\/(cancel|retry)$/.exec(url.pathname)
  if (method === 'POST' && jobAction) {
    const jobId = decodePathPart(jobAction[1])
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(jobId)) {
      throw new HttpError(400, 'INVALID_JOB_ID', 'Invalid job ID')
    }
    if (jobAction[2] === 'cancel') {
      if (!runner.cancel(jobId)) throw new HttpError(409, 'NOT_CANCELLABLE', 'Job cannot be cancelled')
      json(res, 200, { job: repository.getJob(jobId) })
      return true
    }

    const retryBody = z.object({ scope: z.enum(['failed', 'all']).default('failed') })
      .safeParse(await readBody(req))
    if (!retryBody.success) {
      throw new HttpError(400, 'INVALID_RETRY_SCOPE', 'Retry scope must be failed or all')
    }
    if (repository.isLegacyPipelineJob(jobId)) {
      const request = repository.getRequest(jobId)
      if (!request) throw new HttpError(404, 'JOB_NOT_FOUND', 'Job not found')
      json(res, 409, {
        error: 'This request used the previous image pipeline and must be restored before generating again.',
        code: 'PROMPT_REVIEW_REQUIRED',
        retryable: false,
        restore: {
          prompt: request.prompt,
          promptMode: request.promptMode,
          orchestratorModel: request.orchestratorModel,
          quality: request.quality,
          size: request.size,
          format: request.format,
          moderation: request.moderation,
          background: request.background,
          encodingQuality: request.encodingQuality,
          n: request.n,
          useQualityGuide: request.useQualityGuide,
          useStyleGuide: request.useStyleGuide,
          useWebSearch: request.useWebSearch,
          additionalOrchestratorInstructions: request.additionalOrchestratorInstructions,
        },
      } satisfies ErrorResponse)
      return true
    }
    const job = runner.retry(jobId, retryBody.data.scope)
    if (!job) throw new HttpError(409, 'NOT_RETRYABLE', 'Job has no items to retry')
    json(res, 202, { jobId: job.id, job })
    return true
  }

  const jobDelete = /^\/api\/jobs\/([^/]+)$/.exec(url.pathname)
  if (method === 'GET' && jobDelete) {
    const jobId = decodePathPart(jobDelete[1])
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(jobId)) {
      throw new HttpError(400, 'INVALID_JOB_ID', 'Invalid job ID')
    }
    const job = repository.getJob(jobId)
    if (!job) throw new HttpError(404, 'JOB_NOT_FOUND', 'Job not found')
    json(res, 200, { job })
    return true
  }
  if (method === 'DELETE' && jobDelete) {
    const jobId = decodePathPart(jobDelete[1])
    if (!repository.deleteJob(jobId)) {
      throw new HttpError(409, 'NOT_DELETABLE', 'Only terminal jobs can be removed')
    }
    json(res, 200, { ok: true })
    return true
  }

  if (method === 'GET' && url.pathname === '/api/capabilities') {
    json(res, 200, await (options.capabilities ?? readCapabilities)())
    return true
  }

  if (method === 'GET' && url.pathname === '/api/settings') {
    json(res, 200, repository.getSettings())
    return true
  }

  if (method === 'PATCH' && url.pathname === '/api/settings') {
    const parsed = serverSettingsSchema.safeParse(await readBody(req))
    if (!parsed.success) {
      json(res, 400, {
        error: 'Runtime settings are invalid',
        code: 'VALIDATION_ERROR',
        details: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      } satisfies ErrorResponse)
      return true
    }
    const settings = repository.setSettings(parsed.data)
    runner.setMaxConcurrent(settings.maxConcurrent)
    json(res, 200, settings)
    return true
  }

  if (method === 'GET' && url.pathname === '/api/favorites') {
    const metadataLoader = options.loadImageMetadata ?? loadImageMetadata
    const pathExists = options.imageExists ?? existsSync
    const favorites = (await Promise.all(repository.listImageFavorites().map(async (favorite) => {
      const path = resolveGeneratedImagePath(favorite.workspaceId, favorite.filename)
      if (!path || !pathExists(path)) return null
      const entry = await metadataLoader(favorite.workspaceId, favorite.filename)
      return entry ? { ...favorite, entry } : null
    }))).filter((favorite) => favorite !== null)
    json(res, 200, { favorites })
    return true
  }

  if (method === 'GET' && url.pathname === '/api/library/organization') {
    json(res, 200, {
      tags: repository.listLibraryTags(),
      collections: repository.listLibraryCollections(),
    })
    return true
  }

  if (method === 'GET' && url.pathname === '/api/library/organization/image') {
    const parsed = libraryImageRefSchema.safeParse({
      workspaceId: url.searchParams.get('workspaceId') || null,
      filename: url.searchParams.get('filename') ?? '',
    })
    if (!parsed.success) {
      throw new HttpError(400, 'INVALID_IMAGE', 'Image parameters are invalid')
    }
    json(res, 200, repository.getImageOrganization(
      parsed.data.workspaceId,
      parsed.data.filename,
    ))
    return true
  }

  if (method === 'POST' && url.pathname === '/api/library/tags') {
    const parsed = createLibraryTagSchema.safeParse(await readBody(req))
    if (!parsed.success) {
      json(res, 400, {
        error: 'Tag parameters are invalid',
        code: 'VALIDATION_ERROR',
        details: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      } satisfies ErrorResponse)
      return true
    }
    json(res, 201, { tag: repository.createLibraryTag(parsed.data.name) })
    return true
  }

  if (method === 'POST' && url.pathname === '/api/library/collections') {
    const parsed = createLibraryCollectionSchema.safeParse(await readBody(req))
    if (!parsed.success) {
      json(res, 400, {
        error: 'Collection parameters are invalid',
        code: 'VALIDATION_ERROR',
        details: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      } satisfies ErrorResponse)
      return true
    }
    json(res, 201, { collection: repository.createLibraryCollection(parsed.data.name) })
    return true
  }

  if (method === 'PATCH' && url.pathname === '/api/library/organization') {
    const parsed = imageOrganizationUpdateSchema.safeParse(await readBody(req))
    if (!parsed.success) {
      json(res, 400, {
        error: 'Image organization parameters are invalid',
        code: 'VALIDATION_ERROR',
        details: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      } satisfies ErrorResponse)
      return true
    }
    if (!repository.organizationIdsExist(
      [...parsed.data.addTagIds, ...parsed.data.removeTagIds],
      [...parsed.data.addCollectionIds, ...parsed.data.removeCollectionIds],
    )) {
      throw new HttpError(400, 'INVALID_ORGANIZATION', 'A selected tag or collection no longer exists')
    }
    const pathExists = options.imageExists ?? existsSync
    for (const image of parsed.data.images) {
      const filepath = resolveGeneratedImagePath(image.workspaceId, image.filename)
      if (
        !filepath || repository.isImageDeleted(image.workspaceId, image.filename) ||
        !pathExists(filepath)
      ) {
        throw new HttpError(404, 'IMAGE_NOT_FOUND', `Image not found: ${image.filename}`)
      }
    }
    repository.updateImageOrganization(parsed.data)
    json(res, 200, { ok: true })
    return true
  }

  if (method === 'POST' && url.pathname === '/api/favorites') {
    const parsed = imageFavoriteInputSchema.safeParse(await readBody(req))
    if (!parsed.success) {
      json(res, 400, {
        error: 'Favorite parameters are invalid',
        code: 'VALIDATION_ERROR',
        details: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      } satisfies ErrorResponse)
      return true
    }
    const filepath = resolveGeneratedImagePath(parsed.data.workspaceId, parsed.data.filename)
    if (!filepath) throw new HttpError(400, 'INVALID_PATH', 'Invalid image path')
    if (repository.isImageDeleted(parsed.data.workspaceId, parsed.data.filename)) {
      throw new HttpError(410, 'IMAGE_DELETED', 'Image has been deleted')
    }
    if (parsed.data.favorite && !(options.imageExists ?? existsSync)(filepath)) {
      throw new HttpError(404, 'NOT_FOUND', 'Image not found')
    }
    const favorite = repository.setImageFavorite(
      parsed.data.workspaceId,
      parsed.data.filename,
      parsed.data.favorite,
    )
    json(res, 200, { favorite })
    return true
  }

  if (method === 'GET' && url.pathname === '/api/recipes') {
    json(res, 200, { recipes: repository.listPromptRecipes() })
    return true
  }

  if (method === 'POST' && url.pathname === '/api/recipes') {
    const parsed = createPromptRecipeSchema.safeParse(await readBody(req))
    if (!parsed.success) {
      json(res, 400, {
        error: 'Recipe parameters are invalid',
        code: 'VALIDATION_ERROR',
        details: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      } satisfies ErrorResponse)
      return true
    }
    if (parsed.data.source) {
      const filepath = resolveGeneratedImagePath(
        parsed.data.source.workspaceId,
        parsed.data.source.filename,
      )
      if (
        !filepath ||
        repository.isImageDeleted(parsed.data.source.workspaceId, parsed.data.source.filename) ||
        !(options.imageExists ?? existsSync)(filepath)
      ) {
        throw new HttpError(404, 'SOURCE_IMAGE_NOT_FOUND', 'Recipe source image not found')
      }
    }
    json(res, 201, { recipe: repository.createPromptRecipe(parsed.data) })
    return true
  }

  const recipeDelete = /^\/api\/recipes\/([^/]+)$/.exec(url.pathname)
  if (method === 'DELETE' && recipeDelete) {
    const recipeId = decodePathPart(recipeDelete[1])
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(recipeId)) {
      throw new HttpError(400, 'INVALID_RECIPE_ID', 'Invalid recipe ID')
    }
    if (!repository.deletePromptRecipe(recipeId)) {
      throw new HttpError(404, 'RECIPE_NOT_FOUND', 'Recipe not found')
    }
    json(res, 200, { ok: true })
    return true
  }

  if (method === 'GET' && url.pathname === '/api/health') {
    const oauth = await ensureOAuthReady()
    const health: HealthResponse = {
      ok: oauth.ready,
      server: 'ready',
      database: 'ready',
      queue: { active: runner.getActiveCount(), maxConcurrent: runner.getMaxConcurrent() },
      oauth: {
        ready: oauth.ready,
        ownership: oauth.ownership,
        version: oauth.version,
        error: oauth.error,
      },
    }
    json(res, health.ok ? 200 : 503, health)
    return true
  }

  if (method === 'POST' && url.pathname === '/api/open-folder') {
    const body = await readBody(req)
    if (!body || typeof body !== 'object') {
      throw new HttpError(400, 'INVALID_REQUEST', 'Request body must be an object')
    }
    const input = body as Record<string, unknown>
    const workspaceId = typeof input.workspaceId === 'string' ? input.workspaceId : null
    const filename = typeof input.filename === 'string' ? input.filename : ''
    if (!filename) throw new HttpError(400, 'MISSING_FILENAME', 'filename is required')
    const filepath = resolveGeneratedImagePath(workspaceId, filename)
    if (!filepath) throw new HttpError(400, 'INVALID_PATH', 'Invalid image path')
    if (repository.isImageDeleted(workspaceId, filename)) {
      throw new HttpError(410, 'IMAGE_DELETED', 'Image has been deleted')
    }
    if (!existsSync(filepath)) throw new HttpError(404, 'NOT_FOUND', 'Image not found')

    try {
      await openInFileManager(filepath)
      console.log(`[storage] Opened folder for ${filename}`)
      json(res, 200, { ok: true })
    } catch (error) {
      console.error(`[storage] Failed to open folder for ${filename}:`, error)
      throw new HttpError(500, 'OPEN_FOLDER_FAILED', 'Failed to open folder')
    }
    return true
  }

  if (method === 'GET' && url.pathname === '/api/history/image') {
    const workspaceId = url.searchParams.get('workspaceId') || null
    const filename = url.searchParams.get('filename') ?? ''
    const filepath = resolveGeneratedImagePath(workspaceId, filename)
    if (!filepath) throw new HttpError(400, 'INVALID_PATH', 'Invalid image path')
    if (repository.isImageDeleted(workspaceId, filename)) {
      throw new HttpError(410, 'IMAGE_DELETED', 'Image has been deleted')
    }
    if (!existsSync(filepath)) throw new HttpError(404, 'NOT_FOUND', 'Image not found')
    serveFile(res, filepath)
    return true
  }

  if (method === 'DELETE' && url.pathname === '/api/library/images') {
    const parsed = deleteStoredImageSchema.safeParse(await readBody(req))
    if (!parsed.success) {
      json(res, 400, {
        error: 'Image deletion parameters are invalid',
        code: 'VALIDATION_ERROR',
        details: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      } satisfies ErrorResponse)
      return true
    }

    const { workspaceId, filename } = parsed.data
    const filepath = resolveGeneratedImagePath(workspaceId, filename)
    if (!filepath) throw new HttpError(400, 'INVALID_PATH', 'Invalid image path')
    const pathExists = options.imageExists ?? existsSync
    if (!repository.hasImageArtifact(workspaceId, filename) && !pathExists(filepath)) {
      throw new HttpError(404, 'NOT_FOUND', 'Image not found')
    }

    const deletion = repository.markImageDeleted(workspaceId, filename)
    let cleanupPending = deletion.cleanupPending
    if (cleanupPending || pathExists(filepath)) {
      cleanupPending = await cleanDeletedImage(
        repository,
        workspaceId,
        filename,
        options.deleteImageFiles ?? deleteGeneratedImageFiles,
      )
    }
    const response: DeleteStoredImageResponse = {
      ok: true,
      workspaceId,
      filename,
      deletedAt: deletion.deletedAt,
      affectedJobIds: deletion.affectedJobIds,
      cleanupPending,
    }
    json(res, 200, response)
    return true
  }

  if (method === 'GET' && url.pathname === '/api/library/images') {
    const workspaceId = url.searchParams.get('workspaceId') || null
    if (!isWorkspaceId(workspaceId)) {
      throw new HttpError(400, 'INVALID_WORKSPACE', 'Invalid workspaceId')
    }
    const parsed = z.object({
      limit: z.coerce.number().int().min(1).max(200).default(100),
      cursor: z.string().regex(/^\d+:\d+$/).optional(),
      sort: z.enum(['newest', 'oldest']).default('newest'),
      query: z.string().max(1_000).default(''),
      scope: z.enum(['current', 'all']).default('current'),
      tagIds: z.array(z.string().max(128).regex(/^[A-Za-z0-9_-]+$/)).max(50).default([]),
      collectionIds: z.array(z.string().max(128).regex(/^[A-Za-z0-9_-]+$/)).max(50).default([]),
      untagged: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
    }).safeParse({
      limit: url.searchParams.get('limit') ?? undefined,
      cursor: url.searchParams.get('cursor') ?? undefined,
      sort: url.searchParams.get('sort') ?? undefined,
      query: url.searchParams.get('query') ?? undefined,
      scope: url.searchParams.get('scope') ?? undefined,
      tagIds: url.searchParams.getAll('tagId'),
      collectionIds: url.searchParams.getAll('collectionId'),
      untagged: url.searchParams.get('untagged') ?? undefined,
    })
    if (!parsed.success) {
      throw new HttpError(400, 'INVALID_LIBRARY_QUERY', 'Library query is invalid')
    }
    const { scope, ...query } = parsed.data
    const page = repository.listLibraryImages({
      workspaceId,
      allWorkspaces: scope === 'all',
      ...query,
    })
    const reportedIndex = options.libraryIndexState?.()
    const index = reportedIndex?.status === 'indexing'
      ? {
          ...reportedIndex,
          indexed: Math.max(reportedIndex.indexed, page.total),
          total: Math.max(reportedIndex.total, page.total),
        }
      : { status: 'ready' as const, indexed: page.total, total: page.total }
    json(res, 200, { ...page, index })
    return true
  }

  if (method === 'GET' && url.pathname === '/api/history') {
    const workspaceId = url.searchParams.get('workspaceId') || null
    if (!isWorkspaceId(workspaceId)) {
      throw new HttpError(400, 'INVALID_WORKSPACE', 'Invalid workspaceId')
    }
    const deletedFilenames = repository.listDeletedImageFilenames(workspaceId)
    const entries = (await loadHistory(workspaceId)).filter((entry) => (
      !deletedFilenames.has(entry.filename)
    ))
    json(res, 200, { entries })
    return true
  }

  return false
}

/** Vite plugin hosting the SupporDuck API and durable queue in one process. */
export function apiPlugin(): Plugin {
  return {
    name: 'supporduck-api',

    configureServer(server) {
      const repository = new JobRepository()
      const generation = new GenerationService()
      const libraryIndexer = new LibraryIndexer(repository)
      const runner = new JobRunner(
        repository,
        (item, signal) => generation.execute(item, signal),
        { maxConcurrent: repository.getSettings().maxConcurrent },
      )
      const storageAbortController = new AbortController()
      const storageWarmup = (async () => {
        await retryPendingImageDeletions(repository, storageAbortController.signal)
        if (storageAbortController.signal.aborted) return
        await libraryIndexer.start()
        if (!storageAbortController.signal.aborted) {
          await migrateExistingThumbnails(storageAbortController.signal)
        }
      })().catch((error: unknown) => {
        console.warn('[storage] Background preparation failed:', error)
      })
      runner.start()
      void startOAuthProxy(OAUTH_PROXY_PORT)

      server.middlewares.use('/images', (req: IncomingMessage, res: ServerResponse, next) => {
        if (req.method !== 'GET') return next()
        try {
          handleImageRoute(req, res, repository)
        } catch (error) {
          sendRouteError(res, error)
        }
      })

      server.middlewares.use((req: IncomingMessage, res: ServerResponse, next) => {
        if (!(req.url ?? '').startsWith('/api/')) return next()
        void handleApiRoute(req, res, repository, runner, {
          libraryIndexState: () => libraryIndexer.getState(),
        })
          .then((handled) => {
            if (!handled) next()
          })
          .catch((error: unknown) => sendRouteError(res, error))
      })

      let cleanedUp = false
      const cleanup = async (): Promise<void> => {
        if (cleanedUp) return
        cleanedUp = true
        storageAbortController.abort()
        await Promise.all([runner.stop(), libraryIndexer.stop(), storageWarmup])
        repository.close()
        await stopOAuthProxy()
      }
      server.httpServer?.once('close', () => { void cleanup() })
    },
  }
}
