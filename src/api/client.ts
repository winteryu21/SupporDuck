export type GenerateRequest = {
  prompt: string
  quality?: string
  size?: string
  moderation?: string
  model?: string
  imageModel?: string
  mode?: 'auto' | 'direct'
  references?: string[]
  background?: string
  outputCompression?: number
  n?: number
  workspaceId?: string | null
  requestId?: string
  useQualityGuide?: boolean
  useStyleGuide?: boolean
}

export type GeneratedImage = {
  image: string       // data:image/png;base64,...
  filename: string
  revisedPrompt: string | null
  usage: Record<string, unknown> | null
}

export type SubmitResponse = {
  jobId: string
}

export type JobStatus = {
  status: 'generating' | 'completed' | 'failed'
  images: GeneratedImage[]
  requestedCount: number
  error: string | null
  errorCode: string | null
  retryable: boolean
}

export type JobsResponse = {
  jobs: Record<string, JobStatus | null>
}

export type ErrorResponse = {
  error: string
  code?: string
  retryable?: boolean
}

/** Custom error that carries retryable flag from the server. */
export class ApiError extends Error {
  retryable: boolean
  constructor(message: string, retryable = false) {
    super(message)
    this.retryable = retryable
  }
}

/**
 * Submit a generation request. Returns immediately with a job ID.
 * The server processes the request in the background.
 */
export async function apiSubmitGenerate(req: GenerateRequest, signal?: AbortSignal): Promise<SubmitResponse> {
  let res: Response

  try {
    res = await fetch('/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
      signal,
    })
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw e
    throw new ApiError('Cannot connect to the server. Make sure to run: npm run dev', false)
  }

  if (!res.ok) {
    const contentType = res.headers.get('content-type') ?? ''
    if (contentType.includes('application/json')) {
      const err: ErrorResponse = await res.json()
      throw new ApiError(
        err.error || `Generation failed (${res.status})`,
        err.retryable ?? false,
      )
    }
    throw new ApiError(`Server error (${res.status}). Check the server console.`, false)
  }

  return res.json()
}

/**
 * Poll for the status of one or more jobs.
 */
export async function apiPollJobs(ids: string[]): Promise<JobsResponse> {
  const res = await fetch(`/api/jobs?ids=${ids.join(',')}`)
  if (!res.ok) throw new ApiError('Failed to poll job status', false)
  return res.json()
}

export type HistoryEntry = {
  filename: string
  prompt: string
  userPrompt: string
  revisedPrompt: string | null
  mode: string
  quality: string
  size: string
  format: string
  background: string | null
  moderation: string
  model: string
  workspaceId: string | null
  createdAt: number
}

/**
 * Open the generated image in the OS file manager.
 */
export async function apiOpenImageFolder(
  workspaceId: string | null,
  filename: string,
): Promise<void> {
  const res = await fetch('/api/open-folder', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ workspaceId, filename }),
  })
  if (!res.ok) {
    const data = await res.json().catch(() => ({ error: 'Failed to open folder' })) as ErrorResponse
    throw new Error(data.error || 'Failed to open folder')
  }
}

/**
 * Load generation history for a workspace.
 */
export async function apiLoadHistory(workspaceId: string | null): Promise<HistoryEntry[]> {
  const params = workspaceId ? `?workspaceId=${workspaceId}` : ''
  const res = await fetch(`/api/history${params}`)
  if (!res.ok) throw new Error('Failed to load history')
  const data = await res.json()
  return data.entries
}

/**
 * Get the URL for a generated image (served as static file).
 */
export function getImageUrl(workspaceId: string | null, filename: string): string {
  const wsPath = workspaceId ? encodeURIComponent(workspaceId) : '_scratchpad'
  return `/images/${wsPath}/${filename}`
}

/**
 * Get the thumbnail URL for a generated image (256px WebP).
 * Falls back to the original if no thumbnail exists.
 */
export function getThumbUrl(workspaceId: string | null, filename: string): string {
  return `${getImageUrl(workspaceId, filename)}?thumb`
}

/**
 * Fetch the JSON sidecar metadata for a generated image.
 */
export async function apiLoadImageMeta(
  workspaceId: string | null,
  filename: string,
): Promise<Record<string, unknown>> {
  const url = `${getImageUrl(workspaceId, filename)}?meta`
  const res = await fetch(url)
  if (!res.ok) throw new Error('Failed to load image metadata')
  return res.json()
}

/** @deprecated Use getImageUrl instead */
export const getHistoryImageUrl = getImageUrl
