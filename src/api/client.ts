import type {
  BatchGenerateRequest,
  CapabilitiesResponse,
  CreateLibraryCollection,
  CreateLibraryTag,
  CreatePromptRecipe,
  DeleteStoredImageResponse,
  ErrorResponse,
  GenerateRequest,
  GeneratedImage,
  GenerationJob,
  HealthResponse,
  ImageFavorite,
  ImageOrganizationUpdate,
  ImageFormat,
  JobsResponse,
  LibraryImagesResponse,
  LibraryImageOrganization,
  LibraryOrganizationCatalog,
  LibrarySort,
  PromptRecipe,
  PromptMode,
  RequestGroupPageResponse,
  RequestGroupsResponse,
  ServerSettings,
} from '../shared/contracts.ts'

export type {
  BatchDispatchPolicy,
  BatchGenerateRequest,
  CapabilitiesResponse,
  CreateLibraryCollection,
  CreateLibraryTag,
  CreatePromptRecipe,
  DeleteStoredImageResponse,
  GenerateRequest,
  GeneratedImage,
  GenerationJob,
  HealthResponse,
  ImageFavorite,
  ImageOrganizationUpdate,
  JobsResponse,
  LibraryImageSummary,
  LibraryImagesResponse,
  LibraryImageOrganization,
  LibraryOrganizationCatalog,
  LibraryCollection,
  LibraryTag,
  LibrarySort,
  PromptRecipe,
  RequestGroupPageResponse,
  RequestGroupsResponse,
  ServerSettings,
} from '../shared/contracts.ts'

export type SubmitResponse = {
  jobId: string
}

export type BatchSubmitResponse = {
  batchId: string
  jobIds: string[]
}

export type LegacyJobPayload = {
  id: string
  request: GenerateRequest
  status: 'completed' | 'failed' | 'interrupted'
  images: GeneratedImage[]
  requestedCount: number
  error: string | null
  createdAt: number
}

/** API failure with typed server context suitable for actionable UI feedback. */
export class ApiError extends Error {
  readonly status: number
  readonly code: string | null
  readonly retryable: boolean
  readonly details: ErrorResponse['details']
  readonly restore: ErrorResponse['restore']

  constructor(
    message: string,
    options: {
      status?: number
      code?: string | null
      retryable?: boolean
      details?: ErrorResponse['details']
      restore?: ErrorResponse['restore']
    } = {},
  ) {
    super(message)
    this.name = 'ApiError'
    this.status = options.status ?? 0
    this.code = options.code ?? null
    this.retryable = options.retryable ?? false
    this.details = options.details
    this.restore = options.restore
  }
}

async function readError(response: Response): Promise<ApiError> {
  const contentType = response.headers.get('content-type') ?? ''
  if (contentType.includes('application/json')) {
    const error = await response.json().catch(() => null) as ErrorResponse | null
    const message = error?.error || `Request failed (${response.status})`
    const firstDetail = error?.details?.[0]
    const detail = firstDetail
      ? `${firstDetail.path ? `${firstDetail.path}: ` : ''}${firstDetail.message}`
      : null
    return new ApiError(detail ? `${message}: ${detail}` : message, {
      status: response.status,
      code: error?.code,
      retryable: error?.retryable,
      details: error?.details,
      restore: error?.restore,
    })
  }
  return new ApiError(`Server error (${response.status}). Check the server console.`, {
    status: response.status,
  })
}

async function requestJson<T>(input: RequestInfo | URL, init?: RequestInit): Promise<T> {
  let response: Response
  try {
    response = await fetch(input, init)
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error
    throw new ApiError('Cannot connect to the SupporDuck server.')
  }
  if (!response.ok) throw await readError(response)
  return response.json() as Promise<T>
}

/** Submit a durable generation job and return its server-assigned ID. */
export function apiSubmitGenerate(
  request: GenerateRequest,
  signal?: AbortSignal,
): Promise<SubmitResponse> {
  return requestJson('/api/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
    signal,
  })
}

/** Atomically submit repeated runs while the server controls dispatch. */
export function apiSubmitBatch(
  request: BatchGenerateRequest,
  signal?: AbortSignal,
): Promise<BatchSubmitResponse> {
  return requestJson('/api/generate-batch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
    signal,
  })
}

