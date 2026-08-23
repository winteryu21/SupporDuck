import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { BookmarkPlus, LoaderCircle, X } from 'lucide-react'
import type { PromptRecipe, RecipeSettings } from '../../shared/contracts.ts'
import { useLibraryStore } from '../../stores/useLibraryStore.ts'
import styles from './SaveRecipeDialog.module.css'

type ImageRecipeSource = {
  workspaceId: string | null
  filename: string
}

type SaveRecipeDialogProps = {
  originalPrompt: string
  revisedPrompt?: string | null
  settings: RecipeSettings
  source?: ImageRecipeSource
  onClose: () => void
  onSaved: (recipe: PromptRecipe) => void
}

function suggestedName(prompt: string): string {
  const compact = prompt.replace(/\s+/g, ' ').trim()
  if (!compact) return 'Untitled recipe'
  return compact.length > 52 ? `${compact.slice(0, 49)}...` : compact
}

export function SaveRecipeDialog({
  originalPrompt,
  revisedPrompt = null,
  settings,
  source,
  onClose,
  onSaved,
}: SaveRecipeDialogProps) {
  const createRecipe = useLibraryStore((state) => state.createRecipe)
  const hasRevision = Boolean(revisedPrompt && revisedPrompt !== originalPrompt)
  const [promptSource, setPromptSource] = useState<'original' | 'revised'>('original')
  const selectedPrompt = promptSource === 'revised' && revisedPrompt
    ? revisedPrompt
    : originalPrompt
  const [name, setName] = useState(() => suggestedName(originalPrompt))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const parameterSummary = useMemo(() => [
    settings.promptMode === 'preserve' && settings.additionalOrchestratorInstructions
      ? 'Preserve · Custom'
      : settings.promptMode[0].toUpperCase() + settings.promptMode.slice(1),
    settings.size === 'auto' ? 'Auto size' : settings.size.replace('x', '×'),
    settings.quality,
    `${settings.n} image${settings.n === 1 ? '' : 's'}`,
    settings.format.toUpperCase(),
  ].join(' · '), [settings])

  useEffect(() => {
    nameRef.current?.select()
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !saving) onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose, saving])

  const save = async () => {
    if (!name.trim() || saving) return
    setSaving(true)
    setError(null)
    try {
      const recipe = await createRecipe({
        name,
        prompt: selectedPrompt,
        settings,
        source: source
          ? { ...source, promptSource }
          : null,
      })
      onSaved(recipe)
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Failed to save recipe')
    } finally {
      setSaving(false)
    }
  }

  return createPortal(
    <div className={styles.backdrop} onMouseDown={(event) => {
      if (event.target === event.currentTarget && !saving) onClose()
    }}>
      <div className={styles.dialog} role="dialog" aria-modal="true" aria-labelledby="save-recipe-title">
        <div className={styles.header}>
          <div>
            <h2 id="save-recipe-title" className={styles.title}>Save as recipe</h2>
          </div>
          <button
            className={styles.iconButton}
            type="button"
            aria-label="Close"
            title="Close"
            disabled={saving}
            onClick={onClose}
          >
            <X size={17} aria-hidden="true" />
          </button>
        </div>

        <label className={styles.field}>
          <span>Name</span>
          <input
            ref={nameRef}
            value={name}
            maxLength={120}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                void save()
              }
            }}
          />
        </label>

        {hasRevision && (
          <fieldset className={styles.promptChoice}>
            <legend>Prompt to save</legend>
            <div className={styles.segmented}>
              <button
                type="button"
                aria-pressed={promptSource === 'original'}
                onClick={() => setPromptSource('original')}
              >
                Original
              </button>
              <button
                type="button"
                aria-pressed={promptSource === 'revised'}
                onClick={() => setPromptSource('revised')}
              >
                Revised by OpenAI
              </button>
            </div>
          </fieldset>
        )}

        <div className={styles.promptPreview}>
          <span>{promptSource === 'revised' ? 'Revised prompt' : 'Original prompt'}</span>
          <p>{selectedPrompt}</p>
        </div>
        <p className={styles.parameters}>{parameterSummary}</p>
        {settings.referenceCount > 0 && (
          <p className={styles.referenceNotice}>
            This setup used {settings.referenceCount} reference image{settings.referenceCount === 1 ? '' : 's'}.
            You will be asked to reattach them after loading.
          </p>
        )}
        {error && <p className={styles.error} role="alert">{error}</p>}

        <div className={styles.actions}>
          <button className={styles.cancelButton} type="button" disabled={saving} onClick={onClose}>
            Cancel
          </button>
          <button
            className={styles.saveButton}
            type="button"
            disabled={!name.trim() || saving}
            onClick={() => { void save() }}
          >
            {saving
              ? <LoaderCircle className={styles.spinner} size={16} aria-hidden="true" />
              : <BookmarkPlus size={16} aria-hidden="true" />}
            {saving ? 'Saving...' : 'Save recipe'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
