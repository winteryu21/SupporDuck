import { useState, useEffect, useCallback, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useWorkspaceStore } from '../../stores/useWorkspaceStore.ts'
import { useRequestStore, type GalleryView } from '../../stores/useRequestStore.ts'
import { apiLoadHistory, getImageUrl, type HistoryEntry } from '../../api/client.ts'
import { GalleryPopup } from './GalleryPopup.tsx'
import styles from './Gallery.module.css'

/**
 * Convert a HistoryEntry to a GalleryView.
 */
function entryToView(entry: HistoryEntry): GalleryView {
  return {
    filename: entry.filename,
    workspaceId: entry.workspaceId,
    prompt: entry.userPrompt || entry.prompt,
    revisedPrompt: entry.revisedPrompt,
    createdAt: entry.createdAt,
    params: {
      quality: entry.quality,
      size: entry.size,
      mode: (entry.mode === 'direct' ? 'direct' : 'auto') as 'auto' | 'direct',
      model: entry.model,
      background: entry.background ?? undefined,
    },
  }
}

/**
 * Gallery section showing all generated images in the current workspace.
 * Horizontal-scrolling thumbnail strip with auto-scroll to selection
 * and wheel navigation.
 */
export function Gallery() {
  const activeId = useWorkspaceStore((s) => s.activeId)
  const requests = useRequestStore((s) => s.requests)
  const selectedId = useRequestStore((s) => s.selectedId)
  const galleryView = useRequestStore((s) => s.galleryView)
  const setGalleryView = useRequestStore((s) => s.setGalleryView)
  const setGalleryEntries = useRequestStore((s) => s.setGalleryEntries)
  const navigateGallery = useRequestStore((s) => s.navigateGallery)

  const [entries, setEntries] = useState<HistoryEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [popupOpen, setPopupOpen] = useState(false)
  const gridRef = useRef<HTMLDivElement>(null)

  /** Load history entries for the active workspace. */
  const loadEntries = useCallback(async () => {
    setLoading(true)
    try {
      const data = await apiLoadHistory(activeId)
      setEntries(data)
      // Store as GalleryView[] for navigation
      const views = data.map(entryToView)
      setGalleryEntries(views)
      return data
    } catch (e) {
      console.warn('[gallery] Failed to load history:', e)
      return []
    } finally {
      setLoading(false)
    }
  }, [activeId, setGalleryEntries])

  /**
   * Auto-select the most recent image when nothing is selected.
   */
  const autoSelectLatest = useCallback((data: HistoryEntry[]) => {
    if (data.length === 0) return
    const { selectedId: selId, galleryView: gv } = useRequestStore.getState()
    if (selId || gv) return
    setGalleryView(entryToView(data[0]))
  }, [setGalleryView])

  // Reload when workspace changes
  useEffect(() => {
    void loadEntries().then(autoSelectLatest)
  }, [loadEntries, autoSelectLatest])

  // Reload when a request completes (new images to show)
  const completedCount = requests.filter((r) => r.status === 'completed').length
  useEffect(() => {
    void loadEntries()
  }, [completedCount, loadEntries])

  /** Determine which filename is currently "selected" for highlighting. */
  const getSelectedFilename = (): string | null => {
    if (galleryView) return galleryView.filename
    if (selectedId) {
      const req = requests.find((r) => r.id === selectedId)
      if (req?.images[0]?.filename) return req.images[0].filename
    }
    return null
  }

  const selectedFilename = getSelectedFilename()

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

  if (entries.length === 0) {
    return <p className={styles.empty}>No images yet</p>
  }

  return (
    <>
      <div className={styles.wrapper}>
        <div className={styles.grid} ref={gridRef}>
          {entries.map((entry) => {
            const thumbUrl = getImageUrl(entry.workspaceId, entry.filename)
            const isSelected = selectedFilename === entry.filename

            return (
              <button
                key={entry.filename}
                data-filename={entry.filename}
                className={`${styles.thumb} ${isSelected ? styles.thumbSelected : ''}`}
                onClick={() => setGalleryView(entryToView(entry))}
                title={entry.prompt}
              >
                <img
                  src={thumbUrl}
                  alt={entry.prompt}
                  className={styles.thumbImg}
                  loading="lazy"
                />
              </button>
            )
          })}
        </div>
        <button
          className={styles.expandBtn}
          onClick={() => setPopupOpen(true)}
          title="전체 갤러리 보기"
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
