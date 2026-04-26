import type { IncomingMessage, ServerResponse } from 'http'
import type { Plugin } from 'vite'
import { generateImage } from './image-gen.ts'
import { saveGeneratedImage, loadHistory, getImagePath } from './file-storage.ts'
import { classifyError } from './classify.ts'
import { startOAuthProxy } from './oauth-proxy.ts'
import { OAUTH_PROXY_PORT } from './constants.ts'
import { existsSync, createReadStream } from 'fs'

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

/**
 * Vite plugin that serves the SupporDuck API.
 * Replaces the standalone Express server.
 */
export function apiPlugin(): Plugin {
  return {
    name: 'supporduck-api',

    configureServer(server) {
      // Start OAuth proxy when Vite dev server starts
      startOAuthProxy(OAUTH_PROXY_PORT)

      // POST /api/generate
      server.middlewares.use('/api/generate', async (req: IncomingMessage, res: ServerResponse, next) => {
        if (req.method !== 'POST') return next()

        try {
          const body = await readBody(req)
          const {
            prompt, quality, size, moderation, model, mode,
            references, background, outputCompression, n, workspaceId,
          } = body as Record<string, unknown>

          if (!prompt) {
            json(res, 400, { error: 'Prompt is required' })
            return
          }

          const count = Math.min(Math.max(parseInt(String(n)) || 1, 1), 8)
          const promptPreview = String(prompt).slice(0, 60) + (String(prompt).length > 60 ? '...' : '')
          const startTime = Date.now()
          console.log(`[gen] ← "${promptPreview}" (n=${count}, ${mode || 'auto'}, ${size || 'auto'})`)

          const results = await Promise.allSettled(
            Array.from({ length: count }, () =>
              generateImage({
                prompt: prompt as string,
                quality: quality as string,
                size: size as string,
                moderation: moderation as string,
                model: model as string,
                mode: mode as 'auto' | 'direct',
                references: references as string[],
                background: background as string,
                outputCompression: outputCompression as number,
              }),
            ),
          )

          const images = []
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
                image: `data:image/png;base64,${r.value.b64}`,
                filename: saved.filename,
                revisedPrompt: r.value.revisedPrompt,
                usage: r.value.usage,
              })
            }
          }

          const failedCount = results.filter((r) => r.status === 'rejected' || (r.status === 'fulfilled' && !r.value.b64)).length

          if (images.length === 0) {
            const firstError = results.find((r) => r.status === 'rejected')
            const errMsg = firstError && firstError.status === 'rejected'
              ? (firstError.reason as Error).message
              : 'All generation attempts failed (output filter)'
            const classified = classifyError(errMsg)
            console.log(`[gen] ✗ ${classified.code} (${((Date.now() - startTime) / 1000).toFixed(1)}s) — ${classified.message}`)
            json(res, classified.status, { error: classified.message, code: classified.code, retryable: classified.retryable })
            return
          }

          const elapsed = ((Date.now() - startTime) / 1000).toFixed(1)
          if (failedCount > 0) {
            console.log(`[gen] ✓ ${images.length}/${count} image(s) saved, ${failedCount} failed (${elapsed}s)`)
          } else {
            console.log(`[gen] ✓ ${images.length} image(s) saved (${elapsed}s)`)
          }
          json(res, 200, { images, count: images.length, requestedCount: count })
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          const classified = classifyError(msg)
          console.log(`[gen] ✗ ${classified.code} — ${classified.message}`)
          json(res, classified.status, { error: classified.message, code: classified.code, retryable: classified.retryable })
        }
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
