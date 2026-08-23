import { useEffect, useMemo, useState } from 'react'
import { RefreshCw, RotateCcw, Trash2, X } from 'lucide-react'
import { useRequestStore } from '../../stores/useRequestStore.ts'
import type { RequestGroupSummary } from '../../shared/contracts.ts'
import type { RequestFilter } from './request-filter.ts'
import { formatActiveProgress, formatSuccessRate } from './request-progress.ts'
import styles from './RequestList.module.css'

function truncatePrompt(text: string, maxLength = 38): string {
  return text.length > maxLength ? `${text.slice(0, maxLength)}...` : text
}

function retrySeconds(group: RequestGroupSummary, now: number): number | null {
  if (group.nextRetryAt === null || now === 0) return null
  return Math.max(0, Math.ceil((group.nextRetryAt - now) / 1_000))
}

function groupStatusInfo(group: RequestGroupSummary, queuePosition: number, now: number) {
  const { progress } = group
  if (group.filter === 'active') {
    if (group.cancelRequested) {
      return {
        label: group.kind === 'batch' ? 'Cancelling batch' : 'Cancelling',
        className: styles.statusQueued,
        spinning: true,
      }
    }
    if (progress.retryWaiting > 0 && progress.running === 0) {
      const seconds = retrySeconds(group, now)
      return {
        label: `${seconds === null ? 'Retry scheduled' : `Retry in ${seconds}s`} (${group.attempt}/${group.maxRetries})`,
        className: styles.statusGenerating,
        spinning: true,
      }
    }
    const status = formatActiveProgress(progress)
    const queue = progress.running + progress.retryWaiting === 0 && queuePosition > 0
      ? `Queued #${queuePosition} · `
      : ''
    return {
      label: `${queue}${group.kind === 'batch' ? `${group.runCount} runs · ` : ''}${status}`,
      className: progress.retryWaiting > 0 && progress.running === 0
        ? styles.statusGenerating
        : progress.running > 0 ? styles.statusGenerating : styles.statusQueued,
      spinning: progress.running + progress.retryWaiting > 0,
    }
  }

  if (group.filter === 'completed') {
    const partial = progress.succeeded < progress.total
    return {
      label: `${partial ? 'Partial' : 'Completed'} ${progress.succeeded}/${progress.total} · ${formatSuccessRate(progress)}`,
      className: partial ? styles.statusPartial : styles.statusCompleted,
      spinning: false,
    }
  }
  const stopped = progress.cancelled + progress.interrupted
  const label = progress.failed > 0
    ? `Failed 0/${progress.total} · 0%`
    : `Stopped 0/${progress.total} · 0%`
  return {
    label,
    className: stopped > 0 ? styles.statusPartial : styles.statusFailed,
    spinning: false,
  }
}

function errorExplanation(group: RequestGroupSummary): string | null {
  if (!group.errorCode && !group.error) return null
  if (group.errorCode === 'SAFETY_REFUSAL' || group.errorCode === 'MODERATION_BLOCKED') {
    return 'Blocked by safety policy. Revise the prompt or references.'
  }
  if (
    group.errorCode === 'AUTH_CHATGPT_EXPIRED' ||
    group.errorCode === 'AUTH_API_KEY_INVALID' ||
    group.errorCode === 'OAUTH_UNAVAILABLE'
  ) {
    return 'Authentication is unavailable. Check the local Codex sign-in.'
  }
  if (group.errorCode === 'SERVER_RESTART' || group.errorCode === 'LEGACY_INTERRUPTED') {
    return 'The server stopped during generation. Retry manually to avoid duplicate billing.'
  }
  return group.error
}

