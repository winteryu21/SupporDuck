import {
  startOpenAIOAuthServer,
  type RunningOpenAIOAuthServer,
} from 'openai-oauth'
import { OAUTH_PROXY_PORT, OAUTH_PROXY_URL } from './constants.ts'

const OAUTH_VERSION = '2.0.0'
const PROBE_TIMEOUT_MS = 2_000
const PROBE_CACHE_MS = 10_000

export type OAuthStatus = {
  ready: boolean
  ownership: 'owned' | 'external' | 'none'
  version: string
  error: string | null
  models: string[]
}

let ownedServer: RunningOpenAIOAuthServer | null = null
let status: OAuthStatus = {
  ready: false,
  ownership: 'none',
  version: OAUTH_VERSION,
  error: null,
  models: [],
}
let startPromise: Promise<OAuthStatus> | null = null
let lastProbeAt = 0

async function fetchWithTimeout(url: string, init?: RequestInit): Promise<Response> {
  const timeout = AbortSignal.timeout(PROBE_TIMEOUT_MS)
  return fetch(url, { ...init, signal: timeout })
}

async function loadModels(): Promise<string[]> {
  try {
    const response = await fetchWithTimeout(`${OAUTH_PROXY_URL}/v1/models`)
    if (!response.ok) return []
    const body = await response.json() as unknown
    if (!body || typeof body !== 'object' || !('data' in body) || !Array.isArray(body.data)) return []
    return body.data.flatMap((model) => (
      model && typeof model === 'object' && 'id' in model && typeof model.id === 'string'
        ? [model.id]
        : []
    ))
  } catch {
    return []
  }
}

async function routeExists(path: string): Promise<boolean> {
  const response = await fetchWithTimeout(`${OAUTH_PROXY_URL}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  })
  const body = await response.text()
  return !(response.status === 404 && body.toLowerCase().includes('route not found'))
}

/** Verify health, model discovery, and both required non-generative routes. */
async function probeExistingProxy(
  checkRoutes = true,
): Promise<{ compatible: boolean; present: boolean; models: string[] }> {
  try {
    const health = await fetchWithTimeout(`${OAUTH_PROXY_URL}/health`)
    if (!health.ok) return { compatible: false, present: true, models: [] }

    const models = await loadModels()
    if (models.length === 0) return { compatible: false, present: true, models: [] }
    if (!checkRoutes) return { compatible: true, present: true, models }

    const [responsesRoute, imagesRoute] = await Promise.all([
      routeExists('/v1/responses'),
      routeExists('/v1/images/generations'),
    ])
    const compatible = responsesRoute && imagesRoute
    return {
      compatible,
      present: true,
      models: compatible ? models : [],
    }
  } catch {
    return { compatible: false, present: false, models: [] }
  }
}

async function startOrAdopt(port: number): Promise<OAuthStatus> {
  const existing = await probeExistingProxy()
  if (existing.compatible) {
    status = {
      ready: true,
      ownership: 'external',
      version: OAUTH_VERSION,
      error: null,
      models: existing.models,
    }
    lastProbeAt = Date.now()
    console.log(`[oauth] Reusing compatible proxy at ${OAUTH_PROXY_URL}`)
    return status
  }
  if (existing.present) {
    status = {
      ready: false,
      ownership: 'external',
      version: OAUTH_VERSION,
      error: `Port ${port} is occupied by an incompatible OAuth proxy. Stop it and restart SupporDuck.`,
      models: [],
    }
    lastProbeAt = Date.now()
    console.error(`[oauth] ${status.error}`)
    return status
  }

  try {
    console.log(`[oauth] Starting pinned proxy v${OAUTH_VERSION} on port ${port}...`)
    const server = await startOpenAIOAuthServer({ host: '127.0.0.1', port })
    ownedServer = server
    status = {
      ready: true,
      ownership: 'owned',
      version: OAUTH_VERSION,
      error: null,
      models: server.models,
    }
    lastProbeAt = Date.now()
    server.server.once('close', () => {
      if (ownedServer === server) {
        ownedServer = null
        status = { ...status, ready: false, ownership: 'none', error: 'OAuth proxy stopped.' }
      }
    })
    console.log(`[oauth] Proxy ready at ${server.url}`)
    return status
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    status = {
      ready: false,
      ownership: 'none',
      version: OAUTH_VERSION,
      error: message,
      models: [],
    }
    lastProbeAt = Date.now()
    console.error(`[oauth] Failed to start: ${message}`)
    return status
  }
}

/** Start or adopt the local OAuth proxy. Concurrent callers share one startup. */
export async function startOAuthProxy(port: number = OAUTH_PROXY_PORT): Promise<OAuthStatus> {
  if (status.ready) return status
  if (status.error && Date.now() - lastProbeAt < PROBE_CACHE_MS) return status
  if (!startPromise) {
    startPromise = startOrAdopt(port).finally(() => { startPromise = null })
  }
  return startPromise
}

/** Ensure the cached proxy is still available before an upstream request. */
export async function ensureOAuthReady(): Promise<OAuthStatus> {
  if (!status.ready) return startOAuthProxy()
  if (Date.now() - lastProbeAt < PROBE_CACHE_MS) return status

  const probe = await probeExistingProxy(false)
  lastProbeAt = Date.now()
  if (probe.compatible) {
    status = { ...status, ready: true, error: null, models: probe.models }
    return status
  }

  if (status.ownership === 'owned') ownedServer = null
  status = { ...status, ready: false, ownership: 'none', error: 'OAuth proxy is unavailable.' }
  return startOAuthProxy()
}

export function getOAuthStatus(): OAuthStatus {
  return { ...status, models: [...status.models] }
}

export async function getOAuthModels(): Promise<string[]> {
  const current = await ensureOAuthReady()
  return [...current.models]
}

/** Stop only a proxy instance created by this Vite process. */
export async function stopOAuthProxy(): Promise<void> {
  const server = ownedServer
  ownedServer = null
  if (server) await server.close()
  status = { ...status, ready: false, ownership: 'none', error: null, models: [] }
}

export function isOAuthReady(): boolean {
  return status.ready
}