/** Load all jobs for one workspace, including active jobs after a reload. */
export function apiLoadJobs(workspaceId: string | null): Promise<JobsResponse> {
  const query = workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : ''
  return requestJson(`/api/jobs${query}`)
}

/** Compatibility polling endpoint for callers that already hold job IDs. */
export function apiPollJobs(ids: string[]): Promise<JobsResponse> {
  const query = encodeURIComponent(ids.join(','))
  return requestJson(`/api/jobs?ids=${query}`)
}

export function apiLoadRequestGroups(workspaceId: string | null): Promise<RequestGroupsResponse> {
  const query = workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : ''
  return requestJson(`/api/request-groups${query}`)
}

export function apiLoadRequestGroupPage(
  workspaceId: string | null,
  filter: 'completed' | 'failed',
  before: number,
): Promise<RequestGroupPageResponse> {
  const query = new URLSearchParams({ filter, before: String(before) })
  if (workspaceId) query.set('workspaceId', workspaceId)
  return requestJson(`/api/request-groups/page?${query.toString()}`)
}

export function apiLoadJob(id: string): Promise<{ job: GenerationJob }> {
  return requestJson(`/api/jobs/${encodeURIComponent(id)}`)
}

export function apiLoadBatch(id: string): Promise<{ jobs: GenerationJob[] }> {
  return requestJson(`/api/batches/${encodeURIComponent(id)}`)
}

export function apiCancelJob(id: string): Promise<{ job: GenerationJob }> {
  return requestJson(`/api/jobs/${encodeURIComponent(id)}/cancel`, { method: 'POST' })
}

export function apiCancelBatch(id: string): Promise<{ jobs: GenerationJob[] }> {
  return requestJson(`/api/batches/${encodeURIComponent(id)}/cancel`, { method: 'POST' })
}

export function apiRetryJob(
  id: string,
  scope: 'failed' | 'all',
): Promise<{ jobId: string; job: GenerationJob }> {
  return requestJson(`/api/jobs/${encodeURIComponent(id)}/retry`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ scope }),
  })
}

export function apiDeleteJob(id: string): Promise<{ ok: true }> {
  return requestJson(`/api/jobs/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export function apiDeleteBatch(id: string): Promise<{ ok: true }> {
  return requestJson(`/api/batches/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export function apiLoadCapabilities(): Promise<CapabilitiesResponse> {
  return requestJson('/api/capabilities')
}

export function apiLoadSettings(): Promise<ServerSettings> {
  return requestJson('/api/settings')
}

export function apiUpdateSettings(settings: ServerSettings): Promise<ServerSettings> {
  return requestJson('/api/settings', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(settings),
  })
}

export async function apiLoadHealth(): Promise<HealthResponse> {
  const response = await fetch('/api/health')
  const data = await response.json().catch(() => null) as HealthResponse | null
  if (!data) throw await readError(response)
  return data
}

export function apiImportLegacyJobs(jobs: LegacyJobPayload[]): Promise<{ imported: number }> {
  return requestJson('/api/jobs/import-legacy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jobs }),
  })
}

export type HistoryEntry = {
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
  workspaceId: string | null
  createdAt: number
  requested?: {
    size: string
    format: ImageFormat
    model: string
    imageModel?: string | null
    orchestratorModel?: string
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
    mode: PromptMode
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
    webSearchSources?: Array<{
      url: string
      title: string | null
    }>
  }
  storedOutput?: {
    filename: string
    width: number | null
    height: number | null
    format: ImageFormat
    encodingQuality: number | null
  }
}

export type FavoriteImage = ImageFavorite & {
  entry: HistoryEntry
}

/** Load valid favorited images across every workspace. */
export async function apiLoadFavorites(): Promise<FavoriteImage[]> {
  const data = await requestJson<{ favorites: FavoriteImage[] }>('/api/favorites')
  return data.favorites
}

/** Set the mutable favorite state for one stored image. */
export function apiSetImageFavorite(
  workspaceId: string | null,
  filename: string,
  favorite: boolean,
): Promise<{ favorite: ImageFavorite | null }> {
  return requestJson('/api/favorites', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ workspaceId, filename, favorite }),
  })
}

