import { create } from 'zustand'
import {
  apiLoadCapabilities,
  apiLoadHealth,
  apiLoadSettings,
  apiUpdateSettings,
  type CapabilitiesResponse,
  type HealthResponse,
  type ServerSettings,
} from '../api/client.ts'

const HEALTH_POLL_MS = 10_000

type RuntimeState = {
  capabilities: CapabilitiesResponse | null
  health: HealthResponse | null
  settings: ServerSettings | null
  loading: boolean
  settingsSaving: boolean
  error: string | null
  initialize: () => void
  refresh: () => Promise<void>
  updateMaxConcurrent: (maxConcurrent: number) => Promise<void>
}

let initialized = false
let healthTimer: ReturnType<typeof setTimeout> | null = null

async function refreshRuntime(): Promise<void> {
  const [capabilities, health, settings] = await Promise.allSettled([
    apiLoadCapabilities(),
    apiLoadHealth(),
    apiLoadSettings(),
  ])
  const errors: string[] = []
  if (capabilities.status === 'rejected') {
    errors.push(capabilities.reason instanceof Error ? capabilities.reason.message : 'Capabilities unavailable')
  }
  if (health.status === 'rejected') {
    errors.push(health.reason instanceof Error ? health.reason.message : 'Health check unavailable')
  }
  if (settings.status === 'rejected') {
    errors.push(settings.reason instanceof Error ? settings.reason.message : 'Runtime settings unavailable')
  }
  useRuntimeStore.setState((state) => ({
    capabilities: capabilities.status === 'fulfilled' ? capabilities.value : state.capabilities,
    health: health.status === 'fulfilled' ? health.value : state.health,
    settings: settings.status === 'fulfilled' ? settings.value : state.settings,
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
  settings: null,
  loading: true,
  settingsSaving: false,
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
  updateMaxConcurrent: async (maxConcurrent) => {
    set({ settingsSaving: true, error: null })
    try {
      const settings = await apiUpdateSettings({ maxConcurrent })
      set((state) => ({
        settings,
        health: state.health
          ? { ...state.health, queue: { ...state.health.queue, maxConcurrent } }
          : state.health,
      }))
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to update runtime settings'
      set({ error: message })
      throw error
    } finally {
      set({ settingsSaving: false })
    }
  },
}))
