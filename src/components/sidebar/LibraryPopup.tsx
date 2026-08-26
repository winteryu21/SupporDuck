import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  BookOpen,
  Check,
  FolderOpen,
  Image as ImageIcon,
  Inbox,
  LoaderCircle,
  Search,
  Star,
  Tags,
  Trash2,
  X,
} from 'lucide-react'
import { useWorkspaceStore } from '../../stores/useWorkspaceStore.ts'
import {
  restoreComposer,
  useRequestStore,
  type GalleryView,
} from '../../stores/useRequestStore.ts'
import { imageLibraryKey, useLibraryStore } from '../../stores/useLibraryStore.ts'
import { recipeToComposerRestore } from '../../shared/recipes.ts'
import type { LibraryIndexState, LibrarySort, PromptRecipe } from '../../shared/contracts.ts'
import { OrganizationDialog } from '../common/OrganizationDialog.tsx'
import {
  apiLoadLibraryImages,
  getThumbUrl,
  type HistoryEntry,
  type LibraryImageSummary,
} from '../../api/client.ts'
import { entryToGalleryView, librarySummaryToGalleryView } from './gallery-view.ts'
import styles from './LibraryPopup.module.css'

type SortMode = 'newest' | 'oldest'
type LibraryTab = 'all' | 'favorites' | 'recipes'

const GAP = 12
const BUFFER_ROWS = 3
const PAGE_SIZE = 120

type LibraryListEntry = {
  filename: string
  workspaceId: string | null
  prompt: string
  resolution: string
  tagIds: string[]
  collectionIds: string[]
  view: GalleryView
}

export type LibraryImageSelection = {
  view: GalleryView
  entries: GalleryView[]
  nextCursor: string | null
  query: string
  sort: LibrarySort
  allWorkspaces: boolean
  tagIds: string[]
  collectionIds: string[]
  untagged: boolean
}

function summaryToListEntry(entry: LibraryImageSummary): LibraryListEntry {
  return {
    filename: entry.filename,
    workspaceId: entry.workspaceId,
    prompt: entry.prompt,
    resolution: entry.requestedSize,
    tagIds: entry.tagIds,
    collectionIds: entry.collectionIds,
    view: librarySummaryToGalleryView(entry),
  }
}

function historyToListEntry(entry: HistoryEntry): LibraryListEntry {
  return {
    filename: entry.filename,
    workspaceId: entry.workspaceId,
    prompt: entry.userPrompt || entry.prompt,
    resolution: entry.request?.size ?? entry.requested?.size ?? entry.size ?? 'auto',
    tagIds: [],
    collectionIds: [],
    view: entryToGalleryView(entry),
  }
}

function columnCount(width: number): number {
  if (width < 520) return 2
  if (width < 760) return 3
  if (width < 960) return 4
  return 6
}

function modeLabel(mode: string, customized = false): string {
  const label = mode[0].toUpperCase() + mode.slice(1)
  return mode === 'preserve' && customized ? `${label} · Custom` : label
}

/**
 * Full-screen Library popup with a virtual-scrolling image grid and recipes.
 * Only renders rows visible in the viewport plus a small buffer.
 */
