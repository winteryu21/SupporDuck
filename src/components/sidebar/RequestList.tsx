import { useEffect, useMemo, useState } from 'react'
import { RefreshCw, RotateCcw, Trash2, X } from 'lucide-react'
import { useRequestStore, type RequestItem } from '../../stores/useRequestStore.ts'
import { matchesRequestFilter, type RequestFilter } from './request-filter.ts'
import styles from './RequestList.module.css'

const MAX_VISIBLE_FINISHED = 50

function truncatePrompt(text: string, maxLength = 38): string {
  return text.length > maxLength ? `${text.slice(0, maxLength)}...` : text
}

function retrySeconds(item: RequestItem, now: number): number | null {
  if (item.nextRetryAt === null || now === 0) return null
  return Math.max(0, Math.ceil((item.nextRetryAt - now) / 1_000))
}

function statusInfo(item: RequestItem, queuePosition: number, now: number) {
  const { progress } = item
  if (item.cancelRequested && item.status === 'running') {
    return { label: 'Cancelling', className: styles.statusQueued, spinning: true }
  }
  switch (item.status) {
    case 'queued':
      return {
        label: queuePosition > 0 ? `Queued #${queuePosition}` : 'Queued',
        className: styles.statusQueued,
        spinning: false,
      }
    case 'running':
      return {
        label: `Generating ${progress.succeeded}/${progress.total}`,
        className: styles.statusGenerating,
        spinning: true,
      }
    case 'retry_wait':
      {
        const seconds = retrySeconds(item, now)
      return {
        label: `${seconds === null ? 'Retry scheduled' : `Retry in ${seconds}s`} (${item.attempt}/${item.maxRetries})`,
        className: styles.statusGenerating,
        spinning: true,
      }
      }
    case 'completed':
      return {
        label: item.outcome === 'partial'
          ? `Partial ${progress.succeeded}/${progress.total}`
          : `Completed ${progress.succeeded}/${progress.total}`,
        className: item.outcome === 'partial' ? styles.statusPartial : styles.statusCompleted,
        spinning: false,
      }
    case 'failed':
      return { label: `Failed ${progress.failed}/${progress.total}`, className: styles.statusFailed, spinning: false }
    case 'cancelled':
      return { label: 'Cancelled', className: styles.statusQueued, spinning: false }
    case 'interrupted':
      return { label: 'Interrupted', className: styles.statusFailed, spinning: false }
  }
}

function errorExplanation(item: RequestItem): string | null {
  if (!item.errorCode && !item.error) return null
  if (item.errorCode === 'SAFETY_REFUSAL' || item.errorCode === 'MODERATION_BLOCKED') {
    return 'Blocked by safety policy. Revise the prompt or references.'
  }
  if (
    item.errorCode === 'AUTH_CHATGPT_EXPIRED' ||
    item.errorCode === 'AUTH_API_KEY_INVALID' ||
    item.errorCode === 'OAUTH_UNAVAILABLE'
  ) {
    return 'Authentication is unavailable. Check the local Codex sign-in.'
  }
  if (item.errorCode === 'SERVER_RESTART' || item.errorCode === 'LEGACY_INTERRUPTED') {
    return 'The server stopped during generation. Retry manually to avoid duplicate billing.'
  }
  return item.error
}

