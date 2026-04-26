import { Router, type Request, type Response } from 'express'
import { execSync } from 'node:child_process'
import { OAUTH_PROXY_PORT, SERVER_PORT } from '../constants.ts'

export const serverRouter = Router()

const MANAGED_PORTS = [SERVER_PORT, OAUTH_PROXY_PORT]

/**
 * Find PIDs listening on a given port (Windows only).
 */
function getListeningPids(port: number): number[] {
  try {
    const output = execSync(`netstat -ano -p tcp`, { encoding: 'utf-8' })
    const pids: number[] = []

    for (const line of output.split('\n')) {
      const trimmed = line.trim()
      const match = trimmed.match(
        /^\s*TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/,
      )
      if (match && parseInt(match[1]) === port) {
        pids.push(parseInt(match[2]))
      }
    }

    return [...new Set(pids)]
  } catch {
    return []
  }
}

/**
 * Kill a process by PID, only if it's a node process.
 */
function killNodeProcess(pid: number): { killed: boolean; info: string } {
  try {
    const taskInfo = execSync(`tasklist /FI "PID eq ${pid}" /FO CSV /NH`, {
      encoding: 'utf-8',
    }).trim()

    if (!taskInfo.toLowerCase().includes('node')) {
      return { killed: false, info: `PID ${pid} is not a node process, skipped` }
    }

    execSync(`taskkill /PID ${pid} /F`, { encoding: 'utf-8' })
    return { killed: true, info: `PID ${pid} killed` }
  } catch {
    return { killed: false, info: `PID ${pid} could not be killed` }
  }
}

/**
 * POST /api/server/shutdown
 * Gracefully stops the server and cleans up port-bound processes.
 */
serverRouter.post('/shutdown', (_req: Request, res: Response) => {
  const results: string[] = []

  // 1. Find and kill processes on managed ports
  for (const port of MANAGED_PORTS) {
    const pids = getListeningPids(port)
    if (pids.length === 0) {
      results.push(`Port ${port}: no listeners found`)
      continue
    }

    for (const pid of pids) {
      // Don't kill ourselves yet
      if (pid === process.pid) {
        results.push(`Port ${port}: PID ${pid} is this server (will exit after cleanup)`)
        continue
      }
      const { info } = killNodeProcess(pid)
      results.push(`Port ${port}: ${info}`)
    }
  }

  console.log('[shutdown] Cleanup results:', results)
  res.json({ ok: true, results })

  // 2. Exit this process after response is sent
  setTimeout(() => {
    console.log('[shutdown] Server exiting.')
    process.exit(0)
  }, 500)
})

/**
 * GET /api/server/health
 * Simple health check.
 */
serverRouter.get('/health', (_req: Request, res: Response) => {
  res.json({ ok: true, pid: process.pid, uptime: process.uptime() })
})
