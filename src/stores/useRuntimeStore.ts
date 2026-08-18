import { create } from 'zustand'
import {
  apiLoadCapabilities,
  apiLoadHealth,
  type CapabilitiesResponse,
  type HealthResponse,
} from '../api/client.ts'

const HEALTH_POLL_MS = 10_000

type RuntimeState = {
  capabilities: CapabilitiesResponse | null
  health: HealthResponse | null
  loading: boolean
  error: string | null
  initialize: () => void
  refresh: () => Promise<void>
}

let initialized = false
let healthTimer: ReturnType<typeof setTimeout> | null = null

async function refreshRuntime(): Promise<void> {
  const [capabilities, health] = await Promise.allSettled([
    apiLoadCapabilities(),
    apiLoadHealth(),
  ])
  const errors: string[] = []
  if (capabilities.status === 'rejected') {
    errors.push(capabilities.reason instanceof Error ? capabilities.reason.message : 'Capabilities unavailable')
  }
  if (health.status === 'rejected') {
    errors.push(health.reason instanceof Error ? health.reason.message : 'Health check unavailable')
  }
  useRuntimeStore.setState((state) => ({
    capabilities: capabilities.status === 'fulfilled' ? capabilities.value : state.capabilities,
    health: health.status === 'fulfilled' ? health.value : state.health,
    loading: false,
    error: errors.length > 0 ? errors.join(' ') : null,
  }))
}

function scheduleHealthRefresh(): void {
  if (healthTimer) clearTimeout(healthTimer)
  healthTimer = setTimeout(() => {
    void apiLoadHealth()
      .then((health) => useRuntimeStore.setState({ health }))
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : 'Health check unavailable'
        useRuntimeStore.setState({ error: message })
      })
      .finally(scheduleHealthRefresh)
  }, HEALTH_POLL_MS)
}

export const useRuntimeStore = create<RuntimeState>((set) => ({
  capabilities: null,
  health: null,
  loading: true,
  error: null,
  initialize: () => {
    if (initialized) return
    initialized = true
    void refreshRuntime().finally(scheduleHealthRefresh)
  },
  refresh: async () => {
    set({ loading: true })
    await refreshRuntime()
  },
}))
