import { Router, type Request, type Response } from 'express'
import { generateImage } from '../services/image-gen.ts'
import { saveGeneratedImage } from '../services/file-storage.ts'
import { classifyError } from '../errors/classify.ts'

export const generateRouter = Router()

/**
 * POST /api/generate
 * Generate one or more images from a text prompt.
 */
generateRouter.post('/', async (req: Request, res: Response) => {
  try {
    const {
      prompt,
      quality,
      size,
      moderation,
      model,
      mode,
      references,
      background,
      outputCompression,
      n,
      workspaceId,
    } = req.body

    if (!prompt) {
      res.status(400).json({ error: 'Prompt is required' })
      return
    }

    const count = Math.min(Math.max(parseInt(n) || 1, 1), 8)

    const results = await Promise.allSettled(
      Array.from({ length: count }, () =>
        generateImage({
          prompt, quality, size, moderation, model, mode,
          references, background, outputCompression,
        }),
      ),
    )

    const images = []
    for (const r of results) {
      if (r.status === 'fulfilled' && r.value.b64) {
        const saved = await saveGeneratedImage(r.value.b64, {
          prompt,
          quality: quality ?? 'medium',
          size: size ?? '1024x1024',
          model: model ?? 'gpt-5.4-mini',
          revisedPrompt: r.value.revisedPrompt,
          workspaceId: workspaceId ?? null,
        })
        images.push({
          image: `data:image/png;base64,${r.value.b64}`,
          filename: saved.filename,
          revisedPrompt: r.value.revisedPrompt,
          usage: r.value.usage,
        })
      }
    }

    if (images.length === 0) {
      const firstError = results.find((r) => r.status === 'rejected')
      const errMsg = firstError && firstError.status === 'rejected'
        ? (firstError.reason as Error).message
        : 'All generation attempts failed (output filter)'
      const classified = classifyError(errMsg)
      res.status(classified.status).json({ error: classified.message, code: classified.code, retryable: classified.retryable })
      return
    }

    res.json({ images, count: images.length })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    const classified = classifyError(msg)
    res.status(classified.status).json({ error: classified.message, code: classified.code, retryable: classified.retryable })
  }
})
