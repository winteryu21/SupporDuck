import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { apiSubmitGenerate, apiPollJobs, ApiError, type GeneratedImage, type GenerateRequest } from '../api/client.ts'

const MAX_CONCURRENT = 6
const MAX_AUTO_RETRIES = 4
const RETRY_DELAY_MS = 2000
const POLL_INTERVAL_MS = 2000
const SUBMIT_TIMEOUT_MS = 30_000

export type RequestStatus = 'queued' | 'generating' | 'completed' | 'failed'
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
// All polling logic lives at module scope so it's accessible from
// both store actions AND onRehydrateStorage.

let pollingActive = false

function getStore() { return useRequestStore.getState() }
function setStore(fn: (s: RequestState) => Partial<RequestState>) {
  useRequestStore.setState(fn)
}

/** Ensure the polling loop is running. */
function ensurePolling() {
  if (pollingActive) return
  pollingActive = true
  pollLoop()
}

/** Main polling loop. */
async function pollLoop() {
  console.log('[poll] Loop started')
  while (true) {
    drainQueue()

    const { requests } = getStore()
    const withJob = requests.filter((r) => r.status === 'generating' && r.jobId)
    const hasQueued = requests.some((r) => r.status === 'queued')
    const hasPending = requests.some((r) => r.status === 'generating' && !r.jobId)

    if (withJob.length === 0 && !hasQueued && !hasPending) {
      console.log('[poll] Loop exiting — nothing to track')
      pollingActive = false
      return
    }

    if (withJob.length > 0) {
      try {
        const res = await apiPollJobs(withJob.map((r) => r.jobId!))
        for (const req of withJob) {
          const job = res.jobs[req.jobId!]
          if (!job) {
            console.log(`[poll] ${req.id}: job not found on server → failed`)
            setStore((s) => ({
              requests: s.requests.map((r) =>
                r.id === req.id ? { ...r, status: 'failed' as const, error: 'Job expired on server', jobId: null } : r),
            }))
            continue
          }
          if (job.status === 'completed') {
            console.log(`[poll] ${req.id}: completed (${job.images?.length ?? 0} images)`)
            setStore((s) => ({
              requests: s.requests.map((r) =>
                r.id === req.id
                  ? { ...r, status: 'completed' as const, images: job.images ?? [], requestedCount: job.requestedCount ?? 1 }
                  : r),
              selectedId: s.selectedId ?? req.id,
            }))
          } else if (job.status === 'failed') {
            console.log(`[poll] ${req.id}: failed (retryable=${job.retryable}, retry=${req.retryCount})`)
            await handleJobFailure(req, job.error ?? 'Generation failed', job.retryable)
          }
        }
      } catch (e) {
        console.log('[poll] Poll error:', e)
      }
    }

    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS))
  }
}

/** Handle a failed job — auto-retry if eligible. */
async function handleJobFailure(req: RequestItem, error: string, retryable: boolean) {
  if (retryable && req.retryCount < MAX_AUTO_RETRIES) {
    setStore((s) => ({
      requests: s.requests.map((r) =>
        r.id === req.id
          ? { ...r, retryCount: req.retryCount + 1, status: 'queued' as const, jobId: null }
          : r),
    }))
    await new Promise((r) => setTimeout(r, RETRY_DELAY_MS))
  } else {
    const msg = retryable
      ? `${error} (failed after ${req.retryCount + 1} attempts)`
      : error
    setStore((s) => ({
      requests: s.requests.map((r) =>
        r.id === req.id ? { ...r, status: 'failed' as const, error: msg, jobId: null } : r),
    }))
  }
}

/** Start queued requests up to MAX_CONCURRENT. */
function drainQueue() {
  const { requests } = getStore()
  const active = requests.filter((r) => r.status === 'generating').length
  const queued = requests.filter((r) => r.status === 'queued')
  const slots = MAX_CONCURRENT - active

  for (let i = 0; i < Math.min(slots, queued.length); i++) {
    submitJob(queued[i])
  }
}

/** Submit a single request to the server. */
async function submitJob(item: RequestItem) {
  // Guard: only submit if still queued (prevents double-submit)
  const fresh = getStore().requests.find((r) => r.id === item.id)
  if (!fresh || fresh.status !== 'queued') return

  setStore((s) => ({
    requests: s.requests.map((r) =>
      r.id === item.id ? { ...r, status: 'generating' as const } : r),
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

    setStore((s) => ({
      requests: s.requests.map((r) =>
        r.id === item.id ? { ...r, jobId: result.jobId } : r),
    }))
    ensurePolling()
  } catch (e) {
    const msg = e instanceof Error
      ? (e.name === 'AbortError' ? 'Request timed out' : e.message)
      : 'Submission failed'
    setStore((s) => ({
      requests: s.requests.map((r) =>
        r.id === item.id ? { ...r, status: 'failed' as const, error: msg } : r),
    }))
    ensurePolling()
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
          createdAt: Date.now(), workspaceId, params, jobId: null,
        }
        set((s) => ({ requests: [item, ...s.requests], _seqCounter: seq }))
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
          params: req.params, jobId: null,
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
        requests: s.requests,
        selectedId: s.selectedId,
        _seqCounter: s._seqCounter,
      }),
      onRehydrateStorage: () => (state) => {
        if (!state) return
        setTimeout(() => {
          const { requests } = useRequestStore.getState()

          // Fix non-resumable items
          const needsFix = requests.some(
            (r) => r.status === 'queued' || (r.status === 'generating' && !r.jobId),
          )
          if (needsFix) {
            useRequestStore.setState((s) => ({
              requests: s.requests.map((r) => {
                if (r.status === 'queued' || (r.status === 'generating' && !r.jobId)) {
                  return { ...r, status: 'failed' as const, error: 'Interrupted by page reload' }
                }
                return r
              }),
            }))
          }

          // Resume polling for server-tracked jobs
          if (requests.some((r) => r.status === 'generating' && r.jobId)) {
            pollingActive = false
            ensurePolling()
          }
        }, 50)
      },
    },
  ),
)
