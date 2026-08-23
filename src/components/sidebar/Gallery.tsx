import { useState, useEffect, useCallback, useRef } from 'react'
import { createPortal } from 'react-dom'
import { Maximize2, Star } from 'lucide-react'
import { useWorkspaceStore } from '../../stores/useWorkspaceStore.ts'
import { useRequestStore } from '../../stores/useRequestStore.ts'
import { imageLibraryKey, useLibraryStore } from '../../stores/useLibraryStore.ts'
import { apiLoadHistory, getThumbUrl, type HistoryEntry } from '../../api/client.ts'
import { LibraryPopup } from './LibraryPopup.tsx'
import { entryToGalleryView } from './gallery-view.ts'
import styles from './Gallery.module.css'

/**
 * Gallery section showing all generated images in the current workspace.
 * Horizontal-scrolling thumbnail strip with auto-scroll to selection
 * and wheel navigation.
 */
export function Gallery() {
  const activeId = useWorkspaceStore((s) => s.activeId)
  // Track the server-wide successful image count without subscribing to request details.
  const completedCount = useRequestStore((s) => s.requestProgress.succeeded)
  const galleryView = useRequestStore((s) => s.galleryView)
  const setGalleryView = useRequestStore((s) => s.setGalleryView)
  const setGalleryEntries = useRequestStore((s) => s.setGalleryEntries)
  const navigateGallery = useRequestStore((s) => s.navigateGallery)
  const favorites = useLibraryStore((state) => state.favorites)
  const initializeLibrary = useLibraryStore((state) => state.initialize)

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
      void initializeLibrary()
    }, 0)
    return () => window.clearTimeout(timer)
  }, [completedCount, initializeLibrary, loadEntries])

  /** Determine which filename is currently "selected" for highlighting. */
  const selectedFilename = galleryView?.workspaceId === activeId ? galleryView.filename : null
  const favoriteKeys = new Set(favorites.map((favorite) => (
    imageLibraryKey(favorite.workspaceId, favorite.filename)
  )))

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
  }, [entries.length, navigateGallery])

  return (
    <>
      {loadError && <p className={styles.loadError} role="alert" aria-live="polite">{loadError}</p>}
      <div className={styles.wrapper}>
        {entries.length > 0 ? (
          <div className={styles.grid} ref={gridRef}>
            {entries.map((entry) => {
              const thumbUrl = getThumbUrl(entry.workspaceId, entry.filename)
              const isSelected = selectedFilename === entry.filename
              const isFavorite = favoriteKeys.has(imageLibraryKey(entry.workspaceId, entry.filename))

              return (
                <button
                  key={entry.filename}
                  data-filename={entry.filename}
                  className={`${styles.thumb} ${isSelected ? styles.thumbSelected : ''}`}
                  onClick={() => {
                    setGalleryEntries(entries.map(entryToGalleryView))
                    setGalleryView(entryToGalleryView(entry))
                  }}
                  title={entry.prompt}
                >
                  <img
                    src={thumbUrl}
                    alt={entry.prompt}
                    className={styles.thumbImg}
                    loading="lazy"
                    onError={() => setLoadError(`Failed to load ${entry.filename}`)}
                  />
                  {isFavorite && (
                    <span className={styles.favoriteMark} title="Favorite">
                      <Star size={11} fill="currentColor" aria-hidden="true" />
                    </span>
                  )}
                </button>
              )
            })}
          </div>
        ) : (
          <p className={styles.empty}>{loading ? 'Loading...' : 'No images yet'}</p>
        )}
        <button
          className={styles.expandBtn}
          onClick={() => setPopupOpen(true)}
          title="Open Library"
          aria-label="Open Library"
        >
          <Maximize2 size={16} aria-hidden="true" />
        </button>
      </div>
      {popupOpen && createPortal(
        <LibraryPopup onClose={() => setPopupOpen(false)} />,
        document.body,
      )}
    </>
  )
}
