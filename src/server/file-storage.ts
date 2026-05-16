import { mkdir, writeFile, readdir, readFile } from 'fs/promises'
import { existsSync } from 'fs'
import { randomBytes } from 'crypto'
import { join } from 'path'
import { homedir } from 'os'
import sharp from 'sharp'

const BASE_DIR = join(homedir(), '.supporduck', 'generated')
const THUMB_SIZE = 256

/**
 * Get the storage directory for a workspace (or scratchpad).
 */
function getWorkspaceDir(workspaceId: string | null): string {
  return join(BASE_DIR, workspaceId ?? '_scratchpad')
}

export type ImageMeta = {
  filename: string
  prompt: string
  userPrompt: string
  revisedPrompt: string | null
  mode: string
  quality: string
  size: string
  format: string
  background: string | null
  outputCompression: number | null
  moderation: string
  model: string
  provider: string
  workspaceId: string | null
  createdAt: number
  usage: Record<string, unknown> | null
  webSearchCalls: number
  responseId: string | null
}

export type SaveImageOpts = {
  /** The prompt sent to the API (may be wrapped/modified). */
  prompt: string
  /** The original user input before any modification. */
  userPrompt: string
  revisedPrompt: string | null
  mode: string
  quality: string
  size: string
  format?: string
  background?: string | null
  outputCompression?: number | null
  moderation: string
  model: string
  workspaceId: string | null
  usage: Record<string, unknown> | null
  webSearchCalls: number
  responseId: string | null
}

/**
 * Generate a WebP thumbnail for the given image buffer.
 * Returns the thumbnail buffer, or null on failure.
 */
async function generateThumbnail(imgBuffer: Buffer): Promise<Buffer | null> {
  try {
    return await sharp(imgBuffer)
      .resize(THUMB_SIZE, THUMB_SIZE, { fit: 'cover' })
      .webp({ quality: 70 })
      .toBuffer()
  } catch (e) {
    console.warn('[storage] Thumbnail generation failed:', e)
    return null
  }
}

/**
 * Get the thumbnail filename for a given image filename.
 */
export function getThumbFilename(filename: string): string {
  const dot = filename.lastIndexOf('.')
  const base = dot > 0 ? filename.substring(0, dot) : filename
  return `${base}_thumb.webp`
}

/**
 * Save a generated image and its metadata sidecar JSON.
 * Also generates a WebP thumbnail for gallery display.
 */
export async function saveGeneratedImage(
  b64: string,
  opts: SaveImageOpts,
): Promise<ImageMeta> {
  const dir = getWorkspaceDir(opts.workspaceId)
  await mkdir(dir, { recursive: true })

  const format = opts.format ?? 'png'
  const rand = randomBytes(4).toString('hex')
  const filename = `${Date.now()}_${rand}.${format}`
  const filepath = join(dir, filename)

  const imgBuffer = Buffer.from(b64, 'base64')
  await writeFile(filepath, imgBuffer)

  // Generate thumbnail (non-blocking — don't await to keep save fast)
  const thumbPath = join(dir, getThumbFilename(filename))
  generateThumbnail(imgBuffer).then(async (thumb) => {
    if (thumb) await writeFile(thumbPath, thumb)
  })

  const meta: ImageMeta = {
    filename,
    prompt: opts.prompt,
    userPrompt: opts.userPrompt,
    revisedPrompt: opts.revisedPrompt,
    mode: opts.mode,
    quality: opts.quality,
    size: opts.size,
    format,
    background: opts.background ?? null,
    outputCompression: opts.outputCompression ?? null,
    moderation: opts.moderation,
    model: opts.model,
    provider: 'oauth',
    workspaceId: opts.workspaceId,
    createdAt: Date.now(),
    usage: opts.usage,
    webSearchCalls: opts.webSearchCalls,
    responseId: opts.responseId,
  }

  await writeFile(`${filepath}.json`, JSON.stringify(meta, null, 2))

  return meta
}

/**
 * Load history for a workspace (or scratchpad).
 * Returns metadata entries sorted by creation time (newest first).
 */
export async function loadHistory(workspaceId: string | null): Promise<ImageMeta[]> {
  const dir = getWorkspaceDir(workspaceId)

  try {
    const files = await readdir(dir)
    const jsonFiles = files.filter((f) => f.endsWith('.json'))

    const entries: ImageMeta[] = []
    for (const jf of jsonFiles) {
      try {
        const raw = await readFile(join(dir, jf), 'utf-8')
        entries.push(JSON.parse(raw) as ImageMeta)
      } catch {
        // Skip corrupted metadata files
      }
    }

    return entries.sort((a, b) => b.createdAt - a.createdAt)
  } catch {
    // Directory doesn't exist yet
    return []
  }
}

/**
 * Get the file path for serving a generated image.
 */
export function getImagePath(workspaceId: string | null, filename: string): string {
  return join(getWorkspaceDir(workspaceId), filename)
}

/**
 * Generate thumbnails for all existing images that don't have one.
 * Called once at server startup.
 */
export async function migrateExistingThumbnails(): Promise<void> {
  try {
    const wsEntries = await readdir(BASE_DIR)
    let total = 0
    let generated = 0

    for (const wsDir of wsEntries) {
      const dir = join(BASE_DIR, wsDir)
      let files: string[]
      try {
        files = await readdir(dir)
      } catch {
        continue
      }

      // Find image files (exclude thumbs and json)
      const imageFiles = files.filter((f) =>
        !f.includes('_thumb.') &&
        !f.endsWith('.json') &&
        (f.endsWith('.png') || f.endsWith('.jpg') || f.endsWith('.jpeg') || f.endsWith('.webp')),
      )

      const existingThumbs = new Set(files.filter((f) => f.includes('_thumb.')))

      for (const img of imageFiles) {
        const thumbName = getThumbFilename(img)
        if (existingThumbs.has(thumbName)) continue

        total++
        try {
          const imgBuffer = await readFile(join(dir, img))
          const thumb = await generateThumbnail(imgBuffer)
          if (thumb) {
            await writeFile(join(dir, thumbName), thumb)
            generated++
          }
        } catch {
          // Skip files that can't be processed
        }
      }
    }

    if (total > 0) {
      console.log(`[storage] Thumbnail migration: ${generated}/${total} generated`)
    }
  } catch {
    // BASE_DIR doesn't exist yet — nothing to migrate
  }
}
