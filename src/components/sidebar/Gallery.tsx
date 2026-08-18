import { useState, useEffect, useCallback, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useWorkspaceStore } from '../../stores/useWorkspaceStore.ts'
import { useRequestStore } from '../../stores/useRequestStore.ts'
import { apiLoadHistory, getThumbUrl, type HistoryEntry } from '../../api/client.ts'
import { GalleryPopup } from './GalleryPopup.tsx'
import { entryToGalleryView } from './gallery-view.ts'
import styles from './Gallery.module.css'

/**
 * Gallery section showing all generated images in the current workspace.
 * Horizontal-scrolling thumbnail strip with auto-scroll to selection
 * and wheel navigation.
 */
export function Gallery() {
  const activeId = useWorkspaceStore((s) => s.activeId)
  // Only track completed count to trigger reload — NOT the full requests array
  const completedCount = useRequestStore((s) =>
    s.requests.reduce((n, r) => n + (r.status === 'completed' ? 1 : 0), 0),
  )
  const galleryView = useRequestStore((s) => s.galleryView)
  const setGalleryView = useRequestStore((s) => s.setGalleryView)
  const setGalleryEntries = useRequestStore((s) => s.setGalleryEntries)
  const navigateGallery = useRequestStore((s) => s.navigateGallery)

  const [entries, setEntries] = useState<HistoryEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [popupOpen, setPopupOpen] = useState(false)
  const gridRef = useRef<HTMLDivElement>(null)

  /** Load history entries for the active workspace. */
  const loadEntries = useCallback(async () => {
    setLoading(true)
    setLoadError(null)
    try {
      const data = await apiLoadHistory(activeId)
      setEntries(data)
      // Store as GalleryView[] for navigation
      const views = data.map(entryToGalleryView)
      setGalleryEntries(views)
      return data
    } catch (e) {
      console.warn('[gallery] Failed to load history:', e)
      setLoadError(e instanceof Error ? e.message : 'Failed to load gallery')
      return []
    } finally {
      setLoading(false)
    }
  }, [activeId, setGalleryEntries])

  // Reload when the workspace changes or a request completes.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadEntries()
    }, 0)
    return () => window.clearTimeout(timer)
  }, [completedCount, loadEntries])

  /** Determine which filename is currently "selected" for highlighting. */
  const selectedFilename = galleryView?.filename ?? null

  // Auto-scroll to selected thumbnail
  useEffect(() => {
    if (!selectedFilename || !gridRef.current) return
    const el = gridRef.current.querySelector(`[data-filename="${selectedFilename}"]`)
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' })
    }
  }, [selectedFilename])

  // Wheel navigation on the gallery strip
  useEffect(() => {
    const el = gridRef.current
    if (!el) return
    const handler = (e: WheelEvent) => {
      e.preventDefault()
      const delta = e.deltaY > 0 ? 1 : -1
      navigateGallery(delta)
    }
    el.addEventListener('wheel', handler, { passive: false })
    return () => el.removeEventListener('wheel', handler)
  }, [navigateGallery])

  if (loading && entries.length === 0) {
    return <p className={styles.empty}>Loading...</p>
  }

  if (loadError && entries.length === 0) {
    return <p className={styles.empty} role="alert" aria-live="polite">{loadError}</p>
  }

  if (entries.length === 0) {
    return <p className={styles.empty}>No images yet</p>
  }

  return (
    <>
      {loadError && <p className={styles.loadError} role="alert" aria-live="polite">{loadError}</p>}
      <div className={styles.wrapper}>
        <div className={styles.grid} ref={gridRef}>
          {entries.map((entry) => {
            const thumbUrl = getThumbUrl(entry.workspaceId, entry.filename)
            const isSelected = selectedFilename === entry.filename

            return (
              <button
                key={entry.filename}
                data-filename={entry.filename}
                className={`${styles.thumb} ${isSelected ? styles.thumbSelected : ''}`}
                onClick={() => setGalleryView(entryToGalleryView(entry))}
                title={entry.prompt}
              >
                <img
                  src={thumbUrl}
                  alt={entry.prompt}
                  className={styles.thumbImg}
                  loading="lazy"
                  onError={() => setLoadError(`Failed to load ${entry.filename}`)}
                />
              </button>
            )
          })}
        </div>
        <button
          className={styles.expandBtn}
          onClick={() => setPopupOpen(true)}
          title="Open full gallery"
          aria-label="Open full gallery"
        >
          ⤢
        </button>
      </div>
      {popupOpen && createPortal(
        <GalleryPopup onClose={() => setPopupOpen(false)} />,
        document.body,
      )}
    </>
  )
}
