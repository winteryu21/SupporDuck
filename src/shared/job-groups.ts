import type {
  GenerationBatchRef,
  GenerationJob,
  JobProgress,
  RequestGroupFilter,
} from './contracts.ts'

export type { RequestGroupFilter } from './contracts.ts'

export type RequestGroup = {
  key: string
  kind: 'job' | 'batch'
  batch: GenerationBatchRef | null
  jobs: GenerationJob[]
  progress: JobProgress
  filter: RequestGroupFilter
  prompt: string
  createdAt: number
}

function emptyProgress(): JobProgress {
  return {
    total: 0,
    succeeded: 0,
    failed: 0,
    running: 0,
    queued: 0,
    retryWaiting: 0,
    cancelled: 0,
    interrupted: 0,
  }
}

export function aggregateJobProgress(jobs: GenerationJob[]): JobProgress {
  return jobs.reduce((total, job) => ({
    total: total.total + job.progress.total,
    succeeded: total.succeeded + job.progress.succeeded,
    failed: total.failed + job.progress.failed,
    running: total.running + job.progress.running,
    queued: total.queued + job.progress.queued,
    retryWaiting: total.retryWaiting + job.progress.retryWaiting,
    cancelled: total.cancelled + job.progress.cancelled,
    interrupted: total.interrupted + job.progress.interrupted,
  }), emptyProgress())
}

function groupFilter(jobs: GenerationJob[]): RequestGroupFilter {
  if (jobs.some((job) => (
    job.status === 'queued' || job.status === 'running' || job.status === 'retry_wait'
  ))) return 'active'
  if (jobs.some((job) => job.status === 'completed')) return 'completed'
  return 'failed'
}

function createGroup(jobs: GenerationJob[]): RequestGroup {
  const sorted = [...jobs].sort((left, right) => {
    if (left.batch && right.batch) return left.batch.index - right.batch.index
    return left.seq - right.seq
  })
  const first = sorted[0]
  const batch = first.batch
  return {
    key: batch ? `batch:${batch.id}` : `job:${first.id}`,
    kind: batch ? 'batch' : 'job',
    batch,
    jobs: sorted,
    progress: aggregateJobProgress(sorted),
    filter: groupFilter(sorted),
    prompt: first.prompt,
    createdAt: Math.max(...sorted.map((job) => job.createdAt)),
  }
}

/** Group durable child jobs by their optional Batch parent for request-level UX. */
export function groupGenerationJobs(jobs: GenerationJob[]): RequestGroup[] {
  const grouped = new Map<string, GenerationJob[]>()
  for (const job of jobs) {
    const key = job.batch ? `batch:${job.batch.id}` : `job:${job.id}`
    const entries = grouped.get(key) ?? []
    entries.push(job)
    grouped.set(key, entries)
  }

  return [...grouped.values()]
    .map(createGroup)
    .sort((left, right) => {
      if (right.createdAt !== left.createdAt) return right.createdAt - left.createdAt
      const leftSeq = left.batch?.seq ?? left.jobs[0].seq
      const rightSeq = right.batch?.seq ?? right.jobs[0].seq
      return rightSeq - leftSeq
    })
}