export async function apiLoadPromptRecipes(): Promise<PromptRecipe[]> {
  const data = await requestJson<{ recipes: PromptRecipe[] }>('/api/recipes')
  return data.recipes
}

export function apiCreatePromptRecipe(
  recipe: CreatePromptRecipe,
): Promise<{ recipe: PromptRecipe }> {
  return requestJson('/api/recipes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(recipe),
  })
}

export function apiDeletePromptRecipe(id: string): Promise<{ ok: true }> {
  return requestJson(`/api/recipes/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export function apiLoadLibraryOrganization(): Promise<LibraryOrganizationCatalog> {
  return requestJson('/api/library/organization')
}

export function apiLoadImageOrganization(
  workspaceId: string | null,
  filename: string,
): Promise<LibraryImageOrganization> {
  const query = new URLSearchParams({ filename })
  if (workspaceId) query.set('workspaceId', workspaceId)
  return requestJson(`/api/library/organization/image?${query.toString()}`)
}

export function apiCreateLibraryTag(
  input: CreateLibraryTag,
): Promise<{ tag: LibraryOrganizationCatalog['tags'][number] }> {
  return requestJson('/api/library/tags', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
}

export function apiCreateLibraryCollection(
  input: CreateLibraryCollection,
): Promise<{ collection: LibraryOrganizationCatalog['collections'][number] }> {
  return requestJson('/api/library/collections', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
}

export function apiUpdateImageOrganization(
  update: ImageOrganizationUpdate,
): Promise<{ ok: true }> {
  return requestJson('/api/library/organization', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(update),
  })
}

/** Open the generated image in the OS file manager. */
export async function apiOpenImageFolder(
  workspaceId: string | null,
  filename: string,
): Promise<void> {
  await requestJson('/api/open-folder', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ workspaceId, filename }),
  })
}

/** Load generation history for a workspace. */
export async function apiLoadHistory(workspaceId: string | null): Promise<HistoryEntry[]> {
  const query = workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : ''
  const data = await requestJson<{ entries: HistoryEntry[] }>(`/api/history${query}`)
  return data.entries
}

/** Load a compact, cursor-based Library page without reading every sidecar. */
export function apiLoadLibraryImages(options: {
  workspaceId: string | null
  allWorkspaces?: boolean
  cursor?: string | null
  limit?: number
  sort?: LibrarySort
  query?: string
  tagIds?: string[]
  collectionIds?: string[]
  untagged?: boolean
}): Promise<LibraryImagesResponse> {
  const query = new URLSearchParams()
  if (options.workspaceId) query.set('workspaceId', options.workspaceId)
  if (options.allWorkspaces) query.set('scope', 'all')
  if (options.cursor) query.set('cursor', options.cursor)
  if (options.limit) query.set('limit', String(options.limit))
  if (options.sort) query.set('sort', options.sort)
  if (options.query) query.set('query', options.query)
  for (const tagId of options.tagIds ?? []) query.append('tagId', tagId)
  for (const collectionId of options.collectionIds ?? []) query.append('collectionId', collectionId)
  if (options.untagged) query.set('untagged', 'true')
  return requestJson(`/api/library/images?${query.toString()}`)
}

/** Permanently delete one stored image and its local companion files. */
export function apiDeleteStoredImage(
  workspaceId: string | null,
  filename: string,
): Promise<DeleteStoredImageResponse> {
  return requestJson('/api/library/images', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ workspaceId, filename }),
  })
}

/** Get the URL for a generated image served from local storage. */
export function getImageUrl(workspaceId: string | null, filename: string): string {
  const wsPath = workspaceId ? encodeURIComponent(workspaceId) : '_scratchpad'
  return `/images/${wsPath}/${encodeURIComponent(filename)}`
}

/** Get the thumbnail URL for a generated image. */
export function getThumbUrl(workspaceId: string | null, filename: string): string {
  return `${getImageUrl(workspaceId, filename)}?thumb`
}

/** Fetch the JSON sidecar metadata for a generated image. */
export function apiLoadImageMeta(
  workspaceId: string | null,
  filename: string,
): Promise<Record<string, unknown>> {
  return requestJson(`${getImageUrl(workspaceId, filename)}?meta`)
}

/** @deprecated Use getImageUrl instead. */
export const getHistoryImageUrl = getImageUrl
