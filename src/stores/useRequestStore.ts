import { create } from 'zustand'
import {
  ApiError,
  apiCancelBatch,
  apiCancelJob,
  apiDeleteBatch,
  apiDeleteJob,
  apiImportLegacyJobs,
  apiLoadBatch,
  apiLoadJob,
  apiLoadRequestGroupPage,
  apiLoadRequestGroups,
  apiRetryJob,
  apiSubmitBatch,
  apiSubmitGenerate,
  type BatchDispatchPolicy,
  type GenerateRequest,
  type GeneratedImage,
  type GenerationJob,
  type LegacyJobPayload,
} from '../api/client.ts'
import {
  validateImageSize,
  type ErrorResponse,
  type JobProgress,
  type RequestGroupCounts,
  type RequestGroupSummary,
} from '../shared/contracts.ts'

const ACTIVE_POLL_MS = 1_000
const IDLE_POLL_MS = 5_000
const LEGACY_STORAGE_KEY = 'supporduck-requests'
const LEGACY_MIGRATION_MARKER = 'supporduck-jobs-migrated-v1'
export const COMPOSER_RESTORE_EVENT = 'supporduck:restore-composer'

export type ComposerRestore = NonNullable<ErrorResponse['restore']>
export type ComposerRestoreEventDetail = {
  workspaceId: string | null
  restore: ComposerRestore
  referenceCount?: number
}

/** Restore a saved request into the current workspace composer without generating it. */
export function restoreComposer(
  workspaceId: string | null,
  restore: ComposerRestore,
  referenceCount = 0,
): void {
  window.localStorage.setItem(
    `supporduck-draft:${workspaceId ?? '_scratchpad'}`,
    restore.prompt,
  )
  window.dispatchEvent(new CustomEvent<ComposerRestoreEventDetail>(COMPOSER_RESTORE_EVENT, {
    detail: { workspaceId, restore, referenceCount },
  }))
}

export type RequestItem = GenerationJob
export type GenerateParams = Omit<GenerateRequest, 'prompt' | 'workspaceId' | 'requestId'>
export type QueueSourceView = 'job' | 'batch-overview' | 'batch-run'
export type GalleryNavigationSource = 'sidebar-library' | 'library-popup' | 'queue'

export type QueueViewRestore = {
  sourceView: QueueSourceView
  sourceJobId: string
  sourceBatchId: string | null
  scrollTop: number
}

/** Gallery view displays stored images without changing request ownership. */
export type GalleryView = {
  filename: string
  workspaceId: string | null
  prompt: string
  revisedPrompt: string | null
  createdAt: number
  params: GenerateParams
  requestedSize: string
  actualWidth: number | null
  actualHeight: number | null
  actualFormat: string | null
  warningCodes: string[]
  referenceCount: number
  sourceJobId?: string
  sourceBatchId?: string
  sourceView?: QueueSourceView
  sourceScrollTop?: number
}

export type UiNotice = {
  id: number
  message: string
  kind: 'success' | 'error' | 'info'
}

type RequestState = {
  requests: RequestItem[]
  requestGroups: RequestGroupSummary[]
  requestCounts: RequestGroupCounts
  requestProgress: JobProgress
  requestNextCursor: Record<'completed' | 'failed', number | null>
  requestLoadedMore: Record<'completed' | 'failed', boolean>
  loadingMore: 'completed' | 'failed' | null
  selectionLoading: boolean
  workspaceId: string | null
  selectedId: string | null
  selectedBatchId: string | null
  galleryView: GalleryView | null
  galleryEntries: GalleryView[]
  galleryNavigationSource: GalleryNavigationSource | null
  queueViewRestore: QueueViewRestore | null
  syncing: boolean
  syncError: string | null
  notice: UiNotice | null
  initializeWorkspace: (workspaceId: string | null) => void
  refreshJobs: () => Promise<void>
  loadMoreRequests: (filter: 'completed' | 'failed') => Promise<void>
  addRequest: (
    prompt: string,
    workspaceId: string | null,
    params: GenerateParams,
  ) => Promise<string | null>
  addBatchRequest: (
    prompt: string,
    workspaceId: string | null,
    params: GenerateParams,
    runs: number,
    dispatchPolicy: BatchDispatchPolicy,
  ) => Promise<string | null>
  cancelRequest: (id: string) => Promise<void>
  cancelBatch: (id: string) => Promise<void>
  retryRequest: (id: string, scope?: 'failed' | 'all') => Promise<void>
  selectRequest: (id: string | null) => void
  selectBatch: (id: string | null) => void
  dismissRequest: (id: string) => Promise<void>
  dismissBatch: (id: string) => Promise<void>
  setGalleryView: (view: GalleryView | null) => void
  setGalleryEntries: (entries: GalleryView[], source: GalleryNavigationSource) => void
  navigateGallery: (delta: number) => void
  returnFromGallery: () => void
  clearQueueViewRestore: () => void
  applyImageDeletion: (
    workspaceId: string | null,
    filename: string,
    deletedAt: number,
  ) => void
  showNotice: (message: string, kind?: UiNotice['kind']) => void
  clearNotice: () => void
}

