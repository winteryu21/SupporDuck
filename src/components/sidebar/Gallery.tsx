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
  type LibrarySort,
} from '../../api/client.ts'
import { LibraryPopup, type LibraryImageSelection } from './LibraryPopup.tsx'
import { librarySummaryToGalleryView } from './gallery-view.ts'
import styles from './Gallery.module.css'

const PAGE_SIZE = 100
const PREFETCH_DISTANCE = 20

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
  const navigationEntries = useRequestStore((s) => s.galleryEntries)
  const galleryNavigationSource = useRequestStore((s) => s.galleryNavigationSource)
  const favorites = useLibraryStore((state) => state.favorites)
  const initializeLibrary = useLibraryStore((state) => state.initialize)
  const imageRevision = useLibraryStore((state) => state.imageRevision)

  const [entries, setEntries] = useState<LibraryImageSummary[]>([])
  const [loading, setLoading] = useState(false)
  const [indexing, setIndexing] = useState(false)
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [navigationCursor, setNavigationCursor] = useState<string | null>(null)
  const [navigationQuery, setNavigationQuery] = useState('')
  const [navigationSort, setNavigationSort] = useState<LibrarySort>('newest')
  const [navigationAllWorkspaces, setNavigationAllWorkspaces] = useState(false)
  const [navigationTagIds, setNavigationTagIds] = useState<string[]>([])
  const [navigationCollectionIds, setNavigationCollectionIds] = useState<string[]>([])
  const [navigationUntagged, setNavigationUntagged] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [popupOpen, setPopupOpen] = useState(false)
  const gridRef = useRef<HTMLDivElement>(null)
  const entriesRef = useRef<LibraryImageSummary[]>([])
  const loadEpochRef = useRef(0)
  const navigationEpochRef = useRef(0)
  const navigationCursorRef = useRef<string | null>(null)
  const pageLoadingRef = useRef(false)

  /** Load the recent compact Library page for the active workspace. */
  const loadEntries = useCallback(async () => {
    const epoch = ++loadEpochRef.current
    setLoading(true)
    setLoadError(null)
    try {
      const data = await apiLoadLibraryImages({
        workspaceId: activeId,
        limit: PAGE_SIZE,
        sort: 'newest',
      })
      if (epoch !== loadEpochRef.current) return []
      entriesRef.current = data.entries
      setEntries(data.entries)
      setNextCursor(data.nextCursor)
      setIndexing(data.index.status === 'indexing')
      const requestState = useRequestStore.getState()
      if (
        requestState.galleryNavigationSource === 'sidebar-library' &&
        requestState.galleryView?.workspaceId === activeId &&
        navigationCursorRef.current === null &&
        data.nextCursor &&
        requestState.galleryEntries.length <= PAGE_SIZE
      ) {
        navigationCursorRef.current = data.nextCursor
        setNavigationCursor(data.nextCursor)
      }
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

  /** Extend the active Library navigation session before it reaches its loaded edge. */
  const loadMoreEntries = useCallback(async () => {
    if (!navigationCursor || pageLoadingRef.current) return
    const cursor = navigationCursor
    const epoch = navigationEpochRef.current
    pageLoadingRef.current = true
    try {
      const page = await apiLoadLibraryImages({
        workspaceId: activeId,
        allWorkspaces: navigationAllWorkspaces,
        cursor,
        limit: PAGE_SIZE,
        sort: navigationSort,
        query: navigationQuery,
        tagIds: navigationTagIds,
        collectionIds: navigationCollectionIds,
        untagged: navigationUntagged,
      })
      if (epoch !== navigationEpochRef.current) return
      setLoadError(null)
      const requestState = useRequestStore.getState()
      const source = requestState.galleryNavigationSource
      if (source === 'sidebar-library' || source === 'library-popup') {
        const navigationKeys = new Set(requestState.galleryEntries.map((entry) => (
          imageLibraryKey(entry.workspaceId, entry.filename)
        )))
        const nextNavigationEntries = [
          ...requestState.galleryEntries,
          ...page.entries
            .filter((entry) => !navigationKeys.has(imageLibraryKey(entry.workspaceId, entry.filename)))
            .map(librarySummaryToGalleryView),
        ]
        setGalleryEntries(nextNavigationEntries, source)
        navigationCursorRef.current = page.nextCursor
        setNavigationCursor(page.nextCursor)
        if (source === 'sidebar-library') {
          const currentEntries = entriesRef.current
          const keys = new Set(currentEntries.map((entry) => (
            imageLibraryKey(entry.workspaceId, entry.filename)
          )))
          const mergedEntries = [
            ...currentEntries,
            ...page.entries.filter((entry) => (
              !keys.has(imageLibraryKey(entry.workspaceId, entry.filename))
            )),
          ]
          entriesRef.current = mergedEntries
          setEntries(mergedEntries)
          setNextCursor(page.nextCursor)
          setIndexing(page.index.status === 'indexing')
        }
      }
    } catch (error) {
      if (epoch !== navigationEpochRef.current) return
      console.warn('[gallery] Failed to load the next Library page:', error)
      setLoadError(error instanceof Error ? error.message : 'Failed to load older images')
    } finally {
      if (epoch === navigationEpochRef.current) pageLoadingRef.current = false
    }
  }, [
    activeId,
    navigationCursor,
    navigationAllWorkspaces,
    navigationCollectionIds,
    navigationQuery,
    navigationSort,
    navigationTagIds,
    navigationUntagged,
    setGalleryEntries,
  ])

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

  useEffect(() => {
    if (
      (galleryNavigationSource !== 'sidebar-library' &&
        galleryNavigationSource !== 'library-popup') ||
      !galleryView ||
      (!navigationAllWorkspaces && galleryView.workspaceId !== activeId) ||
      !navigationCursor
    ) return
    const selectedIndex = navigationEntries.findIndex((entry) => (
      entry.filename === galleryView.filename && entry.workspaceId === galleryView.workspaceId
    ))
    if (selectedIndex < navigationEntries.length - PREFETCH_DISTANCE) return
    const timer = window.setTimeout(() => { void loadMoreEntries() }, 0)
    return () => window.clearTimeout(timer)
  }, [
    activeId,
    galleryNavigationSource,
    galleryView,
    loadMoreEntries,
    navigationAllWorkspaces,
    navigationCursor,
    navigationEntries,
  ])

  const galleryEntries = useMemo(
    () => entries.map(librarySummaryToGalleryView),
    [entries],
  )

  /** Determine which filename is currently "selected" for highlighting. */
  const selectedFilename = galleryView?.workspaceId === activeId ? galleryView.filename : null
  const favoriteKeys = new Set(favorites.map((favorite) => (
    imageLibraryKey(favorite.workspaceId, favorite.filename)
  )))

  const handleLibraryPopupSelect = useCallback((selection: LibraryImageSelection) => {
    navigationEpochRef.current += 1
    pageLoadingRef.current = false
    navigationCursorRef.current = selection.nextCursor
    setNavigationCursor(selection.nextCursor)
    setNavigationQuery(selection.query)
    setNavigationSort(selection.sort)
    setNavigationAllWorkspaces(selection.allWorkspaces)
    setNavigationTagIds(selection.tagIds)
    setNavigationCollectionIds(selection.collectionIds)
    setNavigationUntagged(selection.untagged)
    setGalleryEntries(selection.entries, 'library-popup')
    setGalleryView(selection.view)
  }, [setGalleryEntries, setGalleryView])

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
                    navigationEpochRef.current += 1
                    pageLoadingRef.current = false
                    setGalleryEntries(galleryEntries, 'sidebar-library')
                    navigationCursorRef.current = nextCursor
                    setNavigationCursor(nextCursor)
                    setNavigationQuery('')
                    setNavigationSort('newest')
                    setNavigationAllWorkspaces(false)
                    setNavigationTagIds([])
                    setNavigationCollectionIds([])
                    setNavigationUntagged(false)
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
        <LibraryPopup
          onClose={() => setPopupOpen(false)}
          onSelectImage={handleLibraryPopupSelect}
        />,
        document.body,
      )}
    </>
  )
}
