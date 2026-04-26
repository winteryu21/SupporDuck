import express from 'express'
import { generateRouter } from './routes/generate.ts'
import { historyRouter } from './routes/history.ts'

const app = express()

app.use(express.json({ limit: '50mb' }))

// ── API routes ──
app.use('/api/generate', generateRouter)
app.use('/api/history', historyRouter)

export { app }
