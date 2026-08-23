import { mkdir, writeFile, readdir, readFile, rename, unlink } from 'fs/promises'
import { existsSync } from 'fs'
import { randomBytes } from 'crypto'
import { basename, join } from 'path'
import { homedir } from 'os'
import sharp from 'sharp'
import type { ImageFormat, PromptMode, WebSearchSource } from '../shared/contracts.ts'

const BASE_DIR = join(homedir(), '.supporduck', 'generated')
const THUMB_SIZE = 256
const META_SUBDIR = '.meta'
const THUMB_SUBDIR = '.thumbs'
const pendingMetadataEnrichments = new Set<string>()

/**
 * Get the storage directory for a workspace (or scratchpad).
 */
function getWorkspaceDir(workspaceId: string | null, baseDir = BASE_DIR): string {
  return join(baseDir, workspaceId ?? '_scratchpad')
}

export type ImageMeta = {
  schemaVersion?: 2 | 3 | 4 | 5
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
  imageModel?: string | null
  provider: string
  workspaceId: string | null
  createdAt: number
  usage: Record<string, unknown> | null
  webSearchCalls: number
  responseId: string | null
  requested?: {
    size: string
    format: ImageFormat
    model: string
    imageModel?: string | null
    orchestratorModel?: string | null
  }
  actual?: {
    width: number | null
    height: number | null
    format: ImageFormat | null
    model: string | null
  }
  warningCodes?: string[]
  promptProvenance?: {
    original: string
    enhanced: string | null
    approved: string
    sent: string
    revised: string | null
    mode: PromptMode | 'faithful' | 'assisted'
  }
  developerInstruction?: {
    text: string
    version: string
    stage?: 'enhancement' | 'orchestration'
  }
  request?: {
    orchestratorModel: string | null
    imageModel?: string
    quality: string
    size: string
    format: ImageFormat
    encodingQuality: number | null
    background: string
    moderation: string
    referenceCount: number
    useWebSearch?: boolean
    additionalOrchestratorInstructions?: string | null
  }
  providerOutput?: {
    transport: 'oauth_responses_image_generation' | 'oauth_images_generation' | 'oauth_images_edit'
    responseId: string | null
    imageModel: string | null
    width: number | null
    height: number | null
    format: ImageFormat | null
    usage: Record<string, unknown> | null
    moderationDetails: Record<string, unknown> | null
    webSearchCalls?: number
    webSearchSources?: WebSearchSource[]
  }
  storedOutput?: {
    filename: string
    width: number | null
    height: number | null
    format: ImageFormat
    encodingQuality: number | null
  }
}

export type SaveImageOpts = {
  originalPrompt: string
  enhancedPrompt: string | null
  approvedPrompt: string
  sentPrompt: string
  revisedPrompt: string | null
  promptMode: PromptMode
  developerPrompt: string | null
  developerPromptVersion: string | null
  quality: string
  size: string
  format: ImageFormat
  background?: string | null
  encodingQuality?: number | null
  moderation: string
  orchestratorModel: string | null
  requestedImageModel: string
  providerImageModel: string | null
  transport: 'oauth_responses_image_generation' | 'oauth_images_generation' | 'oauth_images_edit'
  moderationDetails: Record<string, unknown> | null
  referenceCount: number
  workspaceId: string | null
  usage: Record<string, unknown> | null
  responseId: string | null
  useWebSearch: boolean
  additionalOrchestratorInstructions?: string | null
  webSearchCalls: number
  webSearchSources: WebSearchSource[]
}

export type StoredImageMetadataKey = {
  workspaceId: string | null
  filename: string
}

function normalizeFormat(format: string | undefined): ImageFormat | null {
  if (format === 'png' || format === 'webp') return format
  if (format === 'jpeg' || format === 'jpg') return 'jpeg'
  return null
}

export type ImageOutputInspection = {
  width: number | null
  height: number | null
  format: ImageFormat | null
  warningCodes: string[]
}

