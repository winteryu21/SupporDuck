import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { apiSubmitGenerate, apiPollJobs, type GeneratedImage, type GenerateRequest } from '../api/client.ts'

const MAX_CONCURRENT = 6
const MAX_AUTO_RETRIES = 4
const RETRY_DELAY_MS = 2000
const POLL_INTERVAL_MS = 2000
const SUBMIT_TIMEOUT_MS = 30_000

export type RequestStatus = 'queued' | 'submitting' | 'generating' | 'completed' | 'failed'
export type GenerateParams = Omit<GenerateRequest, 'prompt' | 'workspaceId'>

export type RequestItem = {
  id: string
  seq: number
  prompt: string
  status: RequestStatus
  retryCount: number
  images: GeneratedImage[]
  requestedCount: number
  error: string | null
  createdAt: number
  workspaceId: string | null
  params: GenerateParams
  jobId: string | null
  /** Tracks when submitJob started, for stale detection. */
  submitStartedAt: number | null
  /** When true, the current attempt will finish but no further retries. */
  retryCancelled?: boolean
}

/** Gallery view — displays a history image without polluting the request list. */
export type GalleryView = {
  filename: string
  workspaceId: string | null
  prompt: string
  revisedPrompt: string | null
  createdAt: number
  params: GenerateParams
}

type RequestState = {
  requests: RequestItem[]
  selectedId: string | null
  galleryView: GalleryView | null
  galleryEntries: GalleryView[]
  _seqCounter: number
  addRequest: (prompt: string, workspaceId: string | null, params?: GenerateParams) => void
  cancelRequest: (id: string) => void
  retryRequest: (id: string) => void
  selectRequest: (id: string | null) => void
  dismissRequest: (id: string) => void
  setGalleryView: (view: GalleryView | null) => void
  setGalleryEntries: (entries: GalleryView[]) => void
  navigateGallery: (delta: number) => void
}

// ── Module-level polling engine ────────────────────────────────────────
// Uses a simple setInterval instead of a while(true) loop.
// This avoids all the async flow issues with loop exit/restart.

let pollActive = false

function getStore() { return useRequestStore.getState() }
function setStore(fn: (s: RequestState) => Partial<RequestState>) {
  try {
    useRequestStore.setState(fn)
  } catch (e) {
    // localStorage QuotaExceededError can bubble up from persist middleware.
    // Log and continue — the in-memory state is still updated correctly.
    console.warn('[store] setState error (likely localStorage quota):', e)
  }
}

/** Set of request IDs currently being submitted (prevents double-submit). */
const submittingIds = new Set<string>()

/**
 * Start the polling loop if not already running.
 * Uses setTimeout chaining (NOT setInterval) to guarantee each tick
 * finishes before the next one starts — no concurrent tick execution.
 */
function ensurePolling() {
  if (pollActive) return
  pollActive = true
  console.log('[poll] Starting')
  void scheduleNextTick(0) // first tick immediately
}

/**
 * Schedule the next tick after a delay.
 * After tick() finishes, schedules another tick — unless there's no more work.
 */
async function scheduleNextTick(delayMs: number) {
  await new Promise((r) => setTimeout(r, delayMs))
  try {
    await tick()
  } catch (e) {
    console.log('[poll] Tick crashed:', e)
  }

  if (hasPollableWork()) {
    void scheduleNextTick(POLL_INTERVAL_MS)
  } else {
    console.log('[poll] Stopping — no more work')
    pollActive = false
  }
}

/** Check if there's any work that needs polling. */
function hasPollableWork(): boolean {
  return getStore().requests.some(
    (r) => r.status === 'queued' || r.status === 'submitting' || r.status === 'generating',
  )
}

/**
 * Single tick of the polling engine.
 * Runs sequentially — never overlaps with another tick.
 */
