import { useState, useEffect, useCallback } from 'react'
import { useWorkspaceStore } from '../../stores/useWorkspaceStore.ts'
import { useRequestStore } from '../../stores/useRequestStore.ts'
import { apiLoadHistory, getImageUrl, type HistoryEntry } from '../../api/client.ts'
import styles from './Gallery.module.css'

/**
 * Gallery section showing all generated images in the current workspace.
 * Loads from the server history API and displays as a horizontal-scrolling
 * thumbnail grid. Clicking a thumbnail shows the full image in the canvas.
 */
export function Gallery() {
  const activeId = useWorkspaceStore((s) => s.activeId)
  const requests = useRequestStore((s) => s.requests)
  const selectRequest = useRequestStore((s) => s.selectRequest)
  const selectedId = useRequestStore((s) => s.selectedId)

  const [entries, setEntries] = useState<HistoryEntry[]>([])
  const [loading, setLoading] = useState(false)

  // Track which request was last selected in the gallery
  // (gallery entries map to history, not request store items)
  const [selectedFilename, setSelectedFilename] = useState<string | null>(null)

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
   * - No request is currently selected, OR
   * - The selected request has no displayable images (e.g. after reload)
   */
  const autoSelectLatest = useCallback((data: HistoryEntry[]) => {
    if (data.length === 0) return

    const { selectedId: selId, requests: reqs } = useRequestStore.getState()
    const selReq = selId ? reqs.find((r) => r.id === selId) : null

    // Already viewing a valid image — don't override
    if (selReq?.status === 'completed' && selReq.images.length > 0) {
      const hasDisplayable = selReq.images.some((img) => img.image || img.filename)
      if (hasDisplayable) return
    }

    // Select the most recent gallery entry
    handleSelect(data[0])
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Reload when workspace changes
  useEffect(() => {
    void loadEntries().then(autoSelectLatest)
  }, [loadEntries, autoSelectLatest])

  // Reload when a request completes (new images to show)
  const completedCount = requests.filter((r) => r.status === 'completed').length
  useEffect(() => {
    void loadEntries()
  }, [completedCount, loadEntries])

  /** Handle thumbnail click — select corresponding request or show via gallery. */
  const handleSelect = (entry: HistoryEntry) => {
    setSelectedFilename(entry.filename)

    // Try to find a matching request in the store (current session)
    const match = requests.find((r) =>
      r.status === 'completed' &&
      r.images.some((img) => img.filename === entry.filename),
    )
    if (match) {
      selectRequest(match.id)
      return
    }

    // No matching request — inject a synthetic "gallery" request so
    // ImageCanvas can display it with full metadata.
    useRequestStore.setState((s) => {
      const galleryId = `gallery_${entry.filename}`
      // Don't add duplicates
      if (s.requests.some((r) => r.id === galleryId)) {
        return { selectedId: galleryId }
      }
      const item = {
        id: galleryId,
        seq: 0,
        prompt: entry.userPrompt || entry.prompt,
        status: 'completed' as const,
        retryCount: 0,
        images: [{
          image: '', // base64 not available — will use history URL
          filename: entry.filename,
          revisedPrompt: entry.revisedPrompt,
          usage: null,
        }],
        requestedCount: 1,
        error: null,
        createdAt: entry.createdAt,
        workspaceId: entry.workspaceId,
        params: {
          quality: entry.quality,
          size: entry.size,
          mode: (entry.mode === 'direct' ? 'direct' : 'auto') as 'auto' | 'direct',
          model: entry.model,
          background: entry.background ?? undefined,
        },
        jobId: null,
        submitStartedAt: null,
      }
      return {
        requests: [...s.requests, item],
        selectedId: galleryId,
      }
    })
  }

  if (loading && entries.length === 0) {
    return <p className={styles.empty}>Loading...</p>
  }

  if (entries.length === 0) {
    return <p className={styles.empty}>No images yet</p>
  }

  return (
    <div className={styles.grid}>
      {entries.map((entry) => {
        const thumbUrl = getImageUrl(entry.workspaceId, entry.filename)
        const isSelected = selectedFilename === entry.filename ||
          requests.find((r) => r.id === selectedId)?.images.some(
            (img) => img.filename === entry.filename,
          )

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
  )
}