async function inspectImage(image: Buffer): Promise<Omit<ImageOutputInspection, 'warningCodes'>> {
  const metadata = await sharp(image).metadata()
  return {
    width: metadata.width ?? null,
    height: metadata.height ?? null,
    format: normalizeFormat(metadata.format),
  }
}

/** Inspect provider bytes without modifying them and compare them with the request. */
export async function inspectImageOutput(
  image: Buffer,
  requestedSize: string,
  requestedFormat: ImageFormat,
): Promise<ImageOutputInspection> {
  const inspected = await inspectImage(image)
  const actualSize = inspected.width && inspected.height
    ? `${inspected.width}x${inspected.height}`
    : null
  const warningCodes: string[] = []
  if (requestedSize !== 'auto' && actualSize && actualSize !== requestedSize) {
    warningCodes.push('OUTPUT_SIZE_MISMATCH')
  }
  if (inspected.format && inspected.format !== requestedFormat) {
    warningCodes.push('OUTPUT_FORMAT_MISMATCH')
  }
  return {
    ...inspected,
    warningCodes,
  }
}

export type PreparedImageOutput = {
  bytes: Buffer
  provider: Omit<ImageOutputInspection, 'warningCodes'>
  stored: Omit<ImageOutputInspection, 'warningCodes'> & { format: ImageFormat }
  warningCodes: string[]
}

/** Convert only the file encoding. Pixel dimensions are never resized or cropped. */
export async function prepareImageForStorage(
  providerBytes: Buffer,
  requestedSize: string,
  requestedFormat: ImageFormat,
  encodingQuality: number | null = null,
): Promise<PreparedImageOutput> {
  const provider = await inspectImage(providerBytes)
  const actualSize = provider.width && provider.height
    ? `${provider.width}x${provider.height}`
    : null
  const warningCodes = requestedSize !== 'auto' && actualSize && actualSize !== requestedSize
    ? ['OUTPUT_SIZE_MISMATCH']
    : []
  const quality = Math.min(100, Math.max(1, encodingQuality ?? 90))

  let bytes: Buffer
  if (requestedFormat === 'png') {
    bytes = provider.format === 'png' ? providerBytes : await sharp(providerBytes).png().toBuffer()
  } else if (requestedFormat === 'jpeg') {
    bytes = await sharp(providerBytes).jpeg({ quality }).toBuffer()
  } else {
    bytes = await sharp(providerBytes).webp({ quality }).toBuffer()
  }

  const inspectedStored = await inspectImage(bytes)
  return {
    bytes,
    provider,
    stored: {
      width: inspectedStored.width,
      height: inspectedStored.height,
      format: inspectedStored.format ?? requestedFormat,
    },
    warningCodes,
  }
}

async function writeAtomic(path: string, data: Buffer | string): Promise<void> {
  const tempPath = `${path}.${randomBytes(4).toString('hex')}.tmp`
  try {
    await writeFile(tempPath, data)
    await rename(tempPath, path)
  } catch (error) {
    await unlink(tempPath).catch(() => undefined)
    throw error
  }
}

