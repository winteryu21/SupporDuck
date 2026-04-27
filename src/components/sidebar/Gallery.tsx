import { useState, useEffect, useCallback } from 'react'
import { createPortal } from 'react-dom'
import { useWorkspaceStore } from '../../stores/useWorkspaceStore.ts'
import { useRequestStore, type GalleryView } from '../../stores/useRequestStore.ts'
import { apiLoadHistory, getImageUrl, type HistoryEntry } from '../../api/client.ts'
import { GalleryPopup } from './GalleryPopup.tsx'
import styles from './Gallery.module.css'

/**
 * Gallery section showing all generated images in the current workspace.
 * Loads from the server history API and displays as a horizontal-scrolling
 * thumbnail grid. Clicking a thumbnail shows the full image in the canvas.
 *
 * Uses `setGalleryView` instead of injecting synthetic requests.
 */
export function Gallery() {
  const activeId = useWorkspaceStore((s) => s.activeId)
  const requests = useRequestStore((s) => s.requests)
  const selectedId = useRequestStore((s) => s.selectedId)
  const galleryView = useRequestStore((s) => s.galleryView)
  const setGalleryView = useRequestStore((s) => s.setGalleryView)

  const [entries, setEntries] = useState<HistoryEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [popupOpen, setPopupOpen] = useState(false)

  /** Load history entries for the active workspace. */
  const loadEntries = useCallback(async () => {
    setLoading(true)
    try {
      const data = await apiLoadHistory(activeId)
      setEntries(data)
      return data
    } catch (e) {
      console.warn('[gallery] Failed to load history:', e)
      return []
    } finally {
      setLoading(false)
    }
  }, [activeId])

  /**
   * Auto-select the most recent image when:
   * - No request is currently selected AND no gallery view active
   */
  const autoSelectLatest = useCallback((data: HistoryEntry[]) => {
    if (data.length === 0) return

    const { selectedId: selId, galleryView: gv } = useRequestStore.getState()

    // Already viewing something — don't override
    if (selId || gv) return

    // Select the most recent gallery entry
    selectEntryAsGalleryView(data[0])
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  /** Convert a HistoryEntry to a GalleryView and set it. */
  const selectEntryAsGalleryView = (entry: HistoryEntry) => {
    const view: GalleryView = {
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
    setGalleryView(view)
  }

  /** Handle thumbnail click — always use gallery view. */
  const handleSelect = (entry: HistoryEntry) => {
    selectEntryAsGalleryView(entry)
  }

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
    // Gallery view active
    if (galleryView) return galleryView.filename

    // Selected request — find its first image filename
    if (selectedId) {
      const req = requests.find((r) => r.id === selectedId)
      if (req?.images[0]?.filename) return req.images[0].filename
    }
    return null
  }

  const selectedFilename = getSelectedFilename()

  if (loading && entries.length === 0) {
    return <p className={styles.empty}>Loading...</p>
  }

  if (entries.length === 0) {
    return <p className={styles.empty}>No images yet</p>
  }

  return (
    <>
      <div className={styles.wrapper}>
        <div className={styles.grid}>
          {entries.map((entry) => {
            const thumbUrl = getImageUrl(entry.workspaceId, entry.filename)
            const isSelected = selectedFilename === entry.filename

            return (
              <button
                key={entry.filename}
                className={`${styles.thumb} ${isSelected ? styles.thumbSelected : ''}`}
                onClick={() => handleSelect(entry)}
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
