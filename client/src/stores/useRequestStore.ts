import { create } from 'zustand'
import { apiGenerate, type GeneratedImage } from '../api/client.ts'

/** Maximum number of concurrent generation requests. */
const MAX_CONCURRENT = 3

export type RequestStatus = 'queued' | 'generating' | 'completed' | 'failed'

export type RequestItem = {
  id: string
  seq: number
  prompt: string
  status: RequestStatus
  retryCount: number
  images: GeneratedImage[]
  error: string | null
  createdAt: number
  workspaceId: string | null
}

type RequestState = {
  requests: RequestItem[]
  selectedId: string | null
  _seqCounter: number

  addRequest: (prompt: string, workspaceId: string | null) => void
  cancelRequest: (id: string) => void
  retryRequest: (id: string) => void
  selectRequest: (id: string | null) => void
  dismissRequest: (id: string) => void
}

/**
 * Manages the generation request queue.
 * Supports parallel execution up to MAX_CONCURRENT, with overflow queued.
 */
export const useRequestStore = create<RequestState>((set, get) => {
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

  /** Execute a single request. */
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
      })

      set((s) => ({
        requests: s.requests.map((r) =>
          r.id === id
            ? { ...r, status: 'completed' as const, images: result.images ?? [] }
            : r,
        ),
        // Auto-select the completed request if nothing is selected
        selectedId: s.selectedId ?? id,
      }))
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Generation failed'
      set((s) => ({
        requests: s.requests.map((r) =>
          r.id === id
            ? { ...r, status: 'failed' as const, error: msg }
            : r,
        ),
      }))
    }

    // Process next in queue
    processQueue()
  }

  return {
    requests: [],
    selectedId: null,
    _seqCounter: 0,

    addRequest: (prompt, workspaceId) => {
      const id = `req_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
      const seq = get()._seqCounter + 1

      const item: RequestItem = {
        id,
        seq,
        prompt,
        status: 'queued',
        retryCount: 0,
        images: [],
        error: null,
        createdAt: Date.now(),
        workspaceId,
      }

      set((s) => ({
        requests: [item, ...s.requests],
        _seqCounter: seq,
      }))

      // Kick off processing
      processQueue()
    },

    cancelRequest: (id) => {
      const req = get().requests.find((r) => r.id === id)
      if (req?.status !== 'queued') return // Can only cancel queued items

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
        retryCount: req.retryCount + 1,
        images: [],
        error: null,
        createdAt: Date.now(),
        workspaceId: req.workspaceId,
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
})
