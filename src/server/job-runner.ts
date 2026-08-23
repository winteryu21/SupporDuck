import { classifyError } from './classify.ts'
import {
  DEFAULT_IMAGE_CONCURRENCY,
  MAX_IMAGE_CONCURRENCY,
  MIN_IMAGE_CONCURRENCY,
  MAX_AUTO_RETRIES,
  type GeneratedImage,
  type GenerationJob,
} from '../shared/contracts.ts'
import { JobRepository, type ClaimedJobItem } from './job-repository.ts'

const DEFAULT_RETRY_BASE_MS = 2_000

export type JobItemExecutor = (
  item: ClaimedJobItem,
  signal: AbortSignal,
) => Promise<GeneratedImage>

export type JobRunnerOptions = {
  maxConcurrent?: number
  maxRetries?: number
  retryBaseMs?: number
  now?: () => number
  random?: () => number
}

type ActiveItem = {
  jobId: string
  controller: AbortController
  promise: Promise<void>
}

/** Fair, globally bounded scheduler for durable image generation items. */
export class JobRunner {
  private readonly repository: JobRepository
  private readonly execute: JobItemExecutor
  private readonly active = new Map<string, ActiveItem>()
  private maxConcurrent: number
  private readonly maxRetries: number
  private readonly retryBaseMs: number
  private readonly now: () => number
  private readonly random: () => number
  private timer: NodeJS.Timeout | null = null
  private running = false
  private stopping = false
  private draining = false
  private lastJobId: string | null = null

  constructor(
    repository: JobRepository,
    execute: JobItemExecutor,
    options: JobRunnerOptions = {},
  ) {
    this.repository = repository
    this.execute = execute
    this.maxConcurrent = options.maxConcurrent ?? DEFAULT_IMAGE_CONCURRENCY
    this.assertConcurrency(this.maxConcurrent)
    this.maxRetries = options.maxRetries ?? MAX_AUTO_RETRIES
    this.retryBaseMs = options.retryBaseMs ?? DEFAULT_RETRY_BASE_MS
    this.now = options.now ?? Date.now
    this.random = options.random ?? Math.random
  }

  start(): void {
    if (this.running) return
    this.running = true
    this.stopping = false
    const pipelineChanged = this.repository.interruptLegacyPipelineItems()
    if (pipelineChanged > 0) {
      console.log(`[queue] Interrupted ${pipelineChanged} legacy pipeline item(s)`)
    }
    const interrupted = this.repository.interruptRunningItems()
    if (interrupted > 0) console.log(`[queue] Marked ${interrupted} interrupted item(s) after restart`)
    this.wake()
  }

  wake(delayMs = 0): void {
    if (!this.running) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = null
      void this.drain()
    }, delayMs)
    this.timer.unref()
  }

  cancel(jobId: string): boolean {
    const changed = this.repository.cancelJob(jobId)
    if (!changed) return false

    for (const active of this.active.values()) {
      if (active.jobId === jobId) active.controller.abort('Cancelled by user')
    }
    this.wake()
    return true
  }

  cancelBatch(batchId: string): boolean {
    const jobIds = this.repository.cancelBatch(batchId)
    if (jobIds.length === 0) return false
    const cancelled = new Set(jobIds)
    for (const active of this.active.values()) {
      if (cancelled.has(active.jobId)) active.controller.abort('Batch cancelled by user')
    }
    this.wake()
    return true
  }

  retry(jobId: string, scope: 'failed' | 'all'): GenerationJob | null {
    const job = this.repository.retryJob(jobId, scope)
    if (job) this.wake()
    return job
  }

  async stop(): Promise<void> {
    this.running = false
    this.stopping = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    for (const active of this.active.values()) active.controller.abort('Server stopping')
    await Promise.allSettled([...this.active.values()].map((active) => active.promise))
  }

  getActiveCount(): number {
    return this.active.size
  }

  getMaxConcurrent(): number {
    return this.maxConcurrent
  }

  setMaxConcurrent(value: number): void {
    this.assertConcurrency(value)
    this.maxConcurrent = value
    this.wake()
  }

  private assertConcurrency(value: number): void {
    if (
      !Number.isInteger(value) ||
      value < MIN_IMAGE_CONCURRENCY ||
      value > MAX_IMAGE_CONCURRENCY
    ) {
      throw new RangeError(
        `Image concurrency must be between ${MIN_IMAGE_CONCURRENCY} and ${MAX_IMAGE_CONCURRENCY}`,
      )
    }
  }

  private async drain(): Promise<void> {
    if (!this.running || this.draining) return
    this.draining = true
    try {
      while (this.running && this.active.size < this.maxConcurrent) {
        const item = this.repository.claimNextItem(this.lastJobId, this.now())
        if (!item) break
        this.lastJobId = item.jobId
        this.startItem(item)
      }
    } finally {
      this.draining = false
    }

    if (this.active.size < this.maxConcurrent) {
      const nextRetryAt = this.repository.getNextRetryAt()
      if (nextRetryAt !== null) this.wake(Math.max(10, nextRetryAt - this.now()))
    }
  }

  private startItem(item: ClaimedJobItem): void {
    const controller = new AbortController()
    const promise = this.runItem(item, controller.signal).finally(() => {
      this.active.delete(item.itemId)
      this.wake()
    })
    this.active.set(item.itemId, { jobId: item.jobId, controller, promise })
  }

  private async runItem(item: ClaimedJobItem, signal: AbortSignal): Promise<void> {
    console.log(`[queue] Starting ${item.itemId} (attempt ${item.attempt})`)
    try {
      const image = await this.execute(item, signal)
      if (this.stopping) return
      if (this.repository.isCancellationRequested(item.jobId)) {
        this.repository.markItemCancelled(item.itemId)
        return
      }
      this.repository.completeItem(item.itemId, image)
      console.log(`[queue] Completed ${item.itemId}`)
    } catch (error) {
      if (this.stopping) return
      if (this.repository.isCancellationRequested(item.jobId) || signal.aborted) {
        this.repository.markItemCancelled(item.itemId)
        return
      }

      const classified = classifyError(error)
      const canRetry = classified.retryable && item.attempt <= this.maxRetries
      const nextRetryAt = canRetry
        ? this.now() + this.retryDelay(item.attempt, classified.retryAfterMs)
        : null
      this.repository.failItem(item.itemId, {
        message: classified.message,
        code: classified.code,
        retryable: classified.retryable,
      }, nextRetryAt)

      if (nextRetryAt !== null) {
        console.log(
          `[queue] Retry ${item.itemId} ${item.attempt}/${this.maxRetries} ` +
          `at ${new Date(nextRetryAt).toISOString()}`,
        )
      } else {
        console.log(`[queue] Failed ${item.itemId}: ${classified.code}`)
      }
    }
  }

  private retryDelay(attempt: number, retryAfterMs: number | null): number {
    const exponential = this.retryBaseMs * 2 ** Math.max(0, attempt - 1)
    const jitter = Math.floor(this.random() * 500)
    return Math.max(retryAfterMs ?? 0, exponential + jitter)
  }
}
