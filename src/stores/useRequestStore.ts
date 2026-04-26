import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { apiSubmitGenerate, apiPollJobs, ApiError, type GeneratedImage, type GenerateRequest } from '../api/client.ts'

/** Maximum number of concurrent generation requests. */
const MAX_CONCURRENT = 6

/** Maximum auto-retry attempts for retryable errors. */
const MAX_AUTO_RETRIES = 4

/** Delay between auto-retries in ms. */
const RETRY_DELAY_MS = 2000

/** Interval between job status polls in ms. */
const POLL_INTERVAL_MS = 2000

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
  /** Server-side job ID for polling. */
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

/** Tracks whether the polling loop is running. */
let pollingActive = false

/**
 * Manages the generation request queue.
 * Uses a submit+poll pattern: POST creates a server-side job,
 * then the client polls GET /api/jobs for results.
 * Persisted to localStorage so request history survives page reloads.
 */
export const useRequestStore = create<RequestState>()(
  persist(
    (set, get) => {
      /** Ensure the polling loop is running. Safe to call multiple times. */
      function ensurePolling() {
        if (pollingActive) return
        pollingActive = true
        pollLoop()
      }

      /**
       * Polling loop — runs as long as there are jobs to track or queue to drain.
       * Exits only when there are zero generating jobs AND zero queued items.
       */
      async function pollLoop() {
        while (true) {
          // Always drain the queue first
          processQueue()

          const { requests } = get()
          const activeJobs = requests.filter(
            (r) => r.status === 'generating' && r.jobId,
          )
          const hasQueued = requests.some((r) => r.status === 'queued')
          const hasPending = requests.some(
            (r) => r.status === 'generating' && !r.jobId,
          )

          // Nothing left to do → exit
          if (activeJobs.length === 0 && !hasQueued && !hasPending) {
            pollingActive = false
            return
          }

          // Poll server for jobs that have a jobId
          if (activeJobs.length > 0) {
            try {
              const jobIds = activeJobs.map((r) => r.jobId!)
              const response = await apiPollJobs(jobIds)

              for (const req of activeJobs) {
                const job = response.jobs[req.jobId!]

                if (!job) {
                  // Job expired or unknown on server
                  set((s) => ({
                    requests: s.requests.map((r) =>
                      r.id === req.id
                        ? { ...r, status: 'failed' as const, error: 'Job expired on server', jobId: null }
                        : r,
                    ),
                  }))
                  continue
                }

                if (job.status === 'completed') {
                  set((s) => ({
                    requests: s.requests.map((r) =>
                      r.id === req.id
                        ? {
                            ...r,
                            status: 'completed' as const,
                            images: job.images ?? [],
                            requestedCount: job.requestedCount ?? job.images?.length ?? 1,
                          }
                        : r,
                    ),
                    selectedId: s.selectedId ?? req.id,
                  }))
                } else if (job.status === 'failed') {
                  const isRetryable = job.retryable
                  const currentRetry = req.retryCount

                  if (isRetryable && currentRetry < MAX_AUTO_RETRIES) {
                    // Auto-retry: move back to queued
                    set((s) => ({
                      requests: s.requests.map((r) =>
                        r.id === req.id
                          ? { ...r, retryCount: currentRetry + 1, status: 'queued' as const, jobId: null }
                          : r,
                      ),
                    }))
                    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS))
                  } else {
                    // Final failure
                    const failMessage = isRetryable
                      ? `${job.error ?? 'Generation failed'} (failed after ${currentRetry + 1} attempts)`
                      : (job.error ?? 'Generation failed')
                    set((s) => ({
                      requests: s.requests.map((r) =>
                        r.id === req.id
                          ? { ...r, status: 'failed' as const, error: failMessage, jobId: null }
                          : r,
                      ),
                    }))
                  }
                }
                // 'generating' → keep polling
              }
            } catch {
              // Poll failed — will retry on next iteration
            }
          }

          await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS))
        }
      }

      /** Start processing queued requests if capacity allows. */
      function processQueue() {
        const { requests } = get()
        const activeCount = requests.filter((r) => r.status === 'generating').length
        const queued = requests.filter((r) => r.status === 'queued')
        const slotsAvailable = MAX_CONCURRENT - activeCount

        for (let i = 0; i < Math.min(slotsAvailable, queued.length); i++) {
          submitRequest(queued[i].id)
        }
      }

      /** Submit a request to the server and start polling for its result. */
      async function submitRequest(id: string) {
        const request = get().requests.find((r) => r.id === id)
        if (!request) return

        // Mark as generating
        set((s) => ({
          requests: s.requests.map((r) =>
            r.id === id ? { ...r, status: 'generating' as const } : r,
          ),
        }))

        try {
          const result = await apiSubmitGenerate({
            prompt: request.prompt,
            workspaceId: request.workspaceId,
            requestId: id,
            ...request.params,
          })

          // Store the server job ID — polling loop will pick it up
          set((s) => ({
            requests: s.requests.map((r) =>
              r.id === id ? { ...r, jobId: result.jobId } : r,
            ),
          }))

          ensurePolling()
        } catch (e) {
          const msg = e instanceof Error ? e.message : 'Submission failed'

          set((s) => ({
            requests: s.requests.map((r) =>
              r.id === id
                ? { ...r, status: 'failed' as const, error: msg }
                : r,
            ),
          }))

          // Always try to process remaining queue after a failure
          ensurePolling()
        }
      }

      return {
        requests: [],
        selectedId: null,
        _seqCounter: 0,

        addRequest: (prompt, workspaceId, params = {}) => {
          const id = `req_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
          const seq = get()._seqCounter + 1

          const item: RequestItem = {
            id,
            seq,
            prompt,
            status: 'queued',
            retryCount: 0,
            images: [],
            requestedCount: params?.n ?? 1,
            error: null,
            createdAt: Date.now(),
            workspaceId,
            params,
            jobId: null,
          }

          set((s) => ({
            requests: [item, ...s.requests],
            _seqCounter: seq,
          }))

          processQueue()
          ensurePolling()
        },

        cancelRequest: (id) => {
          const req = get().requests.find((r) => r.id === id)
          if (req?.status !== 'queued') return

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
            id: newId,
            seq,
            prompt: req.prompt,
            status: 'queued',
            retryCount: 0,
            images: [],
            requestedCount: req.params.n ?? 1,
            error: null,
            createdAt: Date.now(),
            workspaceId: req.workspaceId,
            params: req.params,
            jobId: null,
          }

          set((s) => ({
            requests: [retried, ...s.requests.filter((r) => r.id !== id)],
            _seqCounter: seq,
            selectedId: s.selectedId === id ? null : s.selectedId,
          }))

          processQueue()
          ensurePolling()
        },

        selectRequest: (id) => set({ selectedId: id }),

        dismissRequest: (id) => {
          set((s) => ({
            requests: s.requests.filter((r) => r.id !== id),
            selectedId: s.selectedId === id ? null : s.selectedId,
          }))
        },
      }
    },
    {
      name: 'supporduck-requests',
      partialize: (state) => ({
        requests: state.requests,
        selectedId: state.selectedId,
        _seqCounter: state._seqCounter,
      }),
      onRehydrateStorage: () => (state) => {
        if (!state) return

        setTimeout(() => {
          const { requests } = useRequestStore.getState()

          // Mark orphaned queued requests (no jobId, can't resume) as failed
          const hasOrphans = requests.some((r) => r.status === 'queued')
          if (hasOrphans) {
            useRequestStore.setState((s) => ({
              requests: s.requests.map((r) =>
                r.status === 'queued'
                  ? { ...r, status: 'failed' as const, error: 'Interrupted by page reload' }
                  : r,
              ),
            }))
          }

          // Resume polling for generating requests that have jobIds
          const hasActive = requests.some(
            (r) => r.status === 'generating' && r.jobId,
          )
          if (hasActive) {
            pollingActive = false
            // Reuse the same pollLoop — it handles everything
            pollingActive = true
            ;(async () => {
              while (true) {
                const { requests: curr } = useRequestStore.getState()
                const active = curr.filter(
                  (r) => r.status === 'generating' && r.jobId,
                )

                if (active.length === 0) {
                  pollingActive = false
                  return
                }

                try {
                  const response = await apiPollJobs(active.map((r) => r.jobId!))

                  for (const req of active) {
                    const job = response.jobs[req.jobId!]
                    if (!job) {
                      useRequestStore.setState((s) => ({
                        requests: s.requests.map((r) =>
                          r.id === req.id
                            ? { ...r, status: 'failed' as const, error: 'Job expired on server', jobId: null }
                            : r,
                        ),
                      }))
                      continue
                    }
                    if (job.status === 'completed') {
                      useRequestStore.setState((s) => ({
                        requests: s.requests.map((r) =>
                          r.id === req.id
                            ? { ...r, status: 'completed' as const, images: job.images ?? [], requestedCount: job.requestedCount ?? 1 }
                            : r,
                        ),
                        selectedId: s.selectedId ?? req.id,
                      }))
                    } else if (job.status === 'failed') {
                      useRequestStore.setState((s) => ({
                        requests: s.requests.map((r) =>
                          r.id === req.id
                            ? { ...r, status: 'failed' as const, error: job.error ?? 'Generation failed', jobId: null }
                            : r,
                        ),
                      }))
                    }
                  }
                } catch {
                  // retry next iteration
                }

                await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS))
              }
            })()
          }
        }, 100)
      },
    },
  ),
)