async function tick() {
  drainQueue()
  failStaleSubmissions()

  const { requests } = getStore()
  const withJob = requests.filter((r) => r.status === 'generating' && r.jobId)

  if (withJob.length === 0) return

  try {
    const res = await apiPollJobs(withJob.map((r) => r.jobId!))
    for (const req of withJob) {
      // Re-read from store to get the LATEST state for this request
      // (a previous iteration in this loop may have changed it)
      const fresh = getStore().requests.find((r) => r.id === req.id)
      if (!fresh || fresh.status !== 'generating') continue

      const job = res.jobs[req.jobId!]
      if (!job) {
        console.log(`[poll] ${req.id.slice(-8)}: job not found → failed`)
        setStore((s) => ({
          requests: s.requests.map((r) =>
            r.id === req.id ? { ...r, status: 'failed' as const, error: 'Job expired on server', jobId: null, submitStartedAt: null } : r),
        }))
        continue
      }
      if (job.status === 'completed') {
        console.log(`[poll] ${req.id.slice(-8)}: ✓ completed (${job.images?.length ?? 0} images)`)
        setStore((s) => ({
          requests: s.requests.map((r) =>
            r.id === req.id
              ? { ...r, status: 'completed' as const, images: job.images ?? [], requestedCount: job.requestedCount ?? 1, retryCancelled: false }
              : r),
          selectedId: s.selectedId ?? req.id,
        }))
      } else if (job.status === 'failed') {
        // Use fresh.retryCount (latest) not req.retryCount (snapshot)
        console.log(`[poll] ${req.id.slice(-8)}: ✗ failed (retryable=${job.retryable}, attempt=${fresh.retryCount})`)
        handleJobFailure(fresh, job.error ?? 'Generation failed', job.retryable)
      }
    }
  } catch (e) {
    console.log('[poll] Poll error:', e)
  }
}

/** Fail submissions that have been stuck for too long. */
function failStaleSubmissions() {
  const now = Date.now()
  const staleMs = SUBMIT_TIMEOUT_MS + 5000
  const staleIds = getStore().requests
    .filter((r) => (
      r.status === 'submitting' || (r.status === 'generating' && !r.jobId)
    ) && now - (r.submitStartedAt ?? r.createdAt) > staleMs)
    .map((r) => r.id)

  if (staleIds.length === 0) return

  console.log(`[poll] ${staleIds.length} stale submission(s) → failed`)
  for (const id of staleIds) submittingIds.delete(id)
  setStore((s) => ({
    requests: s.requests.map((r) =>
      staleIds.includes(r.id)
        ? { ...r, status: 'failed' as const, error: 'Submission timed out', jobId: null, submitStartedAt: null }
        : r),
  }))
}

/**
 * Handle a failed job — auto-retry if eligible.
 * SYNCHRONOUS — schedules retry via setTimeout instead of await.
 */
function handleJobFailure(req: RequestItem, error: string, retryable: boolean) {
  // Respect retryCancelled flag — user chose to stop retrying
  if (req.retryCancelled) {
    console.log(`[poll] ${req.id.slice(-8)}: retry cancelled by user`)
    setStore((s) => ({
      requests: s.requests.map((r) =>
        r.id === req.id ? { ...r, status: 'failed' as const, error: `${error} (cancelled)`, jobId: null, submitStartedAt: null, retryCancelled: false } : r),
    }))
    return
  }

  if (retryable && req.retryCount < MAX_AUTO_RETRIES) {
    console.log(`[poll] ${req.id.slice(-8)}: scheduling retry ${req.retryCount + 1}/${MAX_AUTO_RETRIES}`)
    setStore((s) => ({
      requests: s.requests.map((r) =>
        r.id === req.id
          ? { ...r, retryCount: req.retryCount + 1, status: 'queued' as const, jobId: null, submitStartedAt: null }
          : r),
    }))
    // Retry will be picked up by drainQueue in the next tick
  } else {
    const msg = retryable
      ? `${error} (failed after ${req.retryCount + 1} attempts)`
      : error
    setStore((s) => ({
      requests: s.requests.map((r) =>
        r.id === req.id ? { ...r, status: 'failed' as const, error: msg, jobId: null, submitStartedAt: null } : r),
    }))
  }
}