export function RequestList({
  filter,
  groups,
  hasMore,
  loadingMore,
  onLoadMore,
}: {
  filter: RequestFilter
  groups: RequestGroupSummary[]
  hasMore: boolean
  loadingMore: boolean
  onLoadMore: () => void
}) {
  const selectedId = useRequestStore((state) => state.selectedId)
  const selectedBatchId = useRequestStore((state) => state.selectedBatchId)
  const selectRequest = useRequestStore((state) => state.selectRequest)
  const selectBatch = useRequestStore((state) => state.selectBatch)
  const cancelRequest = useRequestStore((state) => state.cancelRequest)
  const cancelBatch = useRequestStore((state) => state.cancelBatch)
  const retryRequest = useRequestStore((state) => state.retryRequest)
  const dismissRequest = useRequestStore((state) => state.dismissRequest)
  const dismissBatch = useRequestStore((state) => state.dismissBatch)
  const [now, setNow] = useState(0)

  const hasRetryWait = groups.some((group) => group.progress.retryWaiting > 0)
  useEffect(() => {
    if (!hasRetryWait) return
    const timer = window.setInterval(() => setNow(Date.now()), 1_000)
    return () => window.clearInterval(timer)
  }, [hasRetryWait])

  const queuePositions = useMemo(() => {
    const queued = groups
      .filter((group) => group.filter === 'active' && (
        group.progress.running + group.progress.retryWaiting === 0
      ))
      .sort((left, right) => left.createdAt - right.createdAt)
    return new Map(queued.map((group, index) => [group.key, index + 1]))
  }, [groups])
  const filtered = useMemo(
    () => groups.filter((group) => group.filter === filter),
    [groups, filter],
  )

  if (filtered.length === 0 && !hasMore) {
    const label = filter === 'active'
      ? 'No active requests'
      : filter === 'completed' ? 'No completed requests' : 'No failed requests'
    return <p className={styles.emptyText}>{label}</p>
  }

  return (
    <div className={styles.list}>
      {filtered.map((group) => {
        const status = groupStatusInfo(group, queuePositions.get(group.key) ?? 0, now)
        const explanation = errorExplanation(group)
        const isActive = group.filter === 'active'
        const hasUnfinished = group.progress.failed + group.progress.interrupted + group.progress.cancelled > 0
        const safetyBlocked = group.errorCode === 'SAFETY_REFUSAL' || group.errorCode === 'MODERATION_BLOCKED'
        const selected = group.kind === 'batch'
          ? selectedBatchId === group.id
          : selectedId === group.id
        const select = () => {
          if (group.kind === 'batch') selectBatch(group.id)
          else selectRequest(group.id)
        }

        return (
          <div
            key={group.key}
            className={`${styles.item} ${styles.itemClickable} ${selected ? styles.itemSelected : ''}`}
            onClick={select}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                select()
              }
            }}
            role="button"
            tabIndex={0}
          >
            <span className={styles.seq}>{group.kind === 'batch' ? `B#${group.seq}` : `#${group.seq}`}</span>
            <div className={styles.content}>
              <p className={styles.prompt} title={group.prompt}>{truncatePrompt(group.prompt)}</p>
              <span className={`${styles.status} ${status.className}`} title={status.label}>
                {status.spinning && <span className={styles.spinner} />}
                <span className={styles.statusLabel}>{status.label}</span>
              </span>
              {group.integrity.revised > 0 && (
                <span className={styles.integrity} title="OpenAI reported a revised prompt">
                  Revised by OpenAI · {group.integrity.revised}
                </span>
              )}
              {explanation && <p className={styles.errorReason} title={explanation}>{explanation}</p>}
            </div>
            <div className={styles.actions}>
              {isActive && group.kind === 'batch' && (
                <button
                  className={styles.actionBtn}
                  onClick={(event) => { event.stopPropagation(); void cancelBatch(group.id) }}
                  type="button"
                  aria-label="Cancel batch"
                  title="Cancel batch"
                  disabled={group.cancelRequested}
                >
                  <X size={15} aria-hidden="true" />
                </button>
              )}
              {isActive && group.kind === 'job' && (
                <button
                  className={styles.actionBtn}
                  onClick={(event) => { event.stopPropagation(); void cancelRequest(group.id) }}
                  type="button"
                  aria-label="Cancel request"
                  title="Cancel request"
                  disabled={group.cancelRequested}
                >
                  <X size={15} aria-hidden="true" />
                </button>
              )}
              {!isActive && group.kind === 'job' && hasUnfinished && !safetyBlocked && (
                <button
                  className={`${styles.actionBtn} ${styles.retryBtn}`}
                  onClick={(event) => { event.stopPropagation(); void retryRequest(group.id, 'failed') }}
                  type="button"
                  aria-label="Retry failed images"
                  title="Retry failed images"
                >
                  <RotateCcw size={15} aria-hidden="true" />
                </button>
              )}
              {!isActive && group.kind === 'job' && !safetyBlocked && (
                <button
                  className={`${styles.actionBtn} ${styles.retryBtn}`}
                  onClick={(event) => { event.stopPropagation(); void retryRequest(group.id, 'all') }}
                  type="button"
                  aria-label="Retry entire request"
                  title="Retry entire request"
                >
                  <RefreshCw size={15} aria-hidden="true" />
                </button>
              )}
              {!isActive && group.kind === 'job' && (
                <button
                  className={styles.actionBtn}
                  onClick={(event) => { event.stopPropagation(); void dismissRequest(group.id) }}
                  type="button"
                  aria-label="Remove request"
                  title="Remove request"
                >
                  <Trash2 size={15} aria-hidden="true" />
                </button>
              )}
              {!isActive && group.kind === 'batch' && (
                <button
                  className={styles.actionBtn}
                  onClick={(event) => { event.stopPropagation(); void dismissBatch(group.id) }}
                  type="button"
                  aria-label="Remove batch"
                  title="Remove batch"
                >
                  <Trash2 size={15} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
        )
      })}
      {hasMore && (
        <button
          className={styles.showMoreBtn}
          type="button"
          onClick={onLoadMore}
          disabled={loadingMore}
        >
          {loadingMore ? 'Loading older requests...' : 'Load older requests'}
        </button>
      )}
    </div>
  )
}