type LegacyRequest = {
  id?: unknown
  prompt?: unknown
  status?: unknown
  images?: unknown
  requestedCount?: unknown
  error?: unknown
  createdAt?: unknown
  workspaceId?: unknown
  params?: unknown
}

let pollTimer: ReturnType<typeof setTimeout> | null = null
let pollEpoch = 0
let legacyMigration: Promise<void> | null = null
let noticeId = 0
const DETAIL_CACHE_LIMIT = 4
const detailCache = new Map<string, RequestItem[]>()

function cacheRequestDetails(key: string, jobs: RequestItem[]): void {
  detailCache.delete(key)
  detailCache.set(key, jobs)
  while (detailCache.size > DETAIL_CACHE_LIMIT) {
    const oldest = detailCache.keys().next().value as string | undefined
    if (!oldest) break
    detailCache.delete(oldest)
  }
}

function applyDeletionToJob(
  job: RequestItem,
  workspaceId: string | null,
  filename: string,
  deletedAt: number,
): RequestItem {
  if (job.workspaceId !== workspaceId) return job
  let changed = false
  const items = job.items.map((item) => {
    if (item.image?.filename !== filename || item.imageDeletedAt === deletedAt) return item
    changed = true
    return { ...item, imageDeletedAt: deletedAt }
  })
  if (!changed) return job
  return {
    ...job,
    items,
    images: job.images.filter((image) => image.filename !== filename),
  }
}

function applyDeletionToDetailCache(
  workspaceId: string | null,
  filename: string,
  deletedAt: number,
): void {
  for (const [key, jobs] of detailCache) {
    detailCache.set(key, jobs.map((job) => (
      applyDeletionToJob(job, workspaceId, filename, deletedAt)
    )))
  }
}