/**
 * Start queued requests up to MAX_CONCURRENT.
 * FIFO: requests array is newest-first, so we reverse to drain oldest first.
 */
function drainQueue() {
  const { requests } = getStore()
  const active = requests.filter((r) => r.status === 'submitting' || r.status === 'generating').length
  // Reverse to get FIFO order (requests array is newest-first)
  const queued = requests
    .filter((r) => r.status === 'queued' && !submittingIds.has(r.id))
    .reverse()
  const slots = MAX_CONCURRENT - active

  if (queued.length > 0 && slots > 0) {
    console.log(`[drain] active=${active}, queued=${queued.length}, slots=${slots}`)
  }

  for (let i = 0; i < Math.min(slots, queued.length); i++) {
    const item = queued[i]
    submittingIds.add(item.id)
    void submitJob(item)
  }
}

/** Submit a single request to the server. */
async function submitJob(item: RequestItem) {
  // Guard: only submit if still queued (prevents double-submit)
  const fresh = getStore().requests.find((r) => r.id === item.id)
  if (!fresh || fresh.status !== 'queued') {
    submittingIds.delete(item.id)
    return
  }

  console.log(`[submit] ${item.id.slice(-8)}: starting`)
  setStore((s) => ({
    requests: s.requests.map((r) =>
      r.id === item.id ? { ...r, status: 'submitting' as const, submitStartedAt: Date.now() } : r),
  }))

  try {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), SUBMIT_TIMEOUT_MS)
    let result
    try {
      result = await apiSubmitGenerate({
        prompt: item.prompt,
        workspaceId: item.workspaceId,
        requestId: item.id,
        ...item.params,
      }, ctrl.signal)
    } finally { clearTimeout(timer) }

    console.log(`[submit] ${item.id.slice(-8)}: got jobId=${result.jobId.slice(-8)}`)
    setStore((s) => ({
      requests: s.requests.map((r) =>
        r.id === item.id ? { ...r, status: 'generating' as const, jobId: result.jobId, submitStartedAt: null } : r),
    }))
  } catch (e) {
    const msg = e instanceof Error
      ? (e.name === 'AbortError' ? 'Request timed out' : e.message)
      : 'Submission failed'
    console.log(`[submit] ${item.id.slice(-8)}: failed — ${msg}`)
    setStore((s) => ({
      requests: s.requests.map((r) =>
        r.id === item.id ? { ...r, status: 'failed' as const, error: msg, jobId: null, submitStartedAt: null } : r),
    }))
  } finally {
    submittingIds.delete(item.id)
  }
}

// ── Store definition ───────────────────────────────────────────────────

