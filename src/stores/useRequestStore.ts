import { create } from 'zustand'
import {
  ApiError,
  apiCancelJob,
  apiDeleteJob,
  apiImportLegacyJobs,
  apiLoadJobs,
  apiRetryJob,
  apiSubmitGenerate,
  type GenerateRequest,
  type GeneratedImage,
  type GenerationJob,
  type LegacyJobPayload,
} from '../api/client.ts'
import { validateImageSize } from '../shared/contracts.ts'

const ACTIVE_POLL_MS = 1_000
const IDLE_POLL_MS = 5_000
const LEGACY_STORAGE_KEY = 'supporduck-requests'
const LEGACY_MIGRATION_MARKER = 'supporduck-jobs-migrated-v1'
export const COMPOSER_RESTORE_EVENT = 'supporduck:restore-composer'

export type RequestItem = GenerationJob
export type GenerateParams = Omit<GenerateRequest, 'prompt' | 'workspaceId' | 'requestId'>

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
}

export type UiNotice = {
  id: number
  message: string
  kind: 'success' | 'error' | 'info'
}

type RequestState = {
  requests: RequestItem[]
  workspaceId: string | null
  selectedId: string | null
  galleryView: GalleryView | null
  galleryEntries: GalleryView[]
  syncing: boolean
  syncError: string | null
  notice: UiNotice | null
  initializeWorkspace: (workspaceId: string | null) => void
  refreshJobs: () => Promise<void>
  addRequest: (
    prompt: string,
    workspaceId: string | null,
    params: GenerateParams,
  ) => Promise<string | null>
  cancelRequest: (id: string) => Promise<void>
  retryRequest: (id: string, scope?: 'failed' | 'all') => Promise<void>
  selectRequest: (id: string | null) => void
  dismissRequest: (id: string) => Promise<void>
  setGalleryView: (view: GalleryView | null) => void
  setGalleryEntries: (entries: GalleryView[]) => void
  navigateGallery: (delta: number) => void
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

function isActive(job: GenerationJob): boolean {
  return job.status === 'queued' || job.status === 'running' || job.status === 'retry_wait'
}

function setNotice(message: string, kind: UiNotice['kind']): UiNotice {
  noticeId += 1
  return { id: noticeId, message, kind }
}

function schedulePoll(workspaceId: string | null, epoch: number, delay: number): void {
  if (pollTimer) clearTimeout(pollTimer)
  pollTimer = setTimeout(() => { void pollJobs(workspaceId, epoch) }, delay)
}

async function pollJobs(workspaceId: string | null, epoch: number): Promise<void> {
  if (epoch !== pollEpoch) return
  try {
    const response = await apiLoadJobs(workspaceId)
    if (epoch !== pollEpoch) return
    useRequestStore.setState((state) => ({
      requests: response.jobs,
      syncing: false,
      syncError: null,
      selectedId: state.selectedId && response.byId[state.selectedId]
        ? state.selectedId
        : null,
    }))
    schedulePoll(
      workspaceId,
      epoch,
      response.jobs.some(isActive) ? ACTIVE_POLL_MS : IDLE_POLL_MS,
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

export const useRequestStore = create<RequestState>((set, get) => ({
  requests: [],
  workspaceId: null,
  selectedId: null,
  galleryView: null,
  galleryEntries: [],
  syncing: true,
  syncError: null,
  notice: null,

  initializeWorkspace: (workspaceId) => {
    set({
      workspaceId,
      requests: [],
      selectedId: null,
      galleryView: null,
      galleryEntries: [],
      syncing: true,
      syncError: null,
    })
    beginPolling(workspaceId)
  },

  refreshJobs: async () => {
    const workspaceId = get().workspaceId
    const response = await apiLoadJobs(workspaceId)
    if (get().workspaceId !== workspaceId) return
    set({ requests: response.jobs, syncing: false, syncError: null })
  },

  addRequest: async (prompt, workspaceId, params) => {
    try {
      const result = await apiSubmitGenerate({ prompt, workspaceId, ...params })
      if (get().workspaceId === workspaceId) {
        set({
          selectedId: result.jobId,
          galleryView: null,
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

  retryRequest: async (id, scope = 'failed') => {
    try {
      const response = await apiRetryJob(id, scope)
      set({
        selectedId: response.jobId,
        galleryView: null,
        notice: setNotice(scope === 'failed' ? 'Failed images queued again' : 'Full request queued again', 'success'),
      })
      schedulePoll(get().workspaceId, pollEpoch, 0)
    } catch (error) {
      if (error instanceof ApiError && error.code === 'PROMPT_REVIEW_REQUIRED' && error.restore) {
        const workspaceId = get().workspaceId
        window.localStorage.setItem(
          `supporduck-draft:${workspaceId ?? '_scratchpad'}`,
          error.restore.prompt,
        )
        window.dispatchEvent(new CustomEvent(COMPOSER_RESTORE_EVENT, {
          detail: { workspaceId, restore: error.restore },
        }))
        set({ notice: setNotice('Legacy request restored to the composer', 'info') })
        return
      }
      const message = error instanceof Error ? error.message : 'Failed to retry request'
      set({ notice: setNotice(message, 'error') })
    }
  },

  selectRequest: (id) => set({ selectedId: id, galleryView: null }),

  dismissRequest: async (id) => {
    try {
      await apiDeleteJob(id)
      set((state) => ({
        requests: state.requests.filter((job) => job.id !== id),
        selectedId: state.selectedId === id ? null : state.selectedId,
      }))
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to remove request'
      set({ notice: setNotice(message, 'error') })
    }
  },

  setGalleryView: (view) => set({ galleryView: view, selectedId: null }),
  setGalleryEntries: (entries) => set({ galleryEntries: entries }),

  navigateGallery: (delta) => {
    const { galleryView, galleryEntries } = get()
    if (!galleryView || galleryEntries.length === 0) return
    const index = galleryEntries.findIndex((entry) => entry.filename === galleryView.filename)
    if (index === -1) return
    const nextIndex = Math.max(0, Math.min(galleryEntries.length - 1, index + delta))
    if (nextIndex !== index) set({ galleryView: galleryEntries[nextIndex], selectedId: null })
  },

  clearNotice: () => set({ notice: null }),
}))