function queueRestoreForGallery(view: GalleryView | null): QueueViewRestore | null {
  if (!view?.sourceView || !view.sourceJobId) return null
  return {
    sourceView: view.sourceView,
    sourceJobId: view.sourceJobId,
    sourceBatchId: view.sourceBatchId ?? null,
    scrollTop: Math.max(0, view.sourceScrollTop ?? 0),
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringValue(value: unknown, fallback: string): string {
  return typeof value === 'string' && value ? value : fallback
}

function numberValue(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function enumValue<T extends string>(value: unknown, choices: readonly T[], fallback: T): T {
  return typeof value === 'string' && choices.includes(value as T) ? value as T : fallback
}

function imageFormatFromFilename(filename: string): 'png' | 'jpeg' | 'webp' | null {
  const extension = filename.split('.').pop()?.toLowerCase()
  if (extension === 'jpg' || extension === 'jpeg') return 'jpeg'
  if (extension === 'png' || extension === 'webp') return extension
  return null
}

function toLegacyImage(
  value: unknown,
  requestedSize: string,
): GeneratedImage | null {
  if (!isRecord(value) || typeof value.filename !== 'string' || !value.filename) return null
  return {
    image: '',
    filename: value.filename,
    revisedPrompt: typeof value.revisedPrompt === 'string' ? value.revisedPrompt : null,
    usage: isRecord(value.usage) ? value.usage : null,
    width: null,
    height: null,
    format: imageFormatFromFilename(value.filename),
    requestedSize,
    warningCodes: [],
  }
}

function toLegacyPayload(value: unknown): LegacyJobPayload | null {
  if (!isRecord(value)) return null
  const legacy = value as LegacyRequest
  if (typeof legacy.id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(legacy.id)) return null
  if (typeof legacy.prompt !== 'string' || !legacy.prompt.trim()) return null

  const params = isRecord(legacy.params) ? legacy.params : {}
  const rawSize = stringValue(params.size, 'auto')
  const size = validateImageSize(rawSize).error === null ? rawSize : 'auto'
  const format = enumValue(params.format, ['png', 'jpeg', 'webp'] as const, 'png')
  const rawBackground = enumValue(params.background, ['auto', 'opaque', 'transparent'] as const, 'auto')
  const background = rawBackground === 'transparent' ? 'auto' : rawBackground
  const requestedCount = Math.min(8, Math.max(1, Math.trunc(numberValue(legacy.requestedCount, numberValue(params.n, 1)))))
  const images = Array.isArray(legacy.images)
    ? legacy.images.flatMap((image) => {
        const parsed = toLegacyImage(image, size)
        return parsed ? [parsed] : []
      }).slice(0, requestedCount)
    : []
  const terminalStatus = legacy.status === 'completed'
    ? 'completed'
    : legacy.status === 'failed' ? 'failed' : 'interrupted'

  return {
    id: legacy.id,
    request: {
      prompt: legacy.prompt,
      approvedPrompt: legacy.prompt,
      enhancedPrompt: null,
      promptMode: params.mode === 'direct' ? 'preserve' : 'adaptive',
      quality: enumValue(params.quality, ['auto', 'low', 'medium', 'high'] as const, 'auto'),
      size,
      format,
      moderation: enumValue(params.moderation, ['low', 'auto'] as const, 'low'),
      orchestratorModel: stringValue(params.model, 'gpt-5.6-terra'),
      references: [],
      background,
      ...(format !== 'png' && typeof params.outputCompression === 'number'
        ? { encodingQuality: params.outputCompression }
        : {}),
      n: requestedCount,
      workspaceId: typeof legacy.workspaceId === 'string' ? legacy.workspaceId : null,
      requestId: legacy.id,
      useQualityGuide: params.mode !== 'direct' && params.useQualityGuide === true,
      useStyleGuide: params.mode !== 'direct' && params.useStyleGuide === true,
      useWebSearch: false,
    },
    status: terminalStatus,
    images,
    requestedCount,
    error: typeof legacy.error === 'string' ? legacy.error : null,
    createdAt: Math.max(1, Math.trunc(numberValue(legacy.createdAt, Date.now()))),
  }
}

async function migrateLegacyRequests(): Promise<void> {
  if (typeof window === 'undefined') return
  if (window.localStorage.getItem(LEGACY_MIGRATION_MARKER) === 'done') return
  const raw = window.localStorage.getItem(LEGACY_STORAGE_KEY)
  if (!raw) {
    window.localStorage.setItem(LEGACY_MIGRATION_MARKER, 'done')
    return
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw) as unknown
  } catch {
    window.localStorage.setItem(LEGACY_MIGRATION_MARKER, 'done')
    return
  }
  const state = isRecord(parsed) && isRecord(parsed.state) ? parsed.state : null
  const requests = state && Array.isArray(state.requests) ? state.requests : []
  const jobs = requests.flatMap((request) => {
    const job = toLegacyPayload(request)
    return job ? [job] : []
  })
  if (jobs.length > 0) await apiImportLegacyJobs(jobs)
  window.localStorage.removeItem(LEGACY_STORAGE_KEY)
  window.localStorage.setItem(LEGACY_MIGRATION_MARKER, 'done')
}

function setNotice(message: string, kind: UiNotice['kind']): UiNotice {
  noticeId += 1
  return { id: noticeId, message, kind }
}

function schedulePoll(workspaceId: string | null, epoch: number, delay: number): void {
  if (pollTimer) clearTimeout(pollTimer)
  pollTimer = setTimeout(() => { void pollJobs(workspaceId, epoch) }, delay)
}

function sortRequestGroups(groups: RequestGroupSummary[]): RequestGroupSummary[] {
  return [...groups].sort((left, right) => {
    if (right.createdAt !== left.createdAt) return right.createdAt - left.createdAt
    return right.seq - left.seq
  })
}

function mergeRequestOverview(
  current: RequestGroupSummary[],
  incoming: RequestGroupSummary[],
): RequestGroupSummary[] {
  const next = new Map<string, RequestGroupSummary>()
  for (const group of incoming) next.set(group.key, group)
  for (const group of current) {
    if (group.filter !== 'active' && !next.has(group.key)) next.set(group.key, group)
  }
  return sortRequestGroups([...next.values()])
}

async function loadSelectedJobs(
  selectedId: string | null,
  selectedBatchId: string | null,
): Promise<RequestItem[]> {
  if (selectedBatchId) {
    const jobs = (await apiLoadBatch(selectedBatchId)).jobs
    cacheRequestDetails(`batch:${selectedBatchId}`, jobs)
    return jobs
  }
  if (selectedId) {
    const jobs = [(await apiLoadJob(selectedId)).job]
    cacheRequestDetails(`job:${selectedId}`, jobs)
    return jobs
  }
  return []
}

function selectionNeedsRefresh(state: Pick<
  RequestState,
  'selectedId' | 'selectedBatchId' | 'selectionLoading' | 'requests'
>): boolean {
  if (!state.selectedId && !state.selectedBatchId) return false
  return state.selectionLoading || state.requests.length === 0 || state.requests.some((job) => (
    job.status === 'queued' || job.status === 'running' || job.status === 'retry_wait'
  ))
}

async function pollJobs(workspaceId: string | null, epoch: number): Promise<void> {
  if (epoch !== pollEpoch) return
  try {
    const selection = useRequestStore.getState()
    const [response, selectedJobs] = await Promise.all([
      apiLoadRequestGroups(workspaceId),
      selectionNeedsRefresh(selection)
        ? loadSelectedJobs(selection.selectedId, selection.selectedBatchId).catch(() => null)
        : Promise.resolve(null),
    ])
    if (epoch !== pollEpoch) return
    useRequestStore.setState((state) => ({
      requests: state.selectedId === selection.selectedId &&
        state.selectedBatchId === selection.selectedBatchId && selectedJobs !== null
        ? selectedJobs
        : state.requests,
      requestGroups: mergeRequestOverview(state.requestGroups, response.groups),
      requestCounts: response.counts,
      requestProgress: response.progress,
      requestNextCursor: {
        completed: state.requestLoadedMore.completed
          ? state.requestNextCursor.completed
          : response.nextCursor.completed,
        failed: state.requestLoadedMore.failed
          ? state.requestNextCursor.failed
          : response.nextCursor.failed,
      },
      selectionLoading: state.selectedId === selection.selectedId &&
        state.selectedBatchId === selection.selectedBatchId
        ? false
        : state.selectionLoading,
      syncing: false,
      syncError: null,
    }))
    schedulePoll(
      workspaceId,
      epoch,
      response.counts.active > 0 ? ACTIVE_POLL_MS : IDLE_POLL_MS,
    )
  } catch (error) {
    if (epoch !== pollEpoch) return
    const message = error instanceof Error ? error.message : 'Failed to synchronize jobs'
    useRequestStore.setState({ syncing: false, syncError: message })
    schedulePoll(workspaceId, epoch, ACTIVE_POLL_MS * 2)
  }
}

function beginPolling(workspaceId: string | null): void {
  pollEpoch += 1
  const epoch = pollEpoch
  if (pollTimer) clearTimeout(pollTimer)
  pollTimer = null
  legacyMigration ??= migrateLegacyRequests().catch((error: unknown) => {
    console.warn('[migration] Failed to import legacy requests:', error)
  })
  void legacyMigration.finally(() => schedulePoll(workspaceId, epoch, 0))
}

function emptyRequestCounts(): RequestGroupCounts {
  return { active: 0, completed: 0, failed: 0 }
}

function emptyRequestProgress(): JobProgress {
  return {
    total: 0,
    succeeded: 0,
    failed: 0,
    running: 0,
    queued: 0,
    retryWaiting: 0,
    cancelled: 0,
    interrupted: 0,
  }
}

export const useRequestStore = create<RequestState>((set, get) => ({
  requests: [],
  requestGroups: [],
  requestCounts: emptyRequestCounts(),
  requestProgress: emptyRequestProgress(),
  requestNextCursor: { completed: null, failed: null },
  requestLoadedMore: { completed: false, failed: false },
  loadingMore: null,
  selectionLoading: false,
  workspaceId: null,
  selectedId: null,
  selectedBatchId: null,
  galleryView: null,
  galleryEntries: [],
  galleryNavigationSource: null,
  queueViewRestore: null,
  syncing: true,
  syncError: null,
  notice: null,

  initializeWorkspace: (workspaceId) => {
    detailCache.clear()
    set({
      workspaceId,
      requests: [],
      requestGroups: [],
      requestCounts: emptyRequestCounts(),
      requestProgress: emptyRequestProgress(),
      requestNextCursor: { completed: null, failed: null },
      requestLoadedMore: { completed: false, failed: false },
      loadingMore: null,
      selectionLoading: false,
      selectedId: null,
      selectedBatchId: null,
      galleryView: null,
      galleryEntries: [],
      galleryNavigationSource: null,
      queueViewRestore: null,
      syncing: true,
      syncError: null,
    })
    beginPolling(workspaceId)
  },

  refreshJobs: async () => {
    const snapshot = get()
    const workspaceId = snapshot.workspaceId
    const [response, selectedJobs] = await Promise.all([
      apiLoadRequestGroups(workspaceId),
      selectionNeedsRefresh(snapshot)
        ? loadSelectedJobs(snapshot.selectedId, snapshot.selectedBatchId).catch(() => null)
        : Promise.resolve(null),
    ])
    if (get().workspaceId !== workspaceId) return
    set((state) => ({
      requests: selectedJobs ?? state.requests,
      requestGroups: mergeRequestOverview(state.requestGroups, response.groups),
      requestCounts: response.counts,
      requestProgress: response.progress,
      requestNextCursor: {
        completed: state.requestLoadedMore.completed
          ? state.requestNextCursor.completed
          : response.nextCursor.completed,
        failed: state.requestLoadedMore.failed
          ? state.requestNextCursor.failed
          : response.nextCursor.failed,
      },
      selectionLoading: false,
      syncing: false,
      syncError: null,
    }))
  },

  loadMoreRequests: async (filter) => {
    const state = get()
    const cursor = state.requestNextCursor[filter]
    if (cursor === null || state.loadingMore !== null) return
    const workspaceId = state.workspaceId
    set({ loadingMore: filter })
    try {
      const response = await apiLoadRequestGroupPage(workspaceId, filter, cursor)
      if (get().workspaceId !== workspaceId) return
      set((current) => {
        const groups = new Map(current.requestGroups.map((group) => [group.key, group]))
        for (const group of response.groups) groups.set(group.key, group)
        return {
          requestGroups: sortRequestGroups([...groups.values()]),
          requestNextCursor: { ...current.requestNextCursor, [filter]: response.nextCursor },
          requestLoadedMore: { ...current.requestLoadedMore, [filter]: true },
          loadingMore: null,
        }
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to load older requests'
      set({ loadingMore: null, notice: setNotice(message, 'error') })
    }
  },

  addRequest: async (prompt, workspaceId, params) => {
    try {
      const result = await apiSubmitGenerate({ prompt, workspaceId, ...params })
      if (get().workspaceId === workspaceId) {
        set({
          requests: [],
          selectedId: result.jobId,
          selectedBatchId: null,
          selectionLoading: true,
          galleryView: null,
          queueViewRestore: null,
          notice: setNotice('Request added to the server queue', 'success'),
        })
        schedulePoll(workspaceId, pollEpoch, 0)
      }
      return result.jobId
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to submit request'
      set({ notice: setNotice(message, 'error') })
      return null
    }
  },

  addBatchRequest: async (prompt, workspaceId, params, runs, dispatchPolicy) => {
    try {
      const result = await apiSubmitBatch({
        request: { prompt, workspaceId, ...params },
        runs,
        dispatchPolicy,
      })
      if (get().workspaceId === workspaceId) {
        set({
          requests: [],
          selectedId: null,
          selectedBatchId: result.batchId,
          selectionLoading: true,
          galleryView: null,
          queueViewRestore: null,
          notice: setNotice(`${runs} runs added to the server queue`, 'success'),
        })
        schedulePoll(workspaceId, pollEpoch, 0)
      }
      return result.batchId
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to submit batch'
      set({ notice: setNotice(message, 'error') })
      return null
    }
  },

  cancelRequest: async (id) => {
    try {
      const response = await apiCancelJob(id)
      set((state) => ({
        requests: state.requests.map((job) => job.id === id ? response.job : job),
        notice: setNotice('Cancellation requested', 'info'),
      }))
      schedulePoll(get().workspaceId, pollEpoch, 0)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to cancel request'
      set({ notice: setNotice(message, 'error') })
    }
  },

  cancelBatch: async (id) => {
    try {
      const response = await apiCancelBatch(id)
      const replacements = new Map(response.jobs.map((job) => [job.id, job]))
      set((state) => ({
        requests: state.requests.map((job) => replacements.get(job.id) ?? job),
        notice: setNotice('Batch cancellation requested', 'info'),
      }))
      schedulePoll(get().workspaceId, pollEpoch, 0)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to cancel batch'
      set({ notice: setNotice(message, 'error') })
    }
  },

  retryRequest: async (id, scope = 'failed') => {
    try {
      const response = await apiRetryJob(id, scope)
      set({
        requests: [],
        selectedId: response.jobId,
        selectedBatchId: null,
        selectionLoading: true,
        galleryView: null,
        queueViewRestore: null,
        notice: setNotice(scope === 'failed' ? 'Failed images queued again' : 'Full request queued again', 'success'),
      })
      schedulePoll(get().workspaceId, pollEpoch, 0)
    } catch (error) {
      if (error instanceof ApiError && error.code === 'PROMPT_REVIEW_REQUIRED' && error.restore) {
        const workspaceId = get().workspaceId
        restoreComposer(workspaceId, error.restore)
        set({ notice: setNotice('Legacy request restored to the composer', 'info') })
        return
      }
      const message = error instanceof Error ? error.message : 'Failed to retry request'
      set({ notice: setNotice(message, 'error') })
    }
  },

  selectRequest: (id) => {
    const current = get()
    if (id && current.selectedId === id && (
      current.selectionLoading || current.requests.some((job) => job.id === id)
    )) return
    const cached = id ? detailCache.get(`job:${id}`) ?? [] : []
    set({
      requests: cached,
      selectedId: id,
      selectedBatchId: null,
      selectionLoading: id !== null && cached.length === 0,
      galleryView: null,
      queueViewRestore: null,
    })
    if (!id) return
    void apiLoadJob(id).then(({ job }) => {
      cacheRequestDetails(`job:${id}`, [job])
      if (get().selectedId === id) set({ requests: [job], selectionLoading: false })
    }).catch((error: unknown) => {
      if (get().selectedId !== id) return
      const message = error instanceof Error ? error.message : 'Failed to load request details'
      set({ selectionLoading: false, notice: setNotice(message, 'error') })
    })
  },

  selectBatch: (id) => {
    const current = get()
    if (id && current.selectedBatchId === id && (
      current.selectionLoading || current.requests.some((job) => job.batch?.id === id)
    )) return
    const cached = id ? detailCache.get(`batch:${id}`) ?? [] : []
    set({
      requests: cached,
      selectedId: null,
      selectedBatchId: id,
      selectionLoading: id !== null && cached.length === 0,
      galleryView: null,
      queueViewRestore: null,
    })
    if (!id) return
    void apiLoadBatch(id).then(({ jobs }) => {
      cacheRequestDetails(`batch:${id}`, jobs)
      if (get().selectedBatchId === id) set({ requests: jobs, selectionLoading: false })
    }).catch((error: unknown) => {
      if (get().selectedBatchId !== id) return
      const message = error instanceof Error ? error.message : 'Failed to load batch details'
      set({ selectionLoading: false, notice: setNotice(message, 'error') })
    })
  },

  dismissRequest: async (id) => {
    try {
      await apiDeleteJob(id)
      detailCache.delete(`job:${id}`)
      set((state) => ({
        requests: state.requests.filter((job) => job.id !== id),
        requestGroups: state.requestGroups.filter((group) => group.key !== `job:${id}`),
        selectedId: state.selectedId === id ? null : state.selectedId,
      }))
      schedulePoll(get().workspaceId, pollEpoch, 0)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to remove request'
      set({ notice: setNotice(message, 'error') })
    }
  },

  dismissBatch: async (id) => {
    try {
      await apiDeleteBatch(id)
      detailCache.delete(`batch:${id}`)
      set((state) => ({
        requests: state.requests.filter((job) => job.batch?.id !== id),
        requestGroups: state.requestGroups.filter((group) => group.key !== `batch:${id}`),
        selectedBatchId: state.selectedBatchId === id ? null : state.selectedBatchId,
      }))
      schedulePoll(get().workspaceId, pollEpoch, 0)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to remove batch'
      set({ notice: setNotice(message, 'error') })
    }
  },

  setGalleryView: (view) => set({
    galleryView: view,
    selectedId: null,
    selectedBatchId: null,
    selectionLoading: false,
    queueViewRestore: null,
  }),
  setGalleryEntries: (entries, source) => set({
    galleryEntries: entries,
    galleryNavigationSource: source,
  }),

  navigateGallery: (delta) => {
    const { galleryView, galleryEntries } = get()
    if (!galleryView || galleryEntries.length === 0) return
    const index = galleryEntries.findIndex((entry) => (
      entry.filename === galleryView.filename && entry.workspaceId === galleryView.workspaceId
    ))
    if (index === -1) return
    const nextIndex = Math.max(0, Math.min(galleryEntries.length - 1, index + delta))
    if (nextIndex !== index) {
      set({ galleryView: galleryEntries[nextIndex], selectedId: null, selectedBatchId: null })
    }
  },

  returnFromGallery: () => {
    const restore = queueRestoreForGallery(get().galleryView)
    if (!restore) return
    set({
      galleryView: null,
      galleryEntries: [],
      galleryNavigationSource: null,
      selectedId: restore.sourceBatchId ? null : restore.sourceJobId,
      selectedBatchId: restore.sourceBatchId,
      selectionLoading: false,
      queueViewRestore: restore,
    })
  },

  clearQueueViewRestore: () => set({ queueViewRestore: null }),

  applyImageDeletion: (workspaceId, filename, deletedAt) => {
    applyDeletionToDetailCache(workspaceId, filename, deletedAt)
    set((state) => {
      const isDeletedView = (view: GalleryView): boolean => (
        view.workspaceId === workspaceId && view.filename === filename
      )
      const currentIndex = state.galleryView
        ? state.galleryEntries.findIndex(isDeletedView)
        : -1
      const galleryEntries = state.galleryEntries.filter((entry) => !isDeletedView(entry))
      if (!state.galleryView || !isDeletedView(state.galleryView)) {
        return {
          requests: state.requests.map((job) => (
            applyDeletionToJob(job, workspaceId, filename, deletedAt)
          )),
          galleryEntries,
        }
      }

      const nextView = galleryEntries.length > 0
        ? galleryEntries[Math.min(Math.max(currentIndex, 0), galleryEntries.length - 1)]
        : null
      const sourceBatchId = state.galleryView.sourceBatchId ?? null
      const sourceJobId = sourceBatchId ? null : state.galleryView.sourceJobId ?? null
      const queueViewRestore = nextView ? null : queueRestoreForGallery(state.galleryView)
      return {
        requests: state.requests.map((job) => (
          applyDeletionToJob(job, workspaceId, filename, deletedAt)
        )),
        galleryEntries,
        galleryView: nextView,
        selectedId: nextView ? null : sourceJobId,
        selectedBatchId: nextView ? null : sourceBatchId,
        selectionLoading: false,
        queueViewRestore,
      }
    })
  },

  showNotice: (message, kind = 'info') => set({ notice: setNotice(message, kind) }),
  clearNotice: () => set({ notice: null }),
}))