export const useRequestStore = create<RequestState>()(
  persist(
    (set, get) => ({
      requests: [],
      selectedId: null,
      galleryView: null,
      galleryEntries: [],
      _seqCounter: 0,

      addRequest: (prompt, workspaceId, params = {}) => {
        const id = `req_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
        const seq = get()._seqCounter + 1
        const item: RequestItem = {
          id, seq, prompt,
          status: 'queued', retryCount: 0, images: [],
          requestedCount: params?.n ?? 1, error: null,
          createdAt: Date.now(), workspaceId, params, jobId: null, submitStartedAt: null,
        }
        set((s) => ({ requests: [item, ...s.requests], _seqCounter: seq }))
        console.log(`[add] ${id.slice(-8)}: "${prompt.slice(0, 40)}..."`)
        // Kick off immediately
        drainQueue()
        ensurePolling()
      },

      cancelRequest: (id) => {
        const req = get().requests.find((r) => r.id === id)
        if (!req) return

        if (req.status === 'queued') {
          // Queued: remove entirely
          set((s) => ({
            requests: s.requests.filter((r) => r.id !== id),
            selectedId: s.selectedId === id ? null : s.selectedId,
          }))
        } else if (req.status === 'submitting' || req.status === 'generating') {
          // In-flight: toggle retryCancelled (click again to un-cancel)
          set((s) => ({
            requests: s.requests.map((r) =>
              r.id === id ? { ...r, retryCancelled: !r.retryCancelled } : r),
          }))
        }
      },

      retryRequest: (id) => {
        const req = get().requests.find((r) => r.id === id)
        if (!req || req.status !== 'failed') return
        const newId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
        const seq = get()._seqCounter + 1
        const retried: RequestItem = {
          id: newId, seq, prompt: req.prompt,
          status: 'queued', retryCount: 0, images: [],
          requestedCount: req.params.n ?? 1, error: null,
          createdAt: Date.now(), workspaceId: req.workspaceId,
          params: req.params, jobId: null, submitStartedAt: null,
        }
        set((s) => ({
          requests: [retried, ...s.requests],
          _seqCounter: seq,
        }))
        drainQueue()
        ensurePolling()
      },

      selectRequest: (id) => set({ selectedId: id, galleryView: null }),

      setGalleryView: (view) => set({ galleryView: view, selectedId: null }),

      setGalleryEntries: (entries) => set({ galleryEntries: entries }),

      navigateGallery: (delta) => {
        const { galleryView: gv, galleryEntries: entries } = get()
        if (!gv || entries.length === 0) return
        const idx = entries.findIndex((e) => e.filename === gv.filename)
        if (idx === -1) return
        const newIdx = Math.max(0, Math.min(entries.length - 1, idx + delta))
        if (newIdx === idx) return
        set({ galleryView: entries[newIdx], selectedId: null })
      },

      dismissRequest: (id) => {
        set((s) => ({
          requests: s.requests.filter((r) => r.id !== id),
          selectedId: s.selectedId === id ? null : s.selectedId,
        }))
      },
    }),
    {
      name: 'supporduck-requests',
      partialize: (s) => ({
        // Strip base64 image data and reference images to avoid
        // localStorage quota (~5MB limit). Images are already saved
        // to disk; references are only needed during the active request.
        // Cap at 200 items — older history is available via Gallery (file-based).
        requests: s.requests.slice(0, 200).map((r) => {
          const { references: _refs, ...cleanParams } = r.params
          return {
            ...r,
            images: r.images.map((img) => ({ ...img, image: '' })),
            params: cleanParams,
          }
        }),
        selectedId: s.selectedId,
        galleryView: null,  // Don't persist gallery selection
        galleryEntries: [],  // Don't persist gallery entries
        _seqCounter: s._seqCounter,
      }),
      onRehydrateStorage: () => (state) => {
        if (!state) return
        setTimeout(() => {
          const { requests } = useRequestStore.getState()

          // Note: retryCancelled is intentionally preserved across reload.
          // For generating+jobId requests, the user's cancel intent survives.
          // For orphaned requests (below), it's irrelevant since they become failed.

          // Fix non-resumable items (no server-side state to reconnect to)
          const needsFix = requests.some(
            (r) => r.status === 'queued' || r.status === 'submitting' || (r.status === 'generating' && !r.jobId),
          )
          if (needsFix) {
            console.log('[rehydrate] Fixing orphaned requests')
            useRequestStore.setState((s) => ({
              requests: s.requests.map((r) => {
                if (r.status === 'queued' || r.status === 'submitting' || (r.status === 'generating' && !r.jobId)) {
                  return { ...r, status: 'failed' as const, error: 'Interrupted by page reload', submitStartedAt: null }
                }
                return r
              }),
            }))
          }

          // Resume polling for server-tracked jobs (generating + jobId)
          if (requests.some((r) => r.status === 'generating' && r.jobId)) {
            console.log('[rehydrate] Resuming polling for active jobs')
            ensurePolling()
          }
        }, 50)
      },
    },
  ),
)
