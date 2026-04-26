import { spawn, type ChildProcess } from 'child_process'
import { OAUTH_PROXY_PORT } from '../constants.ts'

let proxyProcess: ChildProcess | null = null
let isReady = false

/**
 * Start the openai-oauth proxy as a child process.
 * Auto-restarts on exit after a 5s delay.
 */
export function startOAuthProxy(port: number = OAUTH_PROXY_PORT): void {
  if (proxyProcess) return

  console.log(`[oauth] Starting proxy on port ${port}...`)

  proxyProcess = spawn('npx', ['openai-oauth', '--port', String(port)], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env },
    shell: true,
  })

  proxyProcess.stdout?.on('data', (d: Buffer) => {
    const msg = d.toString().trim()
    console.log(`[oauth] ${msg}`)
    if (msg.includes('http://')) {
      isReady = true
      console.log('[oauth] Proxy ready')
    }
  })

  proxyProcess.stderr?.on('data', (d: Buffer) => {
    const msg = d.toString().trim()
    if (msg && !msg.includes('npm warn')) {
      console.error(`[oauth] ${msg}`)
    }
  })

  proxyProcess.on('exit', (code) => {
    console.log(`[oauth] Exited (code ${code}), restarting in 5s...`)
    proxyProcess = null
    isReady = false
    setTimeout(() => startOAuthProxy(port), 5000)
  })
}

/** Check if the OAuth proxy is ready to accept requests. */
export function isOAuthReady(): boolean {
  return isReady
}

/** Stop the OAuth proxy process. */
export function stopOAuthProxy(): void {
  if (proxyProcess) {
    proxyProcess.kill()
    proxyProcess = null
    isReady = false
  }
}
