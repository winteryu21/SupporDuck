import { useState, useEffect, useCallback, useMemo } from 'react'
import { useWorkspaceStore } from '../../stores/useWorkspaceStore.ts'
import { useRequestStore, type GalleryView } from '../../stores/useRequestStore.ts'
import { apiLoadHistory, getImageUrl, type HistoryEntry } from '../../api/client.ts'
import styles from './GalleryPopup.module.css'

type SortMode = 'newest' | 'oldest'
const PAGE_SIZE = 30

/**
 * Full-screen gallery popup with vertical-scrolling grid.
 * Features:
 * - Search by prompt text
 * - Sort by newest/oldest
 * - Hover: inner shadow + border + prompt/resolution overlay
 * - Selected item: accent border + "선택됨" badge
 * - ESC to close
 */
export function GalleryPopup({ onClose }: { onClose: () => void }) {
  const activeId = useWorkspaceStore((s) => s.activeId)
  const galleryView = useRequestStore((s) => s.galleryView)
  const setGalleryView = useRequestStore((s) => s.setGalleryView)

  const [entries, setEntries] = useState<HistoryEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState<SortMode>('newest')

  /** Load history entries. */
  const loadEntries = useCallback(async () => {
    setLoading(true)
    try {
      const data = await apiLoadHistory(activeId)
      setEntries(data)
    } catch (e) {
      console.warn('[gallery-popup] Failed to load:', e)
    } finally {
      setLoading(false)
    }
  }, [activeId])

  useEffect(() => {
    void loadEntries()
  }, [loadEntries])

  // ESC to close
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [onClose])

  /** Filtered + sorted entries. */
  const filteredEntries = useMemo(() => {
    let result = entries
    if (search.trim()) {
      const q = search.trim().toLowerCase()
      result = result.filter((e) =>
        e.prompt.toLowerCase().includes(q) ||
        e.userPrompt.toLowerCase().includes(q) ||
        (e.revisedPrompt?.toLowerCase().includes(q) ?? false),
      )
    }
    if (sort === 'oldest') {
      result = [...result].reverse()
    }
    return result
  }, [entries, search, sort])

  /** Handle image click — select and close. */
  const handleSelect = (entry: HistoryEntry) => {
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
    onClose()
  }

  // Incremental rendering — show PAGE_SIZE items at a time
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE)

  // Reset visible count when filter/sort changes
  useEffect(() => {
    setVisibleCount(PAGE_SIZE)
  }, [search, sort])

  // Callback ref for the sentinel — observe once, load more on intersect.
  // Using a callback ref avoids useEffect re-runs and is more efficient.
  const sentinelCallback = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) return
      const observer = new IntersectionObserver(
        ([entry]) => {
          if (entry?.isIntersecting) {
            observer.disconnect()
            setVisibleCount((prev) => prev + PAGE_SIZE)
          }
        },
        { rootMargin: '400px' },
      )
      observer.observe(node)
    },
    [], // stable ref — PAGE_SIZE is a constant
  )

  const visibleEntries = useMemo(
    () => filteredEntries.slice(0, visibleCount),
    [filteredEntries, visibleCount],
  )

  const selectedFilename = galleryView?.filename ?? null

  return (
    <div className={styles.overlay} onClick={onClose}>
      <div className={styles.popup} onClick={(e) => e.stopPropagation()}>
        {/* ── Header ── */}
        <div className={styles.header}>
          <div className={styles.headerLeft}>
            <h2 className={styles.title}>갤러리</h2>
            <span className={styles.count}>{filteredEntries.length} images</span>
          </div>
          <div className={styles.headerRight}>
            <div className={styles.searchBox}>
              <span className={styles.searchIcon}>🔍</span>
              <input
                className={styles.searchInput}
                type="text"
                placeholder="Search prompts..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <select
              className={styles.sortSelect}
              value={sort}
              onChange={(e) => setSort(e.target.value as SortMode)}
            >
              <option value="newest">최신순</option>
              <option value="oldest">오래된순</option>
            </select>
            <button className={styles.closeBtn} onClick={onClose} aria-label="Close">
              ✕
            </button>
          </div>
        </div>

        {/* ── Grid ── */}
        <div className={styles.gridContainer}>
          {loading && entries.length === 0 && (
            <p className={styles.empty}>Loading...</p>
          )}
          {!loading && filteredEntries.length === 0 && (
            <p className={styles.empty}>
              {search ? 'No matching images' : 'No images yet'}
            </p>
          )}
          <div className={styles.grid}>
            {visibleEntries.map((entry) => (
              <GalleryItem
                key={entry.filename}
                entry={entry}
                isSelected={selectedFilename === entry.filename}
                onSelect={() => handleSelect(entry)}
              />
            ))}
          </div>
          {/* Sentinel for infinite scroll */}
          {visibleCount < filteredEntries.length && (
            <div ref={sentinelCallback} style={{ height: 1 }} />
          )}
        </div>

        {/* ── Footer ── */}
        <div className={styles.footer}>
          <span className={styles.footerTip}>
            Tip: 이미지를 클릭하면 메인 뷰어에서 확인할 수 있습니다
          </span>
          <span className={styles.footerEsc}>
            ESC 키를 눌러 닫기
          </span>
        </div>
      </div>
    </div>
  )
}

/**
 * Single gallery grid item with hover overlay.
 */
function GalleryItem({
  entry,
  isSelected,
  onSelect,
}: {
  entry: HistoryEntry
  isSelected: boolean
  onSelect: () => void
}) {
  const thumbUrl = getImageUrl(entry.workspaceId, entry.filename)
  const promptText = entry.userPrompt || entry.prompt
  const resolution = entry.size || 'auto'

  return (
    <button
      className={`${styles.item} ${isSelected ? styles.itemSelected : ''}`}
      onClick={onSelect}
    >
      <img
        src={thumbUrl}
        alt={promptText}
        className={styles.itemImg}
        loading="lazy"
        decoding="async"
      />
      {/* Selected badge */}
      {isSelected && (
        <span className={styles.selectedBadge}>선택됨</span>
      )}
      {/* Hover overlay: prompt + resolution */}
      <div className={styles.itemOverlay}>
        <p className={styles.overlayPrompt}>{promptText}</p>
        <p className={styles.overlayRes}>{resolution}</p>
      </div>
    </button>
  )
}