export function LibraryPopup({
  onClose,
  onSelectImage,
}: {
  onClose: () => void
  onSelectImage: (selection: LibraryImageSelection) => void
}) {
  const activeId = useWorkspaceStore((state) => state.activeId)
  const activeWorkspace = useWorkspaceStore((state) => (
    activeId ? state.workspaces.find((workspace) => workspace.id === activeId) : null
  ))
  const galleryView = useRequestStore((state) => state.galleryView)
  const showNotice = useRequestStore((state) => state.showNotice)
  const favorites = useLibraryStore((state) => state.favorites)
  const recipes = useLibraryStore((state) => state.recipes)
  const tags = useLibraryStore((state) => state.tags)
  const collections = useLibraryStore((state) => state.collections)
  const imageRevision = useLibraryStore((state) => state.imageRevision)
  const libraryLoading = useLibraryStore((state) => state.loading)
  const libraryError = useLibraryStore((state) => state.error)
  const pendingFavorites = useLibraryStore((state) => state.pendingFavorites)
  const initializeLibrary = useLibraryStore((state) => state.initialize)
  const refreshOrganization = useLibraryStore((state) => state.refreshOrganization)
  const toggleFavorite = useLibraryStore((state) => state.toggleFavorite)
  const deleteRecipe = useLibraryStore((state) => state.deleteRecipe)
  const updateImageOrganization = useLibraryStore((state) => state.updateImageOrganization)

  const [entries, setEntries] = useState<LibraryImageSummary[]>([])
  const [total, setTotal] = useState(0)
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [indexState, setIndexState] = useState<LibraryIndexState>({
    status: 'indexing',
    indexed: 0,
    total: 0,
  })
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [tab, setTab] = useState<LibraryTab>('all')
  const [search, setSearch] = useState('')
  const [imageQuery, setImageQuery] = useState('')
  const [sort, setSort] = useState<SortMode>('newest')
  const [scope, setScope] = useState<'current' | 'all'>('current')
  const [activeTagId, setActiveTagId] = useState<string | null>(null)
  const [activeCollectionId, setActiveCollectionId] = useState<string | null>(null)
  const [unorganized, setUnorganized] = useState(false)
  const [selectionMode, setSelectionMode] = useState(false)
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set())
  const [organizationOpen, setOrganizationOpen] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [pendingLoad, setPendingLoad] = useState<PromptRecipe | null>(null)
  const [pendingDelete, setPendingDelete] = useState<PromptRecipe | null>(null)
  const [deleting, setDeleting] = useState(false)

  const scrollRef = useRef<HTMLDivElement>(null)
  const loadEpochRef = useRef(0)
  const pageLoadingRef = useRef(false)
  const imageRevisionRef = useRef(imageRevision)
  const [scrollTop, setScrollTop] = useState(0)
  const [containerHeight, setContainerHeight] = useState(0)
  const [cols, setCols] = useState(6)
  const [itemSize, setItemSize] = useState(0)

  useEffect(() => {
    const timer = window.setTimeout(() => setImageQuery(search.trim()), 250)
    return () => window.clearTimeout(timer)
  }, [search])

  /** Load the first compact Library page for the active query. */
  const loadEntries = useCallback(async () => {
    const epoch = ++loadEpochRef.current
    pageLoadingRef.current = false
    setLoading(true)
    setLoadingMore(false)
    setActionError(null)
    try {
      const page = await apiLoadLibraryImages({
        workspaceId: activeId,
        allWorkspaces: scope === 'all',
        limit: PAGE_SIZE,
        sort,
        query: imageQuery,
        tagIds: activeTagId ? [activeTagId] : [],
        collectionIds: activeCollectionId ? [activeCollectionId] : [],
        untagged: unorganized,
      })
      if (epoch !== loadEpochRef.current) return
      setEntries(page.entries)
      setTotal(page.total)
      setNextCursor(page.nextCursor)
      setIndexState(page.index)
    } catch (error) {
      if (epoch !== loadEpochRef.current) return
      console.warn('[library] Failed to load images:', error)
      setActionError(error instanceof Error ? error.message : 'Failed to load gallery')
    } finally {
      if (epoch === loadEpochRef.current) setLoading(false)
    }
  }, [activeCollectionId, activeId, activeTagId, imageQuery, scope, sort, unorganized])

  const loadMoreEntries = useCallback(async () => {
    if (!nextCursor || loading || pageLoadingRef.current) return
    const epoch = loadEpochRef.current
    pageLoadingRef.current = true
    setLoadingMore(true)
    try {
      const page = await apiLoadLibraryImages({
        workspaceId: activeId,
        allWorkspaces: scope === 'all',
        cursor: nextCursor,
        limit: PAGE_SIZE,
        sort,
        query: imageQuery,
        tagIds: activeTagId ? [activeTagId] : [],
        collectionIds: activeCollectionId ? [activeCollectionId] : [],
        untagged: unorganized,
      })
      if (epoch !== loadEpochRef.current) return
      setEntries((current) => {
        const keys = new Set(current.map((entry) => imageLibraryKey(entry.workspaceId, entry.filename)))
        return [...current, ...page.entries.filter((entry) => (
          !keys.has(imageLibraryKey(entry.workspaceId, entry.filename))
        ))]
      })
      setTotal(page.total)
      setNextCursor(page.nextCursor)
      setIndexState(page.index)
    } catch (error) {
      if (epoch !== loadEpochRef.current) return
      console.warn('[library] Failed to load the next page:', error)
      setActionError(error instanceof Error ? error.message : 'Failed to load more images')
    } finally {
      if (epoch === loadEpochRef.current) {
        pageLoadingRef.current = false
        setLoadingMore(false)
      }
    }
  }, [
    activeCollectionId,
    activeId,
    activeTagId,
    imageQuery,
    loading,
    nextCursor,
    scope,
    sort,
    unorganized,
  ])

  useEffect(() => {
    void initializeLibrary()
    void refreshOrganization().catch(() => undefined)
  }, [initializeLibrary, refreshOrganization])

  useEffect(() => {
    if (tab !== 'all') return
    const timer = window.setTimeout(() => { void loadEntries() }, 0)
    return () => window.clearTimeout(timer)
  }, [loadEntries, tab])

  useEffect(() => {
    if (imageRevisionRef.current === imageRevision) return
    imageRevisionRef.current = imageRevision
    if (tab !== 'all') return
    const timer = window.setTimeout(() => { void loadEntries() }, 0)
    return () => window.clearTimeout(timer)
  }, [imageRevision, loadEntries, tab])

  useEffect(() => {
    if (
      tab !== 'all' || loading || indexState.status !== 'indexing' ||
      scrollTop > 8 || entries.length > PAGE_SIZE
    ) return
    const timer = window.setTimeout(() => { void loadEntries() }, 750)
    return () => window.clearTimeout(timer)
  }, [entries.length, indexState.status, loadEntries, loading, scrollTop, tab])

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (organizationOpen) setOrganizationOpen(false)
      else if (pendingLoad) setPendingLoad(null)
      else if (pendingDelete) setPendingDelete(null)
      else if (selectionMode) {
        setSelectionMode(false)
        setSelectedKeys(new Set())
      }
      else onClose()
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [onClose, organizationOpen, pendingDelete, pendingLoad, selectionMode])

  useEffect(() => {
    const element = scrollRef.current
    if (!element) return
    const measure = () => {
      const width = element.clientWidth
      const nextCols = columnCount(width)
      const contentWidth = width - 40
      const cellWidth = (contentWidth - GAP * (nextCols - 1)) / nextCols
      setCols(nextCols)
      setItemSize(cellWidth + GAP)
      setContainerHeight(element.clientHeight)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [tab])

  useEffect(() => {
    if (!scrollRef.current) return
    scrollRef.current.scrollTop = 0
    setScrollTop(0)
  }, [activeCollectionId, activeTagId, scope, search, sort, tab, unorganized])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSelectedKeys(new Set())
      if (tab === 'recipes') setSelectionMode(false)
    }, 0)
    return () => window.clearTimeout(timer)
  }, [activeCollectionId, activeTagId, scope, tab, unorganized])

  const favoriteKeys = useMemo(() => new Set(favorites.map((favorite) => (
    imageLibraryKey(favorite.workspaceId, favorite.filename)
  ))), [favorites])
  const allImageEntries = useMemo(
    () => entries.map(summaryToListEntry),
    [entries],
  )
  const favoriteImageEntries = useMemo(
    () => favorites.map((favorite) => historyToListEntry(favorite.entry)),
    [favorites],
  )

  const filteredEntries = useMemo(() => {
    if (tab !== 'favorites') return allImageEntries
    let result = favoriteImageEntries
    if (search.trim()) {
      const query = search.trim().toLowerCase()
      result = result.filter((entry) =>
        entry.prompt.toLowerCase().includes(query) ||
        (entry.view.revisedPrompt?.toLowerCase().includes(query) ?? false),
      )
    }
    if (sort === 'oldest') result = [...result].reverse()
    return result
  }, [allImageEntries, favoriteImageEntries, search, sort, tab])
  const selectedEntries = useMemo(() => filteredEntries.filter((entry) => (
    selectedKeys.has(imageLibraryKey(entry.workspaceId, entry.filename))
  )), [filteredEntries, selectedKeys])

  const filteredRecipes = useMemo(() => {
    if (!search.trim()) return recipes
    const query = search.trim().toLowerCase()
    return recipes.filter((recipe) => (
      recipe.name.toLowerCase().includes(query) || recipe.prompt.toLowerCase().includes(query)
    ))
  }, [recipes, search])

  const totalRows = Math.ceil(filteredEntries.length / cols)
  const totalHeight = itemSize > 0 ? totalRows * itemSize - GAP : 0
  const startRow = itemSize > 0
    ? Math.max(0, Math.floor(scrollTop / itemSize) - BUFFER_ROWS)
    : 0
  const endRow = itemSize > 0
    ? Math.min(totalRows, Math.ceil((scrollTop + containerHeight) / itemSize) + BUFFER_ROWS)
    : 0
  const visibleEntries = useMemo(() => {
    const startIndex = startRow * cols
    return filteredEntries.slice(startIndex, endRow * cols)
  }, [cols, endRow, filteredEntries, startRow])
  const topOffset = startRow * itemSize

  const handleGridScroll = () => {
    const element = scrollRef.current
    if (!element) return
    setScrollTop(element.scrollTop)
    const preloadDistance = Math.max(itemSize * 3, 320)
    if (
      tab === 'all' && nextCursor &&
      element.scrollTop + element.clientHeight >= element.scrollHeight - preloadDistance
    ) void loadMoreEntries()
  }

  const handleSelect = (entry: LibraryListEntry) => {
    if (selectionMode) {
      const key = imageLibraryKey(entry.workspaceId, entry.filename)
      if (!selectedKeys.has(key) && selectedKeys.size >= 1_000) {
        setActionError('You can organize up to 1,000 images at once')
        return
      }
      setSelectedKeys((current) => {
        const next = new Set(current)
        if (next.has(key)) next.delete(key)
        else next.add(key)
        return next
      })
      return
    }
    onSelectImage({
      view: entry.view,
      entries: filteredEntries.map((candidate) => candidate.view),
      nextCursor: tab === 'all' ? nextCursor : null,
      query: tab === 'all' ? imageQuery : '',
      sort,
      allWorkspaces: tab === 'all' && scope === 'all',
      tagIds: tab === 'all' && activeTagId ? [activeTagId] : [],
      collectionIds: tab === 'all' && activeCollectionId ? [activeCollectionId] : [],
      untagged: tab === 'all' && unorganized,
    })
    onClose()
  }

  const clearImageFilters = () => {
    setActiveTagId(null)
    setActiveCollectionId(null)
    setUnorganized(false)
  }

  const selectLoadedEntries = () => {
    const next = new Set<string>()
    for (const entry of filteredEntries.slice(0, 1_000)) {
      next.add(imageLibraryKey(entry.workspaceId, entry.filename))
    }
    setSelectedKeys(next)
    if (filteredEntries.length > 1_000) {
      setActionError('Selected the first 1,000 loaded images')
    }
  }

  const saveBulkOrganization = async (selection: {
    tagIds: string[]
    collectionIds: string[]
    operation: 'replace' | 'add' | 'remove'
  }) => {
    if (selectedEntries.length === 0 || selection.operation === 'replace') return
    const adding = selection.operation === 'add'
    await updateImageOrganization({
      images: selectedEntries.map((entry) => ({
        workspaceId: entry.workspaceId,
        filename: entry.filename,
      })),
      addTagIds: adding ? selection.tagIds : [],
      removeTagIds: adding ? [] : selection.tagIds,
      addCollectionIds: adding ? selection.collectionIds : [],
      removeCollectionIds: adding ? [] : selection.collectionIds,
    })
    setOrganizationOpen(false)
    setSelectedKeys(new Set())
    setSelectionMode(false)
    showNotice(
      `${adding ? 'Added' : 'Removed'} organization for ${selectedEntries.length} image${selectedEntries.length === 1 ? '' : 's'}`,
      'success',
    )
  }

  const handleToggleFavorite = async (entry: LibraryListEntry) => {
    setActionError(null)
    try {
      const favorited = await toggleFavorite(entry.workspaceId, entry.filename)
      showNotice(favorited ? 'Image added to Favorites' : 'Image removed from Favorites', 'success')
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Failed to update favorite')
    }
  }

  const loadRecipe = (recipe: PromptRecipe) => {
    restoreComposer(activeId, recipeToComposerRestore(recipe), recipe.settings.referenceCount)
    showNotice(
      recipe.settings.referenceCount > 0
        ? `Recipe loaded · reattach ${recipe.settings.referenceCount} reference image${recipe.settings.referenceCount === 1 ? '' : 's'}`
        : 'Recipe loaded into the composer',
      'info',
    )
    onClose()
  }

  const requestRecipeLoad = (recipe: PromptRecipe) => {
    const draft = window.localStorage.getItem(`supporduck-draft:${activeId ?? '_scratchpad'}`) ?? ''
    if (draft.trim()) setPendingLoad(recipe)
    else loadRecipe(recipe)
  }

  const confirmDeleteRecipe = async () => {
    if (!pendingDelete || deleting) return
    setDeleting(true)
    setActionError(null)
    try {
      await deleteRecipe(pendingDelete.id)
      showNotice('Recipe deleted', 'success')
      setPendingDelete(null)
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Failed to delete recipe')
    } finally {
      setDeleting(false)
    }
  }

  const selectedKey = galleryView
    ? imageLibraryKey(galleryView.workspaceId, galleryView.filename)
    : null
  const count = tab === 'all'
    ? total
    : tab === 'recipes' ? filteredRecipes.length : filteredEntries.length
  const scopeLabel = tab === 'all'
    ? scope === 'all' ? 'All workspaces' : activeWorkspace?.name ?? 'Scratchpad'
    : tab === 'favorites' ? 'All workspaces' : 'Reusable setups'
  const imageLoading = tab === 'all' ? loading : libraryLoading
  const indexLabel = tab === 'all' && indexState.status === 'indexing'
    ? ` · Indexing ${indexState.indexed}/${indexState.total}`
    : ''

  return (
    <div className={styles.overlay} onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose()
    }}>
      <div className={styles.popup} role="dialog" aria-modal="true" aria-labelledby="library-title">
        <div className={styles.header}>
          <div className={styles.headerLeft}>
            <h2 id="library-title" className={styles.title}>Library</h2>
            <span className={styles.count}>
              {count} {tab === 'recipes' ? 'recipes' : 'images'} · {scopeLabel}{indexLabel}
            </span>
          </div>
          <div className={styles.headerRight}>
            <div className={styles.searchBox}>
              <Search size={15} aria-hidden="true" />
              <input
                className={styles.searchInput}
                type="search"
                aria-label={tab === 'recipes' ? 'Search recipes' : 'Search image prompts'}
                placeholder={tab === 'recipes' ? 'Search recipes...' : 'Search prompts...'}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </div>
            {tab !== 'recipes' && (
              <select
                className={styles.sortSelect}
                value={sort}
                aria-label="Sort library"
                onChange={(event) => setSort(event.target.value as SortMode)}
              >
                <option value="newest">Newest</option>
                <option value="oldest">Oldest</option>
              </select>
            )}
            {tab !== 'recipes' && (
              <button
                className={styles.selectButton}
                type="button"
                aria-pressed={selectionMode}
                onClick={() => {
                  setSelectionMode((current) => !current)
                  setSelectedKeys(new Set())
                }}
              >
                <Check size={15} aria-hidden="true" />
                {selectionMode ? 'Done' : 'Select'}
              </button>
            )}
            <button className={styles.closeBtn} type="button" onClick={onClose} aria-label="Close" title="Close">
              <X size={18} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className={styles.tabs} role="tablist" aria-label="Library sections">
          <button type="button" role="tab" aria-selected={tab === 'all'} onClick={() => setTab('all')}>
            <ImageIcon size={15} aria-hidden="true" />All
          </button>
          <button type="button" role="tab" aria-selected={tab === 'favorites'} onClick={() => setTab('favorites')}>
            <Star size={15} aria-hidden="true" />Favorites <span>{favorites.length}</span>
          </button>
          <button type="button" role="tab" aria-selected={tab === 'recipes'} onClick={() => setTab('recipes')}>
            <BookOpen size={15} aria-hidden="true" />Recipes <span>{recipes.length}</span>
          </button>
        </div>

        {(actionError || libraryError) && (
          <p className={styles.error} role="alert">{actionError ?? libraryError}</p>
        )}

        <div className={`${styles.libraryBody} ${tab !== 'all' ? styles.libraryBodySingle : ''}`}>
          {tab === 'all' && (
            <aside className={styles.filterRail} aria-label="Library filters">
              <div className={styles.scopeControl} aria-label="Workspace scope">
                <button type="button" aria-pressed={scope === 'current'} onClick={() => setScope('current')}>
                  Workspace
                </button>
                <button type="button" aria-pressed={scope === 'all'} onClick={() => setScope('all')}>
                  Everywhere
                </button>
              </div>
              <nav className={styles.filterList} aria-label="Image organization">
                <button
                  type="button"
                  aria-pressed={!unorganized && !activeCollectionId && !activeTagId}
                  onClick={clearImageFilters}
                >
                  <ImageIcon size={14} aria-hidden="true" />
                  <span>All images</span>
                </button>
                <button
                  type="button"
                  aria-pressed={unorganized}
                  onClick={() => {
                    setActiveTagId(null)
                    setActiveCollectionId(null)
                    setUnorganized(true)
                  }}
                >
                  <Inbox size={14} aria-hidden="true" />
                  <span>Unorganized</span>
                </button>
                <h3><FolderOpen size={14} aria-hidden="true" />Collections</h3>
                {collections.map((collection) => (
                  <button
                    key={collection.id}
                    type="button"
                    aria-pressed={activeCollectionId === collection.id}
                    title={collection.name}
                    onClick={() => {
                      setUnorganized(false)
                      setActiveCollectionId((current) => current === collection.id ? null : collection.id)
                    }}
                  >
                    <span>{collection.name}</span>
                    {scope === 'all' && <small>{collection.imageCount}</small>}
                  </button>
                ))}
                <h3><Tags size={14} aria-hidden="true" />Tags</h3>
                {tags.map((tag) => (
                  <button
                    key={tag.id}
                    type="button"
                    aria-pressed={activeTagId === tag.id}
                    title={tag.name}
                    onClick={() => {
                      setUnorganized(false)
                      setActiveTagId((current) => current === tag.id ? null : tag.id)
                    }}
                  >
                    <span>{tag.name}</span>
                    {scope === 'all' && <small>{tag.imageCount}</small>}
                  </button>
                ))}
              </nav>
            </aside>
          )}

          <div
            className={styles.gridContainer}
            ref={scrollRef}
            role="region"
            aria-label={tab === 'recipes' ? 'Saved recipes' : 'Library images'}
            onScroll={handleGridScroll}
          >
            {tab === 'recipes' ? (
              <RecipeList
                recipes={filteredRecipes}
                loading={libraryLoading}
                onLoad={requestRecipeLoad}
                onDelete={setPendingDelete}
              />
            ) : (
              <>
                {imageLoading && filteredEntries.length === 0 && (
                  <p className={styles.empty}><LoaderCircle className={styles.spinner} size={18} aria-hidden="true" />Loading...</p>
                )}
                {!imageLoading && filteredEntries.length === 0 && (
                  <p className={styles.empty}>
                    {search
                      ? 'No matching images'
                      : tab === 'favorites' ? 'No favorite images yet' : 'No images yet'}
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
                        gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
                      }}
                    >
                      {visibleEntries.map((entry) => {
                        const key = imageLibraryKey(entry.workspaceId, entry.filename)
                        return (
                          <GalleryItem
                            key={key}
                            entry={entry}
                            isSelected={selectedKey === key}
                            selectedForBulk={selectedKeys.has(key)}
                            selectionMode={selectionMode}
                            favorite={favoriteKeys.has(key)}
                            pending={Boolean(pendingFavorites[key])}
                            onSelect={() => handleSelect(entry)}
                            onToggleFavorite={() => { void handleToggleFavorite(entry) }}
                          />
                        )
                      })}
                    </div>
                  </div>
                )}
                {tab === 'all' && loadingMore && (
                  <p className={styles.loadingMore} role="status">
                    <LoaderCircle className={styles.spinner} size={16} aria-hidden="true" />
                    Loading more images...
                  </p>
                )}
              </>
            )}
          </div>
        </div>

        {selectionMode && tab !== 'recipes' && (
          <div className={styles.bulkBar}>
            <strong>{selectedEntries.length} selected</strong>
            <button type="button" onClick={selectLoadedEntries}>Select loaded</button>
            <button type="button" onClick={() => setSelectedKeys(new Set())}>Clear</button>
            <button
              className={styles.bulkPrimary}
              type="button"
              disabled={selectedEntries.length === 0}
              onClick={() => setOrganizationOpen(true)}
            >
              <Tags size={15} aria-hidden="true" />Organize
            </button>
          </div>
        )}

        {pendingLoad && (
          <LibraryConfirm
            title="Replace current draft?"
            message={`Loading “${pendingLoad.name}” will replace the prompt and generation settings in ${activeWorkspace?.name ?? 'Scratchpad'}.`}
            confirmLabel="Replace and load"
            onCancel={() => setPendingLoad(null)}
            onConfirm={() => loadRecipe(pendingLoad)}
          />
        )}
        {pendingDelete && (
          <LibraryConfirm
            title="Delete recipe?"
            message={`“${pendingDelete.name}” will be removed. Generated images are not affected.`}
            confirmLabel={deleting ? 'Deleting...' : 'Delete recipe'}
            danger
            disabled={deleting}
            onCancel={() => setPendingDelete(null)}
            onConfirm={() => { void confirmDeleteRecipe() }}
          />
        )}
        {organizationOpen && (
          <OrganizationDialog
            title={`Organize ${selectedEntries.length} image${selectedEntries.length === 1 ? '' : 's'}`}
            bulk
            onClose={() => setOrganizationOpen(false)}
            onSave={saveBulkOrganization}
          />
        )}
      </div>
    </div>
  )
}

