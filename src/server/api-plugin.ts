import type { IncomingMessage, ServerResponse } from 'http'
import type { Plugin } from 'vite'
import { generateImage } from './image-gen.ts'
import { saveGeneratedImage, loadHistory, getImagePath, getMetaPath, getThumbPath, migrateExistingThumbnails } from './file-storage.ts'
import { classifyError } from './classify.ts'
import { startOAuthProxy } from './oauth-proxy.ts'
import { OAUTH_PROXY_PORT } from './constants.ts'
import { existsSync, createReadStream } from 'fs'
import { spawn } from 'child_process'
import { basename, dirname, isAbsolute, relative, resolve } from 'path'

// ── Job tracking ───────────────────────────────────────────────────────
// Keeps generation results in memory so the client can poll for status
// after page reloads. Jobs expire after JOB_TTL_MS.

type JobImage = {
  image: string
  filename: string
  revisedPrompt: string | null
  usage: Record<string, unknown> | null
}

type Job = {
  status: 'generating' | 'completed' | 'failed'
  images: JobImage[]
  requestedCount: number
  error: string | null
  errorCode: string | null
  retryable: boolean
  createdAt: number
}

const jobs = new Map<string, Job>()
const JOB_TTL_MS = 10 * 60 * 1000 // 10 minutes

/** Periodically remove expired jobs from memory. */
setInterval(() => {
  const now = Date.now()
  for (const [id, job] of jobs) {
    if (now - job.createdAt > JOB_TTL_MS) jobs.delete(id)
  }
}, 60_000)

// ── Helpers ────────────────────────────────────────────────────────────

/** Read the JSON body from an incoming request. */
async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString()))
      } catch {
        resolve({})
      }
    })
    req.on('error', reject)
  })
}

/** Send a JSON response. */
function json(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(data))
}

