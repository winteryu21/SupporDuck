import { useState, useMemo, useCallback } from 'react'
import { useRequestStore, type RequestItem } from '../../stores/useRequestStore.ts'
import styles from './RequestList.module.css'

/** Maximum finished items to display before truncation. */
const MAX_VISIBLE_FINISHED = 50

/** Truncate prompt text for display. */
function truncatePrompt(text: string, maxLen = 36): string {
  return text.length > maxLen ? text.slice(0, maxLen) + '...' : text
}

/** Status badge label and class. */
function getStatusInfo(item: RequestItem) {
  switch (item.status) {
    case 'queued':
      return { label: 'Queued', className: styles.statusQueued }
    case 'submitting':
      return {
        label: item.retryCount > 0
          ? `Submitting... (retry ${item.retryCount}/4)`
          : 'Submitting...',
        className: styles.statusGenerating,
      }
    case 'generating':
      return {
        label: item.retryCount > 0
          ? `Generating... (retry ${item.retryCount}/4)`
          : 'Generating...',
        className: styles.statusGenerating,
      }
    case 'completed': {
      const partial = item.requestedCount > 1 && item.images.length < item.requestedCount
      return {
        label: partial
          ? `Done (${item.images.length}/${item.requestedCount})`
          : `Done (${item.images.length})`,
        className: partial ? styles.statusPartial : styles.statusCompleted,
      }
    }
    case 'failed':
      return {
        label: item.retryCount > 0 ? `Failed · retry ${item.retryCount}` : 'Failed',
        className: styles.statusFailed,
      }
  }
}

type RequestListProps = {
  /** Which requests to show: 'active' (queued/generating) or 'finished' (completed/failed). */
  filter: 'active' | 'finished'
}

/**
 * Displays a filtered list of generation requests in the sidebar.
 * Uses granular selectors to minimize re-renders and caps visible
 * finished items to avoid DOM overload.
 */
export function RequestList({ filter }: RequestListProps) {
  // Granular selectors — only re-render when these specific slices change
  const requests = useRequestStore((s) => s.requests)
  const cancelRequest = useRequestStore((s) => s.cancelRequest)
  const retryRequest = useRequestStore((s) => s.retryRequest)
  const setGalleryView = useRequestStore((s) => s.setGalleryView)
  const dismissRequest = useRequestStore((s) => s.dismissRequest)

  const [showAll, setShowAll] = useState(false)

  const filtered = useMemo(() => {
    if (filter === 'active') {
      return requests.filter((r) => r.status === 'queued' || r.status === 'submitting' || r.status === 'generating')
    }
    return requests.filter((r) => r.status === 'completed' || r.status === 'failed')
  }, [requests, filter])

  // Limit displayed items for finished list
  const totalCount = filtered.length
  const displayedItems = useMemo(() => {
    if (filter === 'active' || showAll) return filtered
    return filtered.slice(0, MAX_VISIBLE_FINISHED)
  }, [filtered, filter, showAll])
  const hiddenCount = totalCount - displayedItems.length

  /** Click a completed request → select its first image in the gallery. */
  const handleCompletedClick = useCallback((req: RequestItem) => {
    if (req.status !== 'completed' || req.images.length === 0) return
    const img = req.images[0]
    setGalleryView({
      filename: img.filename,
      workspaceId: req.workspaceId,
      prompt: req.prompt,
      revisedPrompt: img.revisedPrompt || null,
      createdAt: req.createdAt,
      params: req.params,
    })
  }, [setGalleryView])

  if (filtered.length === 0) {
    return (
      <div className={styles.empty}>
        <p className={styles.emptyText}>
          {filter === 'active' ? 'No active requests' : 'No completed requests'}
        </p>
      </div>
    )
  }

  return (
    <div className={styles.list}>
      {displayedItems.map((req) => {
        const status = getStatusInfo(req)
        const isClickable = req.status === 'completed'

        return (
          <div
            key={req.id}
            className={`${styles.item} ${isClickable ? styles.itemClickable : ''}`}
            onClick={isClickable ? () => handleCompletedClick(req) : undefined}
            role={isClickable ? 'button' : undefined}
            tabIndex={isClickable ? 0 : undefined}
          >
            {/* Sequence number */}
            <span className={styles.seq}>#{req.seq}</span>

            {/* Prompt & status */}
            <div className={styles.content}>
              <p className={styles.prompt} title={req.prompt}>{truncatePrompt(req.prompt)}</p>
              <span className={`${styles.status} ${status.className}`}>
                {(req.status === 'submitting' || req.status === 'generating') && (
                  <span className={styles.spinner} />
                )}
                {status.label}
              </span>
              {req.status === 'failed' && req.error && (
                <p className={styles.errorReason} title={req.error}>{req.error}</p>
              )}
            </div>

            {/* Actions */}
            <div className={`${styles.actions} ${req.retryCancelled ? styles.actionsVisible : ''}`}>
              {(req.status === 'queued' || req.status === 'submitting' || req.status === 'generating' || req.retryCancelled) && (
                <button
                  className={styles.actionBtn}
                  onClick={(e) => { e.stopPropagation(); cancelRequest(req.id) }}
                  type="button"
                  aria-label={req.retryCancelled ? 'Resume retries' : 'Cancel'}
                  title={req.retryCancelled ? 'Click to resume retries' : 'Cancel retries'}
                >
                  {req.retryCancelled ? '⏳' : '✕'}
                </button>
              )}
              {req.status === 'failed' && (
                <button
                  className={`${styles.actionBtn} ${styles.retryBtn}`}
                  onClick={(e) => { e.stopPropagation(); retryRequest(req.id) }}
                  type="button"
                  aria-label="Retry"
                  title="Retry"
                >
                  ↻
                </button>
              )}
              {(req.status === 'completed' || req.status === 'failed') && (
                <button
                  className={styles.actionBtn}
                  onClick={(e) => { e.stopPropagation(); dismissRequest(req.id) }}
                  type="button"
                  aria-label="Dismiss"
                  title="Dismiss"
                >
                  ✕
                </button>
              )}
            </div>
          </div>
        )
      })}
      {hiddenCount > 0 && (
        <button
          className={styles.showMoreBtn}
          type="button"
          onClick={() => setShowAll(true)}
        >
          +{hiddenCount} more items
        </button>
      )}
    </div>
  )
}