/** Single gallery grid item with hover metadata and a persistent favorite action. */
function GalleryItem({
  entry,
  isSelected,
  selectedForBulk,
  selectionMode,
  favorite,
  pending,
  onSelect,
  onToggleFavorite,
}: {
  entry: LibraryListEntry
  isSelected: boolean
  selectedForBulk: boolean
  selectionMode: boolean
  favorite: boolean
  pending: boolean
  onSelect: () => void
  onToggleFavorite: () => void
}) {
  const thumbUrl = getThumbUrl(entry.workspaceId, entry.filename)
  const promptText = entry.prompt
  const resolution = entry.resolution

  return (
    <div className={`${styles.item} ${isSelected ? styles.itemSelected : ''} ${selectedForBulk ? styles.itemBulkSelected : ''}`}>
      <button
        className={styles.itemSelect}
        type="button"
        onClick={onSelect}
        aria-label={`${selectionMode ? selectedForBulk ? 'Deselect' : 'Select' : 'View'} ${promptText}`}
      >
        <img
          src={thumbUrl}
          alt={promptText}
          className={styles.itemImg}
          loading="lazy"
          decoding="async"
        />
        {isSelected && <span className={styles.selectedBadge}>Selected</span>}
        {selectionMode && (
          <span className={`${styles.selectionMark} ${selectedForBulk ? styles.selectionMarkActive : ''}`}>
            {selectedForBulk && <Check size={13} aria-hidden="true" />}
          </span>
        )}
        <span className={styles.itemOverlay}>
          <span className={styles.overlayPrompt}>{promptText}</span>
          <span className={styles.overlayRes}>{resolution}</span>
        </span>
      </button>
      <button
        className={`${styles.favoriteButton} ${favorite ? styles.favoriteButtonActive : ''}`}
        type="button"
        aria-label={favorite ? 'Remove from Favorites' : 'Add to Favorites'}
        title={favorite ? 'Remove from Favorites' : 'Add to Favorites'}
        disabled={pending}
        onClick={onToggleFavorite}
      >
        {pending
          ? <LoaderCircle className={styles.spinner} size={15} aria-hidden="true" />
          : <Star size={15} fill={favorite ? 'currentColor' : 'none'} aria-hidden="true" />}
      </button>
    </div>
  )
}