/** Spawn a detached desktop command and resolve only after the process starts. */
function spawnDetached(command: string, args: string[]): Promise<void> {
  return new Promise((resolveSpawn, reject) => {
    const child = spawn(command, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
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

/** Resolve a generated image path and reject path traversal. */
function resolveGeneratedImagePath(workspaceId: string | null, filename: string): string | null {
  if (basename(filename) !== filename || filename === '.' || filename === '..') return null

  const workspaceDir = resolve(dirname(getImagePath(workspaceId, '__path_probe__')))
  const filepath = resolve(getImagePath(workspaceId, filename))
  const relativePath = relative(workspaceDir, filepath)

  if (!relativePath || relativePath.startsWith('..') || isAbsolute(relativePath)) return null
  return filepath
}

// ── Background generation ──────────────────────────────────────────────

/** Timestamp helper for log lines: HH:mm:ss */
function ts(): string {
  return new Date().toTimeString().slice(0, 8)
}

/** Process a generation job in the background. */
async function processJob(
  jobId: string,
  body: Record<string, unknown>,
): Promise<void> {
  const {
    prompt, quality, size, moderation, model, imageModel, mode,
    references, background, outputCompression, n, workspaceId,
    useQualityGuide, useStyleGuide,
  } = body

  const count = Math.min(Math.max(parseInt(String(n)) || 1, 1), 8)
  const promptPreview = String(prompt).slice(0, 60) + (String(prompt).length > 60 ? '...' : '')
  const startTime = Date.now()
  console.log(`[gen ${ts()}] ← "${promptPreview}" (job=${jobId.slice(-6)}, n=${count}, ${mode || 'auto'}, ${size || 'auto'})`)

  try {
    const results = await Promise.allSettled(
      Array.from({ length: count }, () =>
        generateImage({
          prompt: prompt as string,
          quality: quality as string,
          size: size as string,
          moderation: moderation as string,
          model: model as string,
          imageModel: imageModel as string,
          mode: mode as 'auto' | 'direct',
          references: references as string[],
          background: background as string,
          outputCompression: outputCompression as number,
          useQualityGuide: useQualityGuide as boolean,
          useStyleGuide: useStyleGuide as boolean,
        }),
      ),
    )

    const images: JobImage[] = []
    for (const r of results) {
      if (r.status === 'fulfilled' && r.value.b64) {
        const saved = await saveGeneratedImage(r.value.b64, {
          prompt: r.value.textPrompt,
          userPrompt: prompt as string,
          revisedPrompt: r.value.revisedPrompt,
          mode: (mode as string) ?? 'auto',
          quality: (quality as string) ?? 'auto',
          size: (size as string) ?? '1024x1024',
          moderation: (moderation as string) ?? 'auto',
          model: (model as string) ?? 'gpt-5.4-mini',
          background: (background as string) ?? null,
          outputCompression: (outputCompression as number) ?? null,
          workspaceId: (workspaceId as string) ?? null,
          usage: r.value.usage,
          webSearchCalls: r.value.webSearchCalls,
          responseId: r.value.responseId,
        })
        images.push({
          image: '',  // No base64 — client uses /images/ URL
          filename: saved.filename,
          revisedPrompt: r.value.revisedPrompt,
          usage: r.value.usage,
        })
      }
    }

    const failedCount = results.filter((r) => r.status === 'rejected' || (r.status === 'fulfilled' && !r.value.b64)).length
    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1)
    const job = jobs.get(jobId)
    if (!job) return // Job was cleaned up

    if (images.length === 0) {
      const firstError = results.find((r) => r.status === 'rejected')
      const errMsg = firstError && firstError.status === 'rejected'
        ? (firstError.reason as Error).message
        : 'All generation attempts failed (output filter)'
      const classified = classifyError(errMsg)
      console.log(`[gen ${ts()}] ✗ ${classified.code} (${elapsed}s) — ${classified.message}`)
      job.status = 'failed'
      job.error = classified.message
      job.errorCode = classified.code
      job.retryable = classified.retryable
      return
    }

    if (failedCount > 0) {
      console.log(`[gen ${ts()}] ✓ ${images.length}/${count} image(s) saved, ${failedCount} failed (${elapsed}s)`)
    } else {
      console.log(`[gen ${ts()}] ✓ ${images.length} image(s) saved (${elapsed}s)`)
    }
    job.status = 'completed'
    job.images = images
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    const classified = classifyError(msg)
    console.log(`[gen ${ts()}] ✗ ${classified.code} — ${classified.message}`)
    const job = jobs.get(jobId)
    if (job) {
      job.status = 'failed'
      job.error = classified.message
      job.errorCode = classified.code
      job.retryable = classified.retryable
    }
  }
}

// ── Vite plugin ────────────────────────────────────────────────────────

/**
 * Vite plugin that serves the SupporDuck API.
 * Replaces the standalone Express server.
 */
export function apiPlugin(): Plugin {
  return {
    name: 'supporduck-api',

    configureServer(server) {
      // Start OAuth proxy child process
      startOAuthProxy(OAUTH_PROXY_PORT)

      // Generate thumbnails for existing images (runs in background)
      migrateExistingThumbnails()

      // ── Static image & metadata serving ────────────────────────────
      // Serves generated images and their JSON sidecars from disk.
      // URL: /images/{workspaceId}/{filename}
      // For metadata: /images/{workspaceId}/{filename}?meta
      server.middlewares.use('/images', (req: IncomingMessage, res: ServerResponse, next) => {
        if (req.method !== 'GET') return next()
        const urlParts = (req.url ?? '').split('?')
        const pathname = urlParts[0]
        const query = urlParts[1] ?? ''
        const parts = pathname.split('/').filter(Boolean)
        if (parts.length < 1) return next()

        let workspaceId: string | null
        let filename: string
        if (parts.length === 1) {
          workspaceId = null
          filename = parts[0]
        } else {
          workspaceId = decodeURIComponent(parts[0])
          filename = parts[1]
        }

        // Metadata sidecar request: ?meta
        if (query === 'meta') {
          // Try .meta/ subdirectory first, then legacy root
          const newMetaPath = getMetaPath(workspaceId, filename)
          const legacyMetaPath = getImagePath(workspaceId, `${filename}.json`)
          const metaPath = existsSync(newMetaPath) ? newMetaPath : legacyMetaPath
          if (!existsSync(metaPath)) {
            json(res, 404, { error: 'Metadata not found' })
            return
          }
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
          createReadStream(metaPath).pipe(res)
          return
        }

        // Thumbnail request: ?thumb
        if (query === 'thumb') {
          const thumbPath = getThumbPath(workspaceId, filename)
          if (existsSync(thumbPath)) {
            res.writeHead(200, { 'Content-Type': 'image/webp', 'Cache-Control': 'public, max-age=31536000, immutable' })
            createReadStream(thumbPath).pipe(res)
            return
          }
          // Fallback: serve original if no thumbnail exists yet
        }

        const filepath = getImagePath(workspaceId, filename)
        if (!existsSync(filepath)) {
          json(res, 404, { error: 'Image not found' })
          return
        }

        const ext = filename.split('.').pop()?.toLowerCase()
        const mime = ext === 'jpeg' || ext === 'jpg' ? 'image/jpeg'
          : ext === 'webp' ? 'image/webp'
          : 'image/png'
        res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'public, max-age=31536000, immutable' })
        createReadStream(filepath).pipe(res)
      })

      // POST /api/open-folder -- open generated image in the OS file manager
      server.middlewares.use('/api/open-folder', async (req: IncomingMessage, res: ServerResponse, next) => {
        if (req.method !== 'POST') return next()

        const body = await readBody(req)
        const workspaceId = typeof body.workspaceId === 'string' ? body.workspaceId : null
        const filename = typeof body.filename === 'string' ? body.filename : ''

        if (!filename) {
          json(res, 400, { error: 'filename is required' })
          return
        }
        if (workspaceId && (workspaceId.includes('/') || workspaceId.includes('\\') || workspaceId.includes('..'))) {
          json(res, 400, { error: 'Invalid workspaceId' })
          return
        }
        const filepath = resolveGeneratedImagePath(workspaceId, filename)
        if (!filepath) {
          json(res, 400, { error: 'Invalid filename' })
          return
        }

        if (!existsSync(filepath)) {
          json(res, 404, { error: 'Image not found' })
          return
        }

        try {
          await openInFileManager(filepath)
          console.log(`[storage] Opened folder for ${filename}`)
          json(res, 200, { ok: true })
        } catch (error) {
          console.error(`[storage] Failed to open folder for ${filename}:`, error)
          json(res, 500, { error: 'Failed to open folder' })
        }
      })

      // POST /api/generate — accept job and return immediately
      server.middlewares.use('/api/generate', async (req: IncomingMessage, res: ServerResponse, next) => {
        if (req.method !== 'POST') return next()

        const body = await readBody(req)
        const { prompt, n, requestId } = body as Record<string, unknown>

        if (!prompt) {
          json(res, 400, { error: 'Prompt is required' })
          return
        }

        const jobId = (requestId as string) || `job_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
        const count = Math.min(Math.max(parseInt(String(n)) || 1, 1), 8)

        // Register job and start processing in background
        jobs.set(jobId, {
          status: 'generating',
          images: [],
          requestedCount: count,
          error: null,
          errorCode: null,
          retryable: false,
          createdAt: Date.now(),
        })

        // Fire and forget — don't await
        processJob(jobId, body)

        json(res, 202, { jobId })
      })

      // GET /api/jobs?ids=id1,id2,... — poll for job status
      server.middlewares.use('/api/jobs', async (req: IncomingMessage, res: ServerResponse, next) => {
        if (req.method !== 'GET') return next()

        const url = new URL(req.url ?? '/', `http://${req.headers.host}`)
        const idsParam = url.searchParams.get('ids')

        if (!idsParam) {
          json(res, 400, { error: 'ids query parameter is required' })
          return
        }

        const ids = idsParam.split(',').filter(Boolean)
        const result: Record<string, Job | null> = {}

        for (const id of ids) {
          result[id] = jobs.get(id) ?? null
        }

        json(res, 200, { jobs: result })
      })

      // GET /api/history
      server.middlewares.use('/api/history', async (req: IncomingMessage, res: ServerResponse, next) => {
        if (req.method !== 'GET') return next()

        const url = new URL(req.url ?? '/', `http://${req.headers.host}`)

        // /api/history/image?workspaceId=...&filename=...
        if (url.pathname === '/api/history/image') {
          const workspaceId = url.searchParams.get('workspaceId') || null
          const filename = url.searchParams.get('filename')

          if (!filename) {
            json(res, 400, { error: 'filename is required' })
            return
          }

          const filepath = getImagePath(workspaceId, filename)
          if (!existsSync(filepath)) {
            json(res, 404, { error: 'Image not found' })
            return
          }

          res.writeHead(200)
          createReadStream(filepath).pipe(res)
          return
        }

        // /api/history?workspaceId=...
        try {
          const workspaceId = url.searchParams.get('workspaceId') || null
          const entries = await loadHistory(workspaceId)
          json(res, 200, { entries })
        } catch {
          json(res, 500, { error: 'Failed to load history' })
        }
      })
    },
  }
}
