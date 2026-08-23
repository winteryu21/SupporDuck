import type { JobProgress } from '../../shared/contracts.ts'
export { formatSuccessRate } from '../../shared/progress.ts'

function countLabel(count: number, label: string): string | null {
  return count > 0 ? `${count} ${label}` : null
}

/** Summarize every live image state without treating success as the only progress. */
export function formatActiveProgress(progress: JobProgress): string {
  const stopped = progress.cancelled + progress.interrupted
  const parts = [
    countLabel(progress.running, 'generating'),
    countLabel(progress.retryWaiting, 'retrying'),
    countLabel(progress.succeeded, 'done'),
    countLabel(progress.failed, 'failed'),
    countLabel(stopped, 'stopped'),
    countLabel(progress.queued, 'waiting'),
  ].filter((part): part is string => part !== null)

  return parts.length > 0 ? parts.join(' · ') : 'Starting'
}