function RecipeList({
  recipes,
  loading,
  onLoad,
  onDelete,
}: {
  recipes: PromptRecipe[]
  loading: boolean
  onLoad: (recipe: PromptRecipe) => void
  onDelete: (recipe: PromptRecipe) => void
}) {
  if (loading && recipes.length === 0) {
    return <p className={styles.empty}><LoaderCircle className={styles.spinner} size={18} aria-hidden="true" />Loading...</p>
  }
  if (recipes.length === 0) return <p className={styles.empty}>No saved recipes yet</p>

  return (
    <div className={styles.recipeList}>
      {recipes.map((recipe) => (
        <article className={styles.recipeRow} key={recipe.id}>
          <div className={styles.recipeContent}>
            <div className={styles.recipeTitleRow}>
              <h3>{recipe.name}</h3>
              {recipe.source && (
                <span>{recipe.source.promptSource === 'revised' ? 'Revised prompt' : 'From image'}</span>
              )}
            </div>
            <p className={styles.recipePrompt}>{recipe.prompt}</p>
            <div className={styles.recipeMeta}>
              <span>{modeLabel(
                recipe.settings.promptMode,
                Boolean(recipe.settings.additionalOrchestratorInstructions),
              )}</span>
              <span>{recipe.settings.size === 'auto' ? 'Auto size' : recipe.settings.size.replace('x', '×')}</span>
              <span>{recipe.settings.quality}</span>
              <span>{recipe.settings.n} image{recipe.settings.n === 1 ? '' : 's'}</span>
              {recipe.settings.referenceCount > 0 && <span>{recipe.settings.referenceCount} refs needed</span>}
            </div>
          </div>
          <div className={styles.recipeActions}>
            <button type="button" onClick={() => onLoad(recipe)}>
              <BookOpen size={15} aria-hidden="true" />Load setup
            </button>
            <button
              className={styles.recipeDelete}
              type="button"
              aria-label={`Delete ${recipe.name}`}
              title="Delete recipe"
              onClick={() => onDelete(recipe)}
            >
              <Trash2 size={15} aria-hidden="true" />
            </button>
          </div>
        </article>
      ))}
    </div>
  )
}

function LibraryConfirm({
  title,
  message,
  confirmLabel,
  danger = false,
  disabled = false,
  onCancel,
  onConfirm,
}: {
  title: string
  message: string
  confirmLabel: string
  danger?: boolean
  disabled?: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  return (
    <div className={styles.confirmBackdrop}>
      <div className={styles.confirmDialog} role="alertdialog" aria-modal="true" aria-labelledby="library-confirm-title">
        <h3 id="library-confirm-title">{title}</h3>
        <p>{message}</p>
        <div>
          <button type="button" disabled={disabled} onClick={onCancel}>Cancel</button>
          <button
            className={danger ? styles.confirmDanger : styles.confirmPrimary}
            type="button"
            disabled={disabled}
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
