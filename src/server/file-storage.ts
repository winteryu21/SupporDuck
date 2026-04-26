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
  revisedPrompt: string | null
  quality: string
  size: string
  model: string
  format: string
  workspaceId: string | null
  createdAt: number
}

/**
 * Save a generated image and its metadata sidecar JSON.
 */
export async function saveGeneratedImage(
  b64: string,
  opts: {
    prompt: string
    quality: string
    size: string
    model: string
    revisedPrompt: string | null
    workspaceId: string | null
    format?: string
  },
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
    revisedPrompt: opts.revisedPrompt,
    quality: opts.quality,
    size: opts.size,
    model: opts.model,
    format,
    workspaceId: opts.workspaceId,
    createdAt: Date.now(),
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
