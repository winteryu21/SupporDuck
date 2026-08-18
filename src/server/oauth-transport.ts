import {
  createOpenAIOAuthTransport,
  type OpenAIOAuthSession,
} from '@openai-oauth/core'
import { openaiCredentials } from '@openai-oauth/local'

const SESSION_CACHE_MS = 30_000
const credentials = openaiCredentials()
let cachedSession: OpenAIOAuthSession | null = null
let cacheExpiresAt = 0
let sessionLoad: Promise<OpenAIOAuthSession | null> | null = null

async function getSession(): Promise<OpenAIOAuthSession | null> {
  if (cachedSession && Date.now() < cacheExpiresAt) return cachedSession
  sessionLoad ??= credentials.getSession()
    .then((session) => {
      cachedSession = session
      cacheExpiresAt = session ? Date.now() + SESSION_CACHE_MS : 0
      return session
    })
    .finally(() => {
      sessionLoad = null
    })
  return sessionLoad
}

const transport = createOpenAIOAuthTransport({
  auth: getSession,
  responsesState: false,
})

/** Send an OpenAI-compatible request through the local Codex OAuth credentials. */
export function requestWithOAuth(path: string, init: RequestInit): Promise<Response> {
  return transport.request(path, init)
}