export function RequestList({ filter }: { filter: RequestFilter }) {
  const requests = useRequestStore((state) => state.requests)
  const selectedId = useRequestStore((state) => state.selectedId)
  const selectRequest = useRequestStore((state) => state.selectRequest)
  const cancelRequest = useRequestStore((state) => state.cancelRequest)
  const retryRequest = useRequestStore((state) => state.retryRequest)
  const dismissRequest = useRequestStore((state) => state.dismissRequest)
  const [showAll, setShowAll] = useState(false)
  const [now, setNow] = useState(0)

  const hasRetryWait = requests.some((item) => item.status === 'retry_wait')
  useEffect(() => {
    if (!hasRetryWait) return
    const timer = window.setInterval(() => setNow(Date.now()), 1_000)
    return () => window.clearInterval(timer)
  }, [hasRetryWait])

  const queuePositions = useMemo(() => {
    const queued = requests
      .filter((item) => item.status === 'queued')
      .sort((a, b) => a.seq - b.seq)
    return new Map(queued.map((item, index) => [item.id, index + 1]))
  }, [requests])
  const filtered = useMemo(
    () => requests.filter((item) => matchesRequestFilter(item, filter)),
    [requests, filter],
  )
  const displayed = filter === 'active' || showAll
    ? filtered
    : filtered.slice(0, MAX_VISIBLE_FINISHED)
  const hiddenCount = filtered.length - displayed.length

  if (filtered.length === 0) {
    const label = filter === 'active'
      ? 'No active requests'
      : filter === 'completed' ? 'No completed requests' : 'No failed requests'
    return <p className={styles.emptyText}>{label}</p>
  }

  return (
    <div className={styles.list}>
      {displayed.map((item) => {
        const status = statusInfo(item, queuePositions.get(item.id) ?? 0, now)
        const explanation = errorExplanation(item)
        const isActive = matchesRequestFilter(item, 'active')
        const hasUnfinished = item.progress.failed + item.progress.interrupted + item.progress.cancelled > 0
        const safetyBlocked = item.errorCode === 'SAFETY_REFUSAL' || item.errorCode === 'MODERATION_BLOCKED'

        return (
          <div
            key={item.id}
            className={`${styles.item} ${styles.itemClickable} ${selectedId === item.id ? styles.itemSelected : ''}`}
            onClick={() => selectRequest(item.id)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                selectRequest(item.id)
              }
            }}
            role="button"
            tabIndex={0}
          >
            <span className={styles.seq}>#{item.seq}</span>
            <div className={styles.content}>
              <p className={styles.prompt} title={item.prompt}>{truncatePrompt(item.prompt)}</p>
              <span className={`${styles.status} ${status.className}`}>
                {status.spinning && <span className={styles.spinner} />}
                {status.label}
              </span>
              {explanation && <p className={styles.errorReason} title={explanation}>{explanation}</p>}
            </div>
            <div className={styles.actions}>
              {isActive && (
                <button
                  className={styles.actionBtn}
                  onClick={(event) => { event.stopPropagation(); void cancelRequest(item.id) }}
                  type="button"
                  aria-label="Cancel request"
                  title="Cancel request"
                  disabled={item.cancelRequested}
                >
                  <X size={15} aria-hidden="true" />
                </button>
              )}
              {!isActive && hasUnfinished && !safetyBlocked && (
                <button
                  className={`${styles.actionBtn} ${styles.retryBtn}`}
                  onClick={(event) => { event.stopPropagation(); void retryRequest(item.id, 'failed') }}
                  type="button"
                  aria-label="Retry failed images"
                  title="Retry failed images"
                >
                  <RotateCcw size={15} aria-hidden="true" />
                </button>
              )}
              {!isActive && !safetyBlocked && (
                <button
                  className={`${styles.actionBtn} ${styles.retryBtn}`}
                  onClick={(event) => { event.stopPropagation(); void retryRequest(item.id, 'all') }}
                  type="button"
                  aria-label="Retry entire request"
                  title="Retry entire request"
                >
                  <RefreshCw size={15} aria-hidden="true" />
                </button>
              )}
              {!isActive && (
                <button
                  className={styles.actionBtn}
                  onClick={(event) => { event.stopPropagation(); void dismissRequest(item.id) }}
                  type="button"
                  aria-label="Remove request"
                  title="Remove request"
                >
                  <Trash2 size={15} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
        )
      })}
      {hiddenCount > 0 && (
        <button className={styles.showMoreBtn} type="button" onClick={() => setShowAll(true)}>
          +{hiddenCount} more items
        </button>
      )}
    </div>
  )
}
