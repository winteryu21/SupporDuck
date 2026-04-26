import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { apiGenerate, ApiError, type GeneratedImage, type GenerateRequest } from '../api/client.ts'

/** Maximum number of concurrent generation requests. */
const MAX_CONCURRENT = 6

/** Maximum auto-retry attempts for retryable errors. */
const MAX_AUTO_RETRIES = 4

/** Delay between auto-retries in ms. */
const RETRY_DELAY_MS = 2000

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

/**
 * Manages the generation request queue.
 * Supports parallel execution up to MAX_CONCURRENT, with overflow queued.
 * Retryable errors are auto-retried up to MAX_AUTO_RETRIES times.
 * Persisted to localStorage so request history survives page reloads.
 */
export const useRequestStore = create<RequestState>()(
  persist(
    (set, get) => {
  /** Start processing queued requests if capacity allows. */
  function processQueue() {
    const { requests } = get()
    const activeCount = requests.filter((r) => r.status === 'generating').length
    const queued = requests.filter((r) => r.status === 'queued')
    const slotsAvailable = MAX_CONCURRENT - activeCount

    for (let i = 0; i < Math.min(slotsAvailable, queued.length); i++) {
      executeRequest(queued[i].id)
    }
  }

  /** Execute a single request with auto-retry for retryable errors. */
  async function executeRequest(id: string) {
    // Mark as generating
    set((s) => ({
      requests: s.requests.map((r) =>
        r.id === id ? { ...r, status: 'generating' as const } : r,
      ),
    }))

    const request = get().requests.find((r) => r.id === id)
    if (!request) return

    try {
      const result = await apiGenerate({
        prompt: request.prompt,
        workspaceId: request.workspaceId,
        ...request.params,
      })

      set((s) => ({
        requests: s.requests.map((r) =>
          r.id === id
            ? {
                ...r,
                status: 'completed' as const,
                images: result.images ?? [],
                requestedCount: result.requestedCount ?? result.images?.length ?? 1,
              }
            : r,
        ),
        selectedId: s.selectedId ?? id,
      }))
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Generation failed'
      const isRetryable = e instanceof ApiError && e.retryable
      const currentRetry = request.retryCount

      if (isRetryable && currentRetry < MAX_AUTO_RETRIES) {
        // Auto-retry: increment count, wait, then retry
        set((s) => ({
          requests: s.requests.map((r) =>
            r.id === id
              ? { ...r, retryCount: currentRetry + 1 }
              : r,
          ),
        }))

        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS))

        // Check if request still exists (might have been dismissed)
        const stillExists = get().requests.find((r) => r.id === id)
        if (stillExists && stillExists.status === 'generating') {
          return executeRequest(id)
        }
      } else {
        // Final failure
        const failMessage = isRetryable
          ? `${msg} (failed after ${currentRetry + 1} attempts)`
          : msg

        set((s) => ({
          requests: s.requests.map((r) =>
            r.id === id
              ? { ...r, status: 'failed' as const, error: failMessage }
              : r,
          ),
        }))
      }
    }

    // Process next in queue
    processQueue()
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
      }

      set((s) => ({
        requests: [item, ...s.requests],
        _seqCounter: seq,
      }))

      processQueue()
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
      }

      set((s) => ({
        requests: [retried, ...s.requests.filter((r) => r.id !== id)],
        _seqCounter: seq,
        selectedId: s.selectedId === id ? null : s.selectedId,
      }))

      processQueue()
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
        // Mark any in-progress or queued requests as failed on reload
        // because the underlying HTTP connections are gone
        const hadActive = state.requests.some(
          (r) => r.status === 'generating' || r.status === 'queued',
        )
        if (hadActive) {
          useRequestStore.setState({
            requests: state.requests.map((r) =>
              r.status === 'generating' || r.status === 'queued'
                ? { ...r, status: 'failed' as const, error: 'Interrupted by page reload' }
                : r,
            ),
          })
        }
      },
    },
  ),
)
