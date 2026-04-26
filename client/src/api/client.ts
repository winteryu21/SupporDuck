export type GenerateRequest = {
  prompt: string
  quality?: string
  size?: string
  moderation?: string
  model?: string
  mode?: 'auto' | 'direct'
  references?: string[]
  background?: string
  outputCompression?: number
  n?: number
  workspaceId?: string | null
}

export type GeneratedImage = {
  image: string       // data:image/png;base64,...
  filename: string
  revisedPrompt: string | null
  usage: Record<string, unknown> | null
}

export type GenerateResponse = {
  images: GeneratedImage[]
  count: number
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
 * Call the image generation API.
 * Handles network failures and non-JSON error responses gracefully.
 */
export async function apiGenerate(req: GenerateRequest): Promise<GenerateResponse> {
  let res: Response

  try {
    res = await fetch('/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
    })
  } catch {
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
    throw new ApiError(
      res.status === 502 || res.status === 504
        ? 'Backend server is not running. Start it with: npm run dev'
        : `Server error (${res.status}). Check the server console.`,
      false,
    )
  }

  return res.json()
}

export type HistoryEntry = {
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
 * Get the URL for a history image.
 */
export function getHistoryImageUrl(workspaceId: string | null, filename: string): string {
  const params = new URLSearchParams({ filename })
  if (workspaceId) params.set('workspaceId', workspaceId)
  return `/api/history/image?${params.toString()}`
}

/**
 * Shutdown the backend server and clean up port-bound processes.
 */
export async function apiShutdownServer(): Promise<{ ok: boolean; results: string[] }> {
  try {
    const res = await fetch('/api/server/shutdown', { method: 'POST' })
    if (!res.ok) throw new Error(`Shutdown failed (${res.status})`)
    return await res.json()
  } catch {
    // Server may have already exited before we got the response
    return { ok: true, results: ['Server stopped (connection closed)'] }
  }
}

/**
 * Check if the backend server is running.
 */
export async function apiHealthCheck(): Promise<boolean> {
  try {
    const res = await fetch('/api/server/health', { signal: AbortSignal.timeout(2000) })
    return res.ok
  } catch {
    return false
  }
}