/** Enrich legacy sidecars after serving them so history loading stays responsive. */
function queueLegacyMetadataEnrichment(
  workspaceDir: string,
  metaPath: string,
  meta: ImageMeta,
): void {
  if (meta.schemaVersion === 3 || meta.schemaVersion === 4 || meta.schemaVersion === 5) return
  if (
    meta.schemaVersion === 2 &&
    meta.requested &&
    meta.actual &&
    Array.isArray(meta.warningCodes)
  ) return
  if (pendingMetadataEnrichments.has(metaPath)) return
  if (basename(meta.filename) !== meta.filename) return

  pendingMetadataEnrichments.add(metaPath)
  void (async () => {
    const imagePath = join(workspaceDir, meta.filename)
    if (!existsSync(imagePath)) return

    const imageMetadata = await sharp(imagePath).metadata()
    const requestedFormat = meta.requested?.format ?? normalizeFormat(meta.format) ?? 'png'
    const actualFormat = normalizeFormat(imageMetadata.format)
    const requestedSize = meta.requested?.size ?? meta.size
    const actualSize = imageMetadata.width && imageMetadata.height
      ? `${imageMetadata.width}x${imageMetadata.height}`
      : null
    const imageModel = meta.imageModel ?? meta.requested?.imageModel ?? 'unknown'
    const warningCodes = new Set(meta.warningCodes ?? [])

    if (requestedSize !== 'auto' && actualSize && requestedSize !== actualSize) {
      warningCodes.add('OUTPUT_SIZE_MISMATCH')
    }
    if (actualFormat && requestedFormat !== actualFormat) {
      warningCodes.add('OUTPUT_FORMAT_MISMATCH')
    }

    const enriched: ImageMeta = {
      ...meta,
      schemaVersion: 2,
      format: actualFormat ?? requestedFormat,
      imageModel,
      requested: {
        size: requestedSize,
        format: requestedFormat,
        model: meta.requested?.model ?? meta.model,
        imageModel,
      },
      actual: {
        width: imageMetadata.width ?? null,
        height: imageMetadata.height ?? null,
        format: actualFormat,
        model: meta.actual?.model ?? (imageModel === 'unknown' ? null : imageModel),
      },
      warningCodes: [...warningCodes],
    }
    await writeAtomic(metaPath, JSON.stringify(enriched, null, 2))
  })().catch((error: unknown) => {
    console.warn(`[storage] Failed to enrich metadata for ${meta.filename}:`, error)
  }).finally(() => {
    pendingMetadataEnrichments.delete(metaPath)
  })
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

export function buildImageMetadata(
  filename: string,
  opts: SaveImageOpts,
  prepared: PreparedImageOutput,
): ImageMeta {
  const compatibilityModel = opts.orchestratorModel ?? opts.requestedImageModel
  return {
    schemaVersion: 5,
    filename,
    prompt: opts.sentPrompt,
    userPrompt: opts.originalPrompt,
    revisedPrompt: opts.revisedPrompt,
    mode: opts.promptMode,
    quality: opts.quality,
    size: opts.size,
    format: prepared.stored.format,
    background: opts.background ?? null,
    outputCompression: opts.encodingQuality ?? null,
    moderation: opts.moderation,
    model: compatibilityModel,
    imageModel: opts.providerImageModel,
    provider: opts.transport === 'oauth_responses_image_generation'
      ? 'oauth-responses'
      : 'oauth-images',
    workspaceId: opts.workspaceId,
    createdAt: Date.now(),
    usage: opts.usage,
    webSearchCalls: opts.webSearchCalls,
    responseId: opts.responseId,
    requested: {
      size: opts.size,
      format: opts.format,
      model: compatibilityModel,
      imageModel: opts.requestedImageModel,
      orchestratorModel: opts.orchestratorModel,
    },
    actual: {
      width: prepared.provider.width,
      height: prepared.provider.height,
      format: prepared.stored.format,
      model: opts.providerImageModel,
    },
    warningCodes: prepared.warningCodes,
    promptProvenance: {
      original: opts.originalPrompt,
      enhanced: opts.enhancedPrompt,
      approved: opts.approvedPrompt,
      sent: opts.sentPrompt,
      revised: opts.revisedPrompt,
      mode: opts.promptMode,
    },
    ...(opts.developerPrompt && opts.developerPromptVersion
      ? {
          developerInstruction: {
            text: opts.developerPrompt,
            version: opts.developerPromptVersion,
            stage: 'orchestration' as const,
          },
        }
      : {}),
    request: {
      orchestratorModel: opts.orchestratorModel,
      imageModel: opts.requestedImageModel,
      quality: opts.quality,
      size: opts.size,
      format: opts.format,
      encodingQuality: opts.encodingQuality ?? null,
      background: opts.background ?? 'auto',
      moderation: opts.moderation,
      referenceCount: opts.referenceCount,
      useWebSearch: opts.useWebSearch,
      additionalOrchestratorInstructions: opts.additionalOrchestratorInstructions ?? null,
    },
    providerOutput: {
      transport: opts.transport,
      responseId: opts.responseId,
      imageModel: opts.providerImageModel,
      width: prepared.provider.width,
      height: prepared.provider.height,
      format: prepared.provider.format,
      usage: opts.usage,
      moderationDetails: opts.moderationDetails,
      webSearchCalls: opts.webSearchCalls,
      webSearchSources: opts.webSearchSources,
    },
    storedOutput: {
      filename,
      width: prepared.stored.width,
      height: prepared.stored.height,
      format: prepared.stored.format,
      encodingQuality: opts.format === 'png'
        ? null
        : Math.min(100, Math.max(1, opts.encodingQuality ?? 90)),
    },
  }
}

/**
 * Save a generated image and its metadata sidecar JSON.
 * Provider pixels are preserved while the file encoding is converted to the
 * requested PNG, JPEG, or WebP format. A WebP thumbnail is also generated.
 *
 * Directory layout:
 *   {workspaceDir}/{filename}              — locally encoded image
 *   {workspaceDir}/.meta/{filename}.json  — metadata sidecar
 *   {workspaceDir}/.thumbs/{thumbName}    — 256px WebP thumbnail
 */
export async function saveGeneratedImage(
  b64: string,
  opts: SaveImageOpts,
): Promise<ImageMeta> {
  const dir = getWorkspaceDir(opts.workspaceId)
  const metaDir = join(dir, META_SUBDIR)
  const thumbDir = join(dir, THUMB_SUBDIR)
  await Promise.all([
    mkdir(dir, { recursive: true }),
    mkdir(metaDir, { recursive: true }),
    mkdir(thumbDir, { recursive: true }),
  ])

  const rand = randomBytes(4).toString('hex')
  const prepared = await prepareImageForStorage(
    Buffer.from(b64, 'base64'),
    opts.size,
    opts.format,
    opts.encodingQuality ?? null,
  )
  const filename = `${Date.now()}_${rand}.${prepared.stored.format}`
  const filepath = join(dir, filename)
  await writeAtomic(filepath, prepared.bytes)

  // Complete the thumbnail before publishing the queue item so list views never
  // fall back to loading the full-resolution image during completion bursts.
  const thumbPath = join(thumbDir, getThumbFilename(filename))
  const meta = buildImageMetadata(filename, opts, prepared)
  const thumb = await generateThumbnail(prepared.bytes)
  await Promise.all([
    writeAtomic(join(metaDir, `${filename}.json`), JSON.stringify(meta, null, 2)),
    thumb ? writeAtomic(thumbPath, thumb) : Promise.resolve(),
  ])

  return meta
}

/**
 * Load history for a workspace (or scratchpad).
 * Returns metadata entries sorted by creation time (newest first).
 * Reads from .meta/ subdirectory, with fallback to root for legacy files.
 */
export async function loadHistory(workspaceId: string | null): Promise<ImageMeta[]> {
  const dir = getWorkspaceDir(workspaceId)
  const metaDir = join(dir, META_SUBDIR)

  const entries: ImageMeta[] = []

  // Read from .meta/ subdirectory (new layout)
  try {
    const files = await readdir(metaDir)
    const jsonFiles = files.filter((f) => f.endsWith('.json'))
    for (const jf of jsonFiles) {
      try {
        const raw = await readFile(join(metaDir, jf), 'utf-8')
        const meta = JSON.parse(raw) as ImageMeta
        entries.push(meta)
        queueLegacyMetadataEnrichment(dir, join(metaDir, jf), meta)
      } catch {
        // Skip corrupted metadata files
      }
    }
  } catch {
    // .meta/ doesn't exist yet
  }

  // Fallback: read legacy JSON files from root directory
  try {
    const files = await readdir(dir)
    const legacyJsonFiles = files.filter((f) => f.endsWith('.json'))
    const existingFilenames = new Set(entries.map((e) => e.filename))
    for (const jf of legacyJsonFiles) {
      try {
        const raw = await readFile(join(dir, jf), 'utf-8')
        const meta = JSON.parse(raw) as ImageMeta
        if (!existingFilenames.has(meta.filename)) {
          entries.push(meta)
          queueLegacyMetadataEnrichment(dir, join(dir, jf), meta)
        }
      } catch {
        // Skip corrupted metadata files
      }
    }
  } catch {
    // Directory doesn't exist yet
  }

  return entries.sort((a, b) => b.createdAt - a.createdAt)
}

/** Load one sidecar from the current layout with a legacy-root fallback. */
export async function loadImageMetadata(
  workspaceId: string | null,
  filename: string,
): Promise<ImageMeta | null> {
  if (basename(filename) !== filename || filename === '.' || filename === '..') return null
  const dir = getWorkspaceDir(workspaceId)
  const paths = [
    join(dir, META_SUBDIR, `${filename}.json`),
    join(dir, `${filename}.json`),
  ]

  for (const path of paths) {
    try {
      const meta = JSON.parse(await readFile(path, 'utf-8')) as ImageMeta
      if (meta.filename !== filename) return null
      return { ...meta, workspaceId }
    } catch {
      // Try the legacy location when the current sidecar is absent or invalid.
    }
  }
  return null
}

/** List sidecar-backed images without parsing every metadata document. */
export async function listStoredImageMetadataKeys(): Promise<StoredImageMetadataKey[]> {
  let workspaceEntries
  try {
    workspaceEntries = await readdir(BASE_DIR, { withFileTypes: true })
  } catch {
    return []
  }

  const keys = new Map<string, StoredImageMetadataKey>()
  for (const workspaceEntry of workspaceEntries) {
    if (!workspaceEntry.isDirectory()) continue
    if (workspaceEntry.name !== '_scratchpad' && !/^[A-Za-z0-9_-]+$/.test(workspaceEntry.name)) {
      continue
    }
    const workspaceId = workspaceEntry.name === '_scratchpad' ? null : workspaceEntry.name
    const dir = join(BASE_DIR, workspaceEntry.name)
    const metadataDirectories = [join(dir, META_SUBDIR), dir]

    for (const metadataDir of metadataDirectories) {
      let files: string[]
      try {
        files = await readdir(metadataDir)
      } catch {
        continue
      }
      for (const file of files) {
        if (!file.endsWith('.json')) continue
        const filename = file.slice(0, -'.json'.length)
        if (basename(filename) !== filename || !/\.(png|jpe?g|webp)$/i.test(filename)) continue
        const key = `${workspaceId ?? ''}\u0000${filename}`
        keys.set(key, { workspaceId, filename })
      }
    }
  }

  return [...keys.values()].sort((left, right) => right.filename.localeCompare(left.filename))
}

/**
 * Get the file path for serving a generated image.
 */
export function getImagePath(workspaceId: string | null, filename: string): string {
  return join(getWorkspaceDir(workspaceId), filename)
}

/**
 * Get the file path for a metadata sidecar JSON.
 */
export function getMetaPath(workspaceId: string | null, filename: string): string {
  const dir = getWorkspaceDir(workspaceId)
  return join(dir, META_SUBDIR, `${filename}.json`)
}

/**
 * Get the file path for a thumbnail.
 */
export function getThumbPath(workspaceId: string | null, filename: string): string {
  const dir = getWorkspaceDir(workspaceId)
  return join(dir, THUMB_SUBDIR, getThumbFilename(filename))
}

/** Permanently remove a stored image and every current or legacy companion file. */
export async function deleteGeneratedImageFiles(
  workspaceId: string | null,
  filename: string,
  baseDir = BASE_DIR,
): Promise<void> {
  if (workspaceId !== null && !/^[A-Za-z0-9_-]+$/.test(workspaceId)) {
    throw new Error('Invalid workspace ID.')
  }
  if (
    basename(filename) !== filename ||
    filename === '.' ||
    filename === '..' ||
    !/\.(png|jpe?g|webp)$/i.test(filename)
  ) {
    throw new Error('Invalid image filename.')
  }

  const dir = getWorkspaceDir(workspaceId, baseDir)
  const thumbFilename = getThumbFilename(filename)
  const paths = [
    join(dir, filename),
    join(dir, META_SUBDIR, `${filename}.json`),
    join(dir, `${filename}.json`),
    join(dir, THUMB_SUBDIR, thumbFilename),
    join(dir, thumbFilename),
  ]
  const failures: string[] = []
  await Promise.all(paths.map(async (path) => {
    try {
      await unlink(path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      failures.push(`${path}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }))
  if (failures.length > 0) {
    throw new Error(`Failed to delete one or more image files: ${failures.join('; ')}`)
  }
}

/**
 * Migrate existing files to the new directory layout:
 * - Move {filename}.json → .meta/{filename}.json
 * - Move {filename}_thumb.webp → .thumbs/{filename}_thumb.webp
 * - Generate missing thumbnails
 *
 * Called once at server startup.
 */
export async function migrateExistingThumbnails(signal?: AbortSignal): Promise<void> {
  try {
    const wsEntries = await readdir(BASE_DIR)
    let movedMeta = 0
    let movedThumbs = 0
    let generatedThumbs = 0

    for (const wsDir of wsEntries) {
      if (signal?.aborted) return
      const dir = join(BASE_DIR, wsDir)
      const metaDir = join(dir, META_SUBDIR)
      const thumbDir = join(dir, THUMB_SUBDIR)

      let files: string[]
      try {
        files = await readdir(dir)
      } catch {
        continue
      }

      // Ensure subdirectories exist
      await mkdir(metaDir, { recursive: true })
      await mkdir(thumbDir, { recursive: true })

      // Move legacy JSON sidecars to .meta/
      const jsonFiles = files.filter((f) => f.endsWith('.json'))
      for (const jf of jsonFiles) {
        if (signal?.aborted) return
        const src = join(dir, jf)
        const dst = join(metaDir, jf)
        if (!existsSync(dst)) {
          try {
            await rename(src, dst)
            movedMeta++
          } catch {
            // Skip if move fails
          }
        }
      }

      // Move legacy thumbs to .thumbs/
      const thumbFiles = files.filter((f) => f.includes('_thumb.'))
      for (const tf of thumbFiles) {
        if (signal?.aborted) return
        const src = join(dir, tf)
        const dst = join(thumbDir, tf)
        if (!existsSync(dst)) {
          try {
            await rename(src, dst)
            movedThumbs++
          } catch {
            // Skip if move fails
          }
        }
      }

      // Generate missing thumbnails
      const imageFiles = files.filter((f) =>
        !f.includes('_thumb.') &&
        !f.endsWith('.json') &&
        (f.endsWith('.png') || f.endsWith('.jpg') || f.endsWith('.jpeg') || f.endsWith('.webp')),
      )

      // Re-read .thumbs/ after moving
      let existingThumbs: Set<string>
      try {
        existingThumbs = new Set(await readdir(thumbDir))
      } catch {
        existingThumbs = new Set()
      }

      for (const img of imageFiles) {
        if (signal?.aborted) return
        const thumbName = getThumbFilename(img)
        if (existingThumbs.has(thumbName)) continue

        try {
          const imgBuffer = await readFile(join(dir, img))
          const thumb = await generateThumbnail(imgBuffer)
          if (thumb) {
            await writeFile(join(thumbDir, thumbName), thumb)
            generatedThumbs++
          }
        } catch {
          // Skip files that can't be processed
        }
      }
    }

    if (movedMeta + movedThumbs + generatedThumbs > 0) {
      console.log(
        `[storage] Migration: ${movedMeta} meta moved, ` +
        `${movedThumbs} thumbs moved, ${generatedThumbs} thumbs generated`,
      )
    }
  } catch {
    // BASE_DIR doesn't exist yet — nothing to migrate
  }
}
