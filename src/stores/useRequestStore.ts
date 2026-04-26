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
}

type RequestState = {
  requests: RequestItem[]
  selectedId: string | null
  _seqCounter: number
  addRequest: (prompt: string, workspaceId: string | null, params?: GenerateParams) => void
  cancelRequest: (id: string) => void
  retryRequest: (id: string) => void
  selectRequest: (id: string | null) => void
  dismissRequest: (id: string) => void
}

// ── Module-level polling engine ────────────────────────────────────────
// Uses a simple setInterval instead of a while(true) loop.
// This avoids all the async flow issues with loop exit/restart.

let pollTimerId: ReturnType<typeof setInterval> | null = null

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
 * Start the polling interval if not already running.
 * The interval calls tick() every POLL_INTERVAL_MS.
 * tick() is the single entry point for all queue processing.
 */
function ensurePolling() {
  if (pollTimerId !== null) return
  console.log('[poll] Starting interval')
  // Run tick immediately, then every POLL_INTERVAL_MS
  void tick()
  pollTimerId = setInterval(() => void tick(), POLL_INTERVAL_MS)
}

/** Stop the polling interval when there's nothing left to do. */
function stopPolling() {
  if (pollTimerId === null) return
  console.log('[poll] Stopping interval')
  clearInterval(pollTimerId)
  pollTimerId = null
}

/** Check if there's any work that needs polling. */
function hasPollableWork(): boolean {
  return getStore().requests.some(
    (r) => r.status === 'queued' || r.status === 'submitting' || r.status === 'generating',
  )
}

/**
 * Single tick of the polling engine. Called every POLL_INTERVAL_MS.
 * Responsibilities:
 * 1. Drain queued items into submit slots
 * 2. Fail stale submissions
 * 3. Poll server for active job statuses
 * 4. Stop polling if nothing left to do
 */
async function tick() {
  try {
    drainQueue()
    failStaleSubmissions()

    const { requests } = getStore()
    const withJob = requests.filter((r) => r.status === 'generating' && r.jobId)

    // Poll server for job statuses
    if (withJob.length > 0) {
      try {
        const res = await apiPollJobs(withJob.map((r) => r.jobId!))
        for (const req of withJob) {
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
            console.log(`[poll] ${req.id.slice(-8)}: completed (${job.images?.length ?? 0} images)`)
            setStore((s) => ({
              requests: s.requests.map((r) =>
                r.id === req.id
                  ? { ...r, status: 'completed' as const, images: job.images ?? [], requestedCount: job.requestedCount ?? 1 }
                  : r),
              selectedId: s.selectedId ?? req.id,
            }))
          } else if (job.status === 'failed') {
            console.log(`[poll] ${req.id.slice(-8)}: failed (retryable=${job.retryable}, attempt=${req.retryCount})`)
            handleJobFailure(req, job.error ?? 'Generation failed', job.retryable)
          }
        }
      } catch (e) {
        console.log('[poll] Poll error:', e)
      }
    }

    // Stop if nothing left
    if (!hasPollableWork()) {
      stopPolling()
    }
  } catch (e) {
    console.log('[poll] Tick error:', e)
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

/** Start queued requests up to MAX_CONCURRENT. */
function drainQueue() {
  const { requests } = getStore()
  const active = requests.filter((r) => r.status === 'submitting' || r.status === 'generating').length
  const queued = requests.filter((r) => r.status === 'queued' && !submittingIds.has(r.id))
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
        if (get().requests.find((r) => r.id === id)?.status !== 'queued') return
        set((s) => ({
          requests: s.requests.filter((r) => r.id !== id),
          selectedId: s.selectedId === id ? null : s.selectedId,
        }))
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
          requests: [retried, ...s.requests.filter((r) => r.id !== id)],
          _seqCounter: seq,
          selectedId: s.selectedId === id ? null : s.selectedId,
        }))
        drainQueue()
        ensurePolling()
      },

      selectRequest: (id) => set({ selectedId: id }),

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
        // Strip base64 image data to avoid localStorage quota (~5MB limit).
        // Images are already saved to disk by the server and can be
        // loaded via the history API using the filename.
        requests: s.requests.map((r) => ({
          ...r,
          images: r.images.map((img) => ({ ...img, image: '' })),
        })),
        selectedId: s.selectedId,
        _seqCounter: s._seqCounter,
      }),
      onRehydrateStorage: () => (state) => {
        if (!state) return
        setTimeout(() => {
          const { requests } = useRequestStore.getState()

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
