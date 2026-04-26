import { mkdir, writeFile, readdir, readFile } from 'fs/promises'
import { randomBytes } from 'crypto'
import { join } from 'path'
import { homedir } from 'os'

const BASE_DIR = join(homedir(), '.supporduck', 'generated')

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
 * Save a generated image and its metadata sidecar JSON.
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

  await writeFile(filepath, Buffer.from(b64, 'base64'))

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
