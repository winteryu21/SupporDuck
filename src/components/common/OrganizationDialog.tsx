import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, FolderOpen, LoaderCircle, Plus, Search, Tag, X } from 'lucide-react'
import { createPortal } from 'react-dom'
import { useLibraryStore } from '../../stores/useLibraryStore.ts'
import styles from './OrganizationDialog.module.css'

export type OrganizationDialogResult = {
  tagIds: string[]
  collectionIds: string[]
  note?: string | null
  operation: 'replace' | 'add' | 'remove'
}

type Props = {
  title: string
  selectedTagIds?: string[]
  selectedCollectionIds?: string[]
  note?: string | null
  bulk?: boolean
  onClose: () => void
  onSave: (result: OrganizationDialogResult) => Promise<void> | void
}

function toggleId(ids: string[], id: string): string[] {
  return ids.includes(id) ? ids.filter((candidate) => candidate !== id) : [...ids, id]
}

export function OrganizationDialog({
  title,
  selectedTagIds = [],
  selectedCollectionIds = [],
  note,
  bulk = false,
  onClose,
  onSave,
}: Props) {
  const tags = useLibraryStore((state) => state.tags)
  const collections = useLibraryStore((state) => state.collections)
  const initializeLibrary = useLibraryStore((state) => state.initialize)
  const createTag = useLibraryStore((state) => state.createTag)
  const createCollection = useLibraryStore((state) => state.createCollection)
  const [tagIds, setTagIds] = useState(selectedTagIds)
  const [collectionIds, setCollectionIds] = useState(selectedCollectionIds)
  const [operation, setOperation] = useState<'add' | 'remove'>('add')
  const [draftNote, setDraftNote] = useState(note ?? '')
  const [query, setQuery] = useState('')
  const [saving, setSaving] = useState(false)
  const [creating, setCreating] = useState<'tag' | 'collection' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    void initializeLibrary()
    searchRef.current?.focus()
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !saving && !creating) onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [creating, initializeLibrary, onClose, saving])

  const normalizedQuery = query.trim().toLocaleLowerCase()
  const visibleCollections = useMemo(() => collections.filter((collection) => (
    !normalizedQuery || collection.name.toLocaleLowerCase().includes(normalizedQuery)
  )), [collections, normalizedQuery])
  const visibleTags = useMemo(() => tags.filter((tag) => (
    !normalizedQuery || tag.name.toLocaleLowerCase().includes(normalizedQuery)
  )), [normalizedQuery, tags])
  const exactCollection = collections.some((collection) => (
    collection.name.toLocaleLowerCase() === normalizedQuery
  ))
  const exactTag = tags.some((tag) => tag.name.toLocaleLowerCase() === normalizedQuery)

  const createAndSelect = async (kind: 'tag' | 'collection') => {
    const name = query.trim()
    if (!name || creating || operation === 'remove') return
    setCreating(kind)
    setError(null)
    try {
      if (kind === 'tag') {
        const tag = await createTag(name)
        setTagIds((current) => current.includes(tag.id) ? current : [...current, tag.id])
      } else {
        const collection = await createCollection(name)
        setCollectionIds((current) => (
          current.includes(collection.id) ? current : [...current, collection.id]
        ))
      }
      setQuery('')
    } catch (createError) {
      setError(createError instanceof Error ? createError.message : `Failed to create ${kind}`)
    } finally {
      setCreating(null)
    }
  }

  const save = async () => {
    if (saving || creating) return
    setSaving(true)
    setError(null)
    try {
      await onSave({
        tagIds,
        collectionIds,
        ...(note !== undefined ? { note: draftNote.trim() || null } : {}),
        operation: bulk ? operation : 'replace',
      })
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Failed to save organization')
      setSaving(false)
    }
  }

  const canCreateCollection = Boolean(normalizedQuery) && !exactCollection && operation !== 'remove'
  const canCreateTag = Boolean(normalizedQuery) && !exactTag && operation !== 'remove'

  return createPortal(
    <div className={styles.backdrop} onMouseDown={(event) => {
      if (event.target === event.currentTarget && !saving && !creating) onClose()
    }}>
      <div className={styles.dialog} role="dialog" aria-modal="true" aria-labelledby="organization-title">
        <div className={styles.header}>
          <h2 id="organization-title">{title}</h2>
          <button type="button" aria-label="Close" title="Close" disabled={saving} onClick={onClose}>
            <X size={17} aria-hidden="true" />
          </button>
        </div>

        {bulk && (
          <div className={styles.segmented} aria-label="Organization action">
            <button type="button" aria-pressed={operation === 'add'} onClick={() => setOperation('add')}>
              Add
            </button>
            <button type="button" aria-pressed={operation === 'remove'} onClick={() => setOperation('remove')}>
              Remove
            </button>
          </div>
        )}

        <label className={styles.search}>
          <Search size={15} aria-hidden="true" />
          <input
            ref={searchRef}
            type="search"
            value={query}
            placeholder="Find or create..."
            aria-label="Find tags and collections"
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>

        <div className={styles.picker}>
          <section>
            <div className={styles.sectionTitle}>
              <FolderOpen size={15} aria-hidden="true" />
              <span>Collections</span>
            </div>
            <div className={styles.options}>
              {visibleCollections.map((collection) => {
                const selected = collectionIds.includes(collection.id)
                return (
                  <button
                    key={collection.id}
                    type="button"
                    className={selected ? styles.optionSelected : ''}
                    aria-pressed={selected}
                    onClick={() => setCollectionIds((current) => toggleId(current, collection.id))}
                  >
                    <span>{collection.name}</span>
                    <small>{collection.imageCount}</small>
                    {selected && <Check size={14} aria-hidden="true" />}
                  </button>
                )
              })}
              {canCreateCollection && (
                <button
                  className={styles.createOption}
                  type="button"
                  disabled={creating !== null}
                  onClick={() => { void createAndSelect('collection') }}
                >
                  {creating === 'collection'
                    ? <LoaderCircle className={styles.spinner} size={14} aria-hidden="true" />
                    : <Plus size={14} aria-hidden="true" />}
                  <span>Create collection "{query.trim()}"</span>
                </button>
              )}
              {visibleCollections.length === 0 && !canCreateCollection && (
                <span className={styles.empty}>No collections</span>
              )}
            </div>
          </section>

          <section>
            <div className={styles.sectionTitle}>
              <Tag size={15} aria-hidden="true" />
              <span>Tags</span>
            </div>
            <div className={styles.options}>
              {visibleTags.map((tag) => {
                const selected = tagIds.includes(tag.id)
                return (
                  <button
                    key={tag.id}
                    type="button"
                    className={selected ? styles.optionSelected : ''}
                    aria-pressed={selected}
                    onClick={() => setTagIds((current) => toggleId(current, tag.id))}
                  >
                    <span>{tag.name}</span>
                    <small>{tag.imageCount}</small>
                    {selected && <Check size={14} aria-hidden="true" />}
                  </button>
                )
              })}
              {canCreateTag && (
                <button
                  className={styles.createOption}
                  type="button"
                  disabled={creating !== null}
                  onClick={() => { void createAndSelect('tag') }}
                >
                  {creating === 'tag'
                    ? <LoaderCircle className={styles.spinner} size={14} aria-hidden="true" />
                    : <Plus size={14} aria-hidden="true" />}
                  <span>Create tag "{query.trim()}"</span>
                </button>
              )}
              {visibleTags.length === 0 && !canCreateTag && <span className={styles.empty}>No tags</span>}
            </div>
          </section>
        </div>

        {note !== undefined && (
          <label className={styles.note}>
            <span>Note</span>
            <textarea
              value={draftNote}
              maxLength={4_000}
              rows={4}
              onChange={(event) => setDraftNote(event.target.value)}
            />
          </label>
        )}

        {error && <p className={styles.error} role="alert">{error}</p>}
        <div className={styles.actions}>
          <button type="button" disabled={saving} onClick={onClose}>Cancel</button>
          <button
            className={styles.saveButton}
            type="button"
            disabled={saving || creating !== null || (bulk && tagIds.length === 0 && collectionIds.length === 0)}
            onClick={() => { void save() }}
          >
            {saving && <LoaderCircle className={styles.spinner} size={15} aria-hidden="true" />}
            {saving ? 'Saving...' : bulk ? `${operation === 'add' ? 'Add' : 'Remove'} selected` : 'Save'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
