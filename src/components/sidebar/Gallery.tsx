import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { createPortal } from 'react-dom'
import { Maximize2, Star } from 'lucide-react'
import { useWorkspaceStore } from '../../stores/useWorkspaceStore.ts'
import { useRequestStore } from '../../stores/useRequestStore.ts'
import { imageLibraryKey, useLibraryStore } from '../../stores/useLibraryStore.ts'
import {
  apiLoadLibraryImages,
  getThumbUrl,
  type LibraryImageSummary,
} from '../../api/client.ts'
import { LibraryPopup } from './LibraryPopup.tsx'
import { librarySummaryToGalleryView } from './gallery-view.ts'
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
  const imageRevision = useLibraryStore((state) => state.imageRevision)

  const [entries, setEntries] = useState<LibraryImageSummary[]>([])
  const [loading, setLoading] = useState(false)
  const [indexing, setIndexing] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [popupOpen, setPopupOpen] = useState(false)
  const gridRef = useRef<HTMLDivElement>(null)
  const loadEpochRef = useRef(0)

  /** Load the recent compact Library page for the active workspace. */
  const loadEntries = useCallback(async () => {
    const epoch = ++loadEpochRef.current
    setLoading(true)
    setLoadError(null)
    try {
      const data = await apiLoadLibraryImages({
        workspaceId: activeId,
        limit: 100,
        sort: 'newest',
      })
      if (epoch !== loadEpochRef.current) return []
      setEntries(data.entries)
      setIndexing(data.index.status === 'indexing')
      return data.entries
    } catch (e) {
      if (epoch !== loadEpochRef.current) return []
      console.warn('[gallery] Failed to load Library:', e)
      setLoadError(e instanceof Error ? e.message : 'Failed to load gallery')
      return []
    } finally {
      if (epoch === loadEpochRef.current) setLoading(false)
    }
  }, [activeId])

  // Reload when the workspace changes or a request completes.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadEntries()
      void initializeLibrary()
    }, 0)
    return () => window.clearTimeout(timer)
  }, [completedCount, imageRevision, initializeLibrary, loadEntries])

  useEffect(() => {
    if (!indexing) return
    const timer = window.setTimeout(() => { void loadEntries() }, 750)
    return () => window.clearTimeout(timer)
  }, [indexing, loadEntries])

  const galleryEntries = useMemo(
    () => entries.map(librarySummaryToGalleryView),
    [entries],
  )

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
                    setGalleryEntries(galleryEntries)
                    setGalleryView(librarySummaryToGalleryView(entry))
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
