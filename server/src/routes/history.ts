import { Router, type Request, type Response } from 'express'
import { loadHistory, getImagePath } from '../services/file-storage.ts'
import { existsSync } from 'fs'

export const historyRouter = Router()

/**
 * GET /api/history?workspaceId=...
 * Return generation history for a workspace.
 */
historyRouter.get('/', async (req: Request, res: Response) => {
  try {
    const workspaceId = (req.query.workspaceId as string) || null
    const entries = await loadHistory(workspaceId)
    res.json({ entries })
  } catch (err) {
    res.status(500).json({ error: 'Failed to load history' })
  }
})

/**
 * GET /api/history/image?workspaceId=...&filename=...
 * Serve a generated image file.
 */
historyRouter.get('/image', (req: Request, res: Response) => {
  const workspaceId = (req.query.workspaceId as string) || null
  const filename = req.query.filename as string

  if (!filename) {
    res.status(400).json({ error: 'filename is required' })
    return
  }

  const filepath = getImagePath(workspaceId, filename)

  if (!existsSync(filepath)) {
    res.status(404).json({ error: 'Image not found' })
    return
  }

  res.sendFile(filepath)
})
