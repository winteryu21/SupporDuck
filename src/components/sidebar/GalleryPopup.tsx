import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { useWorkspaceStore } from '../../stores/useWorkspaceStore.ts'
import { useRequestStore, type GalleryView } from '../../stores/useRequestStore.ts'
import { apiLoadHistory, getThumbUrl, type HistoryEntry } from '../../api/client.ts'
import styles from './GalleryPopup.module.css'

type SortMode = 'newest' | 'oldest'

const COLS = 6
const GAP = 12  // --space-3
const BUFFER_ROWS = 3  // extra rows above/below viewport

/**
 * Full-screen gallery popup with virtual-scrolling grid.
 * Only renders rows visible in the viewport + a small buffer,
 * keeping DOM node count constant regardless of total items.
 */
export function GalleryPopup({ onClose }: { onClose: () => void }) {
  const activeId = useWorkspaceStore((s) => s.activeId)
  const galleryView = useRequestStore((s) => s.galleryView)
  const setGalleryView = useRequestStore((s) => s.setGalleryView)

  const [entries, setEntries] = useState<HistoryEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState<SortMode>('newest')

  // Virtual scroll state
  const scrollRef = useRef<HTMLDivElement>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [containerHeight, setContainerHeight] = useState(0)
  const [itemSize, setItemSize] = useState(0) // item height (square) including gap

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
    const timer = window.setTimeout(() => { void loadEntries() }, 0)
    return () => window.clearTimeout(timer)
  }, [loadEntries])

  // ESC to close
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [onClose])

  // Measure container and compute item size
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return

    const measure = () => {
      const w = el.clientWidth
      const h = el.clientHeight
      // item width = (container - padding*2 - gaps) / cols
      // padding: var(--space-5) = 20px each side
      const contentWidth = w - 40
      const cellWidth = (contentWidth - GAP * (COLS - 1)) / COLS
      setItemSize(cellWidth + GAP) // row height = cell height + gap
      setContainerHeight(h)
    }

    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // Track scroll position
  const handleScroll = useCallback(() => {
    if (scrollRef.current) {
      setScrollTop(scrollRef.current.scrollTop)
    }
  }, [])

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

  // Virtual scroll calculations
  const totalRows = Math.ceil(filteredEntries.length / COLS)
  const totalHeight = itemSize > 0 ? totalRows * itemSize - GAP : 0 // subtract last gap

  const startRow = itemSize > 0
    ? Math.max(0, Math.floor(scrollTop / itemSize) - BUFFER_ROWS)
    : 0
  const endRow = itemSize > 0
    ? Math.min(totalRows, Math.ceil((scrollTop + containerHeight) / itemSize) + BUFFER_ROWS)
    : 0

  // Slice only the visible entries
  const visibleEntries = useMemo(() => {
    const startIdx = startRow * COLS
    const endIdx = endRow * COLS
    return filteredEntries.slice(startIdx, endIdx)
  }, [filteredEntries, startRow, endRow])

  const topOffset = startRow * itemSize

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

        {/* ── Virtual Grid ── */}
        <div
          className={styles.gridContainer}
          ref={scrollRef}
          onScroll={handleScroll}
        >
          {loading && entries.length === 0 && (
            <p className={styles.empty}>Loading...</p>
          )}
          {!loading && filteredEntries.length === 0 && (
            <p className={styles.empty}>
              {search ? 'No matching images' : 'No images yet'}
            </p>
          )}
          {filteredEntries.length > 0 && (
            <div style={{ height: totalHeight, position: 'relative' }}>
              <div
                className={styles.grid}
                style={{
                  position: 'absolute',
                  top: topOffset,
                  left: 0,
                  right: 0,
                }}
              >
                {visibleEntries.map((entry) => (
                  <GalleryItem
                    key={entry.filename}
                    entry={entry}
                    isSelected={selectedFilename === entry.filename}
                    onSelect={() => handleSelect(entry)}
                  />
                ))}
              </div>
            </div>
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
  const thumbUrl = getThumbUrl(entry.workspaceId, entry.filename)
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
