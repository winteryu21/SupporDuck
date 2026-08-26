import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { BookmarkPlus, FolderOpen, ListPlus, LoaderCircle, Moon, Sun } from 'lucide-react'
import type { BatchDispatchPolicy, RequestGroupSummary } from '../../shared/contracts.ts'
import { toRecipeSettings } from '../../shared/recipes.ts'
import { SaveRecipeDialog } from '../common/SaveRecipeDialog.tsx'
import { OrganizationDialog } from '../common/OrganizationDialog.tsx'
import { CollapsibleSection } from './CollapsibleSection.tsx'
import { WorkspaceSelector } from './WorkspaceSelector.tsx'
import { RequestList } from './RequestList.tsx'
import type { RequestFilter } from './request-filter.ts'
import { ParamPanel } from './ParamPanel.tsx'
import { BatchPopover } from './BatchPopover.tsx'
import { Gallery } from './Gallery.tsx'
import { ReferenceImages } from './ReferenceImages.tsx'
import {
  COMPOSER_RESTORE_EVENT,
  useRequestStore,
  type ComposerRestoreEventDetail,
  type GenerateParams,
} from '../../stores/useRequestStore.ts'
import { useParamStore, PARAM_OPTIONS, validateCustomSize } from '../../stores/useParamStore.ts'
import { useRuntimeStore } from '../../stores/useRuntimeStore.ts'
import { useThemeStore } from '../../stores/useThemeStore.ts'
import { useLibraryStore } from '../../stores/useLibraryStore.ts'
import { useWorkspaceStore } from '../../stores/useWorkspaceStore.ts'
import styles from './Sidebar.module.css'

const REQUEST_FILTERS = ['active', 'completed', 'failed'] as const
const REQUEST_FILTER_LABELS: Record<RequestFilter, string> = {
  active: 'Active',
  completed: 'Completed',
  failed: 'Failed',
}
type RequestTabActivity = Record<RequestFilter, boolean>
type RequestIdsByFilter = Record<RequestFilter, Set<string>>

const EMPTY_TAB_ACTIVITY: RequestTabActivity = {
  active: false,
  completed: false,
  failed: false,
}

const TAB_ACTIVITY_CLASS: Record<RequestFilter, string> = {
  active: styles.requestTabUnreadActive,
  completed: styles.requestTabUnreadCompleted,
  failed: styles.requestTabUnreadFailed,
}

function requestIdsByFilter(groups: RequestGroupSummary[]): RequestIdsByFilter {
  return {
    active: new Set(groups.filter((group) => group.filter === 'active').map((group) => group.key)),
    completed: new Set(groups.filter((group) => group.filter === 'completed').map((group) => group.key)),
    failed: new Set(groups.filter((group) => group.filter === 'failed').map((group) => group.key)),
  }
}

function hasAddedRequest(current: Set<string>, previous: Set<string>): boolean {
  return [...current].some((id) => !previous.has(id))
}

function useRequestTabActivity(
  groups: RequestGroupSummary[],
  activeFilter: RequestFilter,
  syncing: boolean,
  workspaceId: string | null,
): RequestTabActivity {
  const [activity, setActivity] = useState<RequestTabActivity>(EMPTY_TAB_ACTIVITY)
  const previousIds = useRef<RequestIdsByFilter | null>(null)
  const observedWorkspace = useRef<string | null | undefined>(undefined)

  useEffect(() => {
    if (observedWorkspace.current !== workspaceId || syncing) {
      observedWorkspace.current = workspaceId
      previousIds.current = null
      setActivity(EMPTY_TAB_ACTIVITY)
      return
    }

    const currentIds = requestIdsByFilter(groups)
    if (!previousIds.current) {
      previousIds.current = currentIds
      return
    }

    const additions = Object.fromEntries(REQUEST_FILTERS.map((filter) => [
      filter,
      hasAddedRequest(currentIds[filter], previousIds.current![filter]),
    ])) as RequestTabActivity

    setActivity((current) => {
      const next = { ...current }
      let changed = false
      for (const filter of REQUEST_FILTERS) {
        const value = filter === activeFilter ? false : current[filter] || additions[filter]
        if (next[filter] !== value) changed = true
        next[filter] = value
      }
      return changed ? next : current
    })
    previousIds.current = currentIds
  }, [activeFilter, groups, syncing, workspaceId])

  return activity
}

function usePromptRevisionNotice(
  groups: RequestGroupSummary[],
  syncing: boolean,
  workspaceId: string | null,
  loadedWorkspaceId: string | null,
): void {
  const showNotice = useRequestStore((state) => state.showNotice)
  const initializedWorkspace = useRef<string | null>(null)
  const notifiedGroups = useRef(new Set<string>())

  useEffect(() => {
    if (syncing || loadedWorkspaceId !== workspaceId) return
    const scope = workspaceId ?? '_scratchpad'
    const revisedGroups = groups.filter((group) => group.integrity.revised > 0)

    if (initializedWorkspace.current !== scope) {
      initializedWorkspace.current = scope
      notifiedGroups.current = new Set(revisedGroups.map((group) => group.key))
      return
    }

    const newlyRevised = revisedGroups.filter((group) => !notifiedGroups.current.has(group.key))
    if (newlyRevised.length === 0) return
    for (const group of newlyRevised) notifiedGroups.current.add(group.key)

    if (newlyRevised.length === 1) {
      const group = newlyRevised[0]
      const label = group.kind === 'batch' ? `Batch #${group.seq}` : `Request #${group.seq}`
      showNotice(`OpenAI revised a Preserve prompt in ${label}`, 'info')
    } else {
      showNotice(`OpenAI revised Preserve prompts in ${newlyRevised.length} requests`, 'info')
    }
  }, [groups, loadedWorkspaceId, showNotice, syncing, workspaceId])
}

/** Left sidebar containing workspace, generation controls, requests, and gallery. */
export function Sidebar() {
  const activeId = useWorkspaceStore((state) => state.activeId)
  const requestGroups = useRequestStore((state) => state.requestGroups)
  const counts = useRequestStore((state) => state.requestCounts)
  const requestProgress = useRequestStore((state) => state.requestProgress)
  const requestNextCursor = useRequestStore((state) => state.requestNextCursor)
  const loadingMore = useRequestStore((state) => state.loadingMore)
  const loadMoreRequests = useRequestStore((state) => state.loadMoreRequests)
  const requestWorkspaceId = useRequestStore((state) => state.workspaceId)
  const initializeWorkspace = useRequestStore((state) => state.initializeWorkspace)
  const syncing = useRequestStore((state) => state.syncing)
  const notice = useRequestStore((state) => state.notice)
  const clearNotice = useRequestStore((state) => state.clearNotice)
  const initializeRuntime = useRuntimeStore((state) => state.initialize)
  const theme = useThemeStore((state) => state.theme)
  const toggleTheme = useThemeStore((state) => state.toggleTheme)
  const [requestFilter, setRequestFilter] = useState<RequestFilter>('active')

  usePromptRevisionNotice(requestGroups, syncing, activeId, requestWorkspaceId)

  useEffect(() => {
    initializeWorkspace(activeId)
  }, [activeId, initializeWorkspace])

  useEffect(() => {
    initializeRuntime()
  }, [initializeRuntime])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(clearNotice, 4_000)
    return () => window.clearTimeout(timer)
  }, [notice, clearNotice])

  const tabActivity = useRequestTabActivity(requestGroups, requestFilter, syncing, activeId)
  const totalRequestCount = counts.active + counts.completed + counts.failed
  const stoppedImageCount = requestProgress.failed + requestProgress.cancelled + requestProgress.interrupted

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <span className={styles.logo} aria-hidden="true">🦆</span>
        <h1 className={styles.title}>SupporDuck</h1>
        <RuntimeIndicator />
      </div>

      <WorkspaceSelector />
      <PromptComposer key={activeId ?? '_scratchpad'} workspaceId={activeId} />

      <div className={styles.sections}>
        <CollapsibleSection title={`Requests (${totalRequestCount})`} defaultOpen>
          <div className={styles.requestTabs} role="tablist" aria-label="Request status">
            {REQUEST_FILTERS.map((filter) => {
              const label = REQUEST_FILTER_LABELS[filter]
              const hasActivity = tabActivity[filter]
              const requestLabel = `${counts[filter]} request${counts[filter] === 1 ? '' : 's'}`
              const accessibleLabel = `${label}, ${requestLabel}${hasActivity ? ', new activity' : ''}`
              const detail = filter === 'failed' && stoppedImageCount > 0
                ? `${requestLabel}, ${stoppedImageCount} failed or stopped images`
                : `${label}: ${requestLabel}`

              return (
                <button
                  key={filter}
                  className={`${styles.requestTab} ${requestFilter === filter ? styles.requestTabActive : ''} ${hasActivity ? `${styles.requestTabUnread} ${TAB_ACTIVITY_CLASS[filter]}` : ''}`}
                  type="button"
                  role="tab"
                  aria-label={accessibleLabel}
                  aria-selected={requestFilter === filter}
                  data-has-new={hasActivity ? 'true' : 'false'}
                  title={hasActivity ? `${label} has new activity. ${detail}` : detail}
                  onClick={() => setRequestFilter(filter)}
                >
                  <span>{label}</span>
                  {hasActivity && <span className={styles.tabNotice} aria-hidden="true" />}
                  <span className={styles.countBadge}>{counts[filter]}</span>
                </button>
              )
            })}
          </div>
          <RequestList
            filter={requestFilter}
            groups={requestGroups}
            hasMore={requestFilter !== 'active' && requestNextCursor[requestFilter] !== null}
            loadingMore={loadingMore === requestFilter}
            onLoadMore={() => {
              if (requestFilter !== 'active') void loadMoreRequests(requestFilter)
            }}
          />
        </CollapsibleSection>

        <CollapsibleSection title="Reference Images" defaultOpen>
          <ReferenceImages />
        </CollapsibleSection>

        <CollapsibleSection title="Parameters">
          <ParamPanel />
        </CollapsibleSection>

        <CollapsibleSection title="Library" defaultOpen>
          <Gallery />
        </CollapsibleSection>
      </div>

      <div className={styles.footer}>
        <button
          className={styles.themeToggle}
          type="button"
          aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
          title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
          onClick={toggleTheme}
        >
          {theme === 'dark'
            ? <Sun size={17} aria-hidden="true" />
            : <Moon size={17} aria-hidden="true" />}
        </button>
        {notice && (
          <span
            key={notice.id}
            className={`${styles.notice} ${notice.kind === 'error' ? styles.noticeError : ''}`}
            role={notice.kind === 'error' ? 'alert' : 'status'}
            aria-live="polite"
          >
            {notice.message}
          </span>
        )}
      </div>
    </div>
  )
}

function RuntimeIndicator() {
  const health = useRuntimeStore((state) => state.health)
  const loading = useRuntimeStore((state) => state.loading)
  const error = useRuntimeStore((state) => state.error)
  const ready = health?.ok === true
  const label = loading
    ? 'Checking backend'
    : ready ? `Backend ready · OAuth ${health.oauth.ownership}` : health?.oauth.error ?? error ?? 'Backend unavailable'

  return (
    <span className={styles.runtime} title={label} aria-label={label}>
      <span className={`${styles.runtimeDot} ${ready ? styles.runtimeReady : styles.runtimeError}`} />
    </span>
  )
}

function PromptComposer({ workspaceId }: { workspaceId: string | null }) {
  const addRequest = useRequestStore((state) => state.addRequest)
  const addBatchRequest = useRequestStore((state) => state.addBatchRequest)
  const showNotice = useRequestStore((state) => state.showNotice)
  const capabilities = useRuntimeStore((state) => state.capabilities)
  const health = useRuntimeStore((state) => state.health)
  const settings = useRuntimeStore((state) => state.settings)
  const quality = useParamStore((state) => state.quality)
  const size = useParamStore((state) => state.size)
  const customWidth = useParamStore((state) => state.customWidth)
  const customHeight = useParamStore((state) => state.customHeight)
  const format = useParamStore((state) => state.format)
  const background = useParamStore((state) => state.background)
  const promptMode = useParamStore((state) => state.promptMode)
  const orchestratorModel = useParamStore((state) => state.orchestratorModel)
  const n = useParamStore((state) => state.n)
  const useAdditionalOrchestratorInstructions = useParamStore(
    (state) => state.useAdditionalOrchestratorInstructions,
  )
  const additionalOrchestratorInstructions = useParamStore(
    (state) => state.additionalOrchestratorInstructions,
  )
  const tagIds = useParamStore((state) => state.tagIds)
  const collectionIds = useParamStore((state) => state.collectionIds)
  const tags = useLibraryStore((state) => state.tags)
  const collections = useLibraryStore((state) => state.collections)
  const initializeLibrary = useLibraryStore((state) => state.initialize)
  const [prompt, setPrompt] = useState(() => (
    window.localStorage.getItem(`supporduck-draft:${workspaceId ?? '_scratchpad'}`) ?? ''
  ))
  const [submitting, setSubmitting] = useState(false)
  const [batchOpen, setBatchOpen] = useState(false)
  const [batchSubmitting, setBatchSubmitting] = useState(false)
  const [saveRecipeOpen, setSaveRecipeOpen] = useState(false)
  const [organizationOpen, setOrganizationOpen] = useState(false)
  const batchTriggerRef = useRef<HTMLButtonElement>(null)

  const resolvedSize = size === 'custom' ? `${customWidth}x${customHeight}` : size
  const customSizeError = size === 'custom' ? validateCustomSize(customWidth, customHeight) : null
  const capabilityError = useMemo(() => {
    if (!capabilities) return null
    if (promptMode === 'direct' && !capabilities.imageBackend.directModel) {
      return 'gpt-image-2 is not available from the OAuth proxy.'
    }
    if (promptMode !== 'direct' && !capabilities.orchestratorModels.includes(orchestratorModel)) {
      return `${orchestratorModel} is not available from the OAuth proxy.`
    }
    if (!capabilities.image.formats.includes(format)) return `${format.toUpperCase()} is not supported by this image model.`
    if (!capabilities.image.backgrounds.includes(background as 'auto' | 'opaque')) {
      return `${background} background is not supported by the managed image backend.`
    }
    return null
  }, [background, capabilities, format, orchestratorModel, promptMode])
  const healthError = health && !health.ok
    ? health.oauth.error ?? 'OAuth proxy is unavailable.'
    : null
  const additionalInstructionsError = promptMode === 'preserve' &&
    useAdditionalOrchestratorInstructions && !additionalOrchestratorInstructions.trim()
    ? 'Enter additional orchestrator instructions or turn the option off.'
    : null
  const validationError = customSizeError ?? additionalInstructionsError ?? capabilityError ?? healthError

  const orchestratorModels = capabilities?.orchestratorModels
    ?? PARAM_OPTIONS.orchestratorModel.map((option) => option.value)
  const imageBackendLabel = promptMode === 'direct'
    ? capabilities?.imageBackend.directModel ?? 'gpt-image-2'
    : capabilities?.imageBackend.label ?? 'Managed by OpenAI'
  const organizationLabel = useMemo(() => {
    const selectedCollections = collections.filter((collection) => collectionIds.includes(collection.id))
    const selectedTags = tags.filter((tag) => tagIds.includes(tag.id))
    const parts = [
      ...selectedCollections.slice(0, 1).map((collection) => collection.name),
      selectedTags.length > 0 ? `${selectedTags.length} tag${selectedTags.length === 1 ? '' : 's'}` : null,
    ].filter((part): part is string => part !== null)
    if (selectedCollections.length > 1) parts[0] = `${selectedCollections.length} collections`
    return parts.length > 0 ? parts.join(' · ') : 'Organize output'
  }, [collectionIds, collections, tagIds, tags])

  useEffect(() => {
    void initializeLibrary()
  }, [initializeLibrary])

  const handlePromptChange = (value: string) => {
    setPrompt(value)
    window.localStorage.setItem(`supporduck-draft:${workspaceId ?? '_scratchpad'}`, value)
  }

  useEffect(() => {
    const handleRestore = (event: Event) => {
      const detail = (event as CustomEvent<ComposerRestoreEventDetail>).detail
      if (!detail || detail.workspaceId !== workspaceId) return

      const restored = detail.restore
      const params = useParamStore.getState()
      const sizeOption = PARAM_OPTIONS.size.some((option) => option.value === restored.size)
      const customSize = /^(\d+)x(\d+)$/.exec(restored.size)
      params.setPromptMode(restored.promptMode)
      params.setParam('orchestratorModel', restored.orchestratorModel)
      params.setParam('quality', restored.quality)
      params.setParam('format', restored.format)
      if (restored.moderation === 'low' || restored.moderation === 'auto') {
        params.setParam('moderation', restored.moderation)
      }
      params.setParam('background', restored.background)
      params.setParam('n', restored.n)
      params.setParam('encodingQuality', restored.encodingQuality ?? 90)
      params.setParam('useQualityGuide', restored.useQualityGuide)
      params.setParam('useStyleGuide', restored.useStyleGuide)
      params.setParam('useWebSearch', restored.useWebSearch)
      params.setParam(
        'additionalOrchestratorInstructions',
        restored.additionalOrchestratorInstructions ?? '',
      )
      params.setParam(
        'useAdditionalOrchestratorInstructions',
        Boolean(restored.additionalOrchestratorInstructions),
      )
      params.setParam('references', [])
      if (sizeOption) {
        params.setParam('size', restored.size)
      } else if (customSize) {
        params.setParam('size', 'custom')
        params.setParam('customWidth', Number(customSize[1]))
        params.setParam('customHeight', Number(customSize[2]))
      }
      setPrompt(restored.prompt)
    }

    window.addEventListener(COMPOSER_RESTORE_EVENT, handleRestore)
    return () => window.removeEventListener(COMPOSER_RESTORE_EVENT, handleRestore)
  }, [workspaceId])

  const currentParams = useCallback((approvedPrompt: string): GenerateParams => {
    const params = useParamStore.getState()
    const needsCompression = params.format === 'webp' || params.format === 'jpeg'
    return {
      quality: params.quality,
      size: resolvedSize,
      format: params.format,
      moderation: params.promptMode === 'direct'
        ? 'provider_default'
        : params.moderation === 'auto' ? 'auto' : 'low',
      background: params.background,
      ...(needsCompression ? { encodingQuality: params.encodingQuality } : {}),
      ...(params.references.length > 0 ? { references: params.references } : {}),
      n: params.n,
      orchestratorModel: params.orchestratorModel,
      useQualityGuide: params.useQualityGuide,
      useStyleGuide: params.useStyleGuide,
      useWebSearch: params.promptMode !== 'direct' && (
        capabilities?.tools.webSearch.supportedModes.includes(params.promptMode) ?? true
      ) && params.useWebSearch,
      ...(params.promptMode === 'preserve' && params.useAdditionalOrchestratorInstructions
        ? { additionalOrchestratorInstructions: params.additionalOrchestratorInstructions }
        : {}),
      tagIds: params.tagIds,
      collectionIds: params.collectionIds,
      promptMode: params.promptMode,
      approvedPrompt,
      enhancedPrompt: null,
    }
  }, [capabilities, resolvedSize])

  const handleSubmit = useCallback(async () => {
    if (!prompt.trim() || validationError || submitting || batchSubmitting) return
    setSubmitting(true)
    try {
      await addRequest(prompt, workspaceId, currentParams(prompt))
    } finally {
      setSubmitting(false)
    }
  }, [addRequest, batchSubmitting, currentParams, prompt, submitting, validationError, workspaceId])

  const handleBatchSubmit = useCallback(async (
    runs: number,
    dispatchPolicy: BatchDispatchPolicy,
  ) => {
    if (!prompt.trim() || validationError || submitting || batchSubmitting) return
    setBatchSubmitting(true)
    try {
      const batchId = await addBatchRequest(
        prompt,
        workspaceId,
        currentParams(prompt),
        runs,
        dispatchPolicy,
      )
      if (batchId) setBatchOpen(false)
    } finally {
      setBatchSubmitting(false)
    }
  }, [addBatchRequest, batchSubmitting, currentParams, prompt, submitting, validationError, workspaceId])

  return (
    <div className={styles.promptPanel}>
        <div className={styles.modelSelects}>
          <label className={styles.compactField}>
            <span>Image</span>
            <span className={styles.managedBackend}>{imageBackendLabel}</span>
          </label>
          <label className={styles.compactField}>
            <span>Orchestrator</span>
            <select
              className={styles.modelSelect}
              value={orchestratorModel}
              onChange={(event) => useParamStore.getState().setParam('orchestratorModel', event.target.value)}
              aria-label="Orchestrator model"
              title={promptMode === 'direct'
                ? 'Direct mode does not use an orchestrator'
                : 'Model that invokes the image generation tool'}
              disabled={promptMode === 'direct'}
            >
              {!orchestratorModels.includes(orchestratorModel) && (
                <option value={orchestratorModel}>{orchestratorModel} (unavailable)</option>
              )}
              {orchestratorModels.map((value) => <option key={value} value={value}>{value}</option>)}
            </select>
          </label>
        </div>
        <textarea
          className={styles.textarea}
          placeholder="Describe the image you want to generate..."
          rows={4}
          value={prompt}
          onChange={(event) => handlePromptChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
              event.preventDefault()
              void handleSubmit()
            }
          }}
        />
        <button
          className={styles.organizationButton}
          type="button"
          title="Choose collections and tags for generated images"
          onClick={() => setOrganizationOpen(true)}
        >
          <FolderOpen size={14} aria-hidden="true" />
          <span>{organizationLabel}</span>
        </button>
        <p className={styles.paramSummary}>
          {imageBackendLabel} · {resolvedSize.replace('x', '×')} · {quality} · {n} image{n === 1 ? '' : 's'}
        </p>
        {validationError && <p className={styles.validationError}>{validationError}</p>}
        <div className={styles.generateArea}>
          <div className={styles.generateActions}>
            <button
              className={styles.generateBtn}
              type="button"
              onClick={() => { void handleSubmit() }}
              disabled={!prompt.trim() || Boolean(validationError) || submitting || batchSubmitting}
            >
              {submitting && <LoaderCircle className={styles.generateSpinner} size={16} aria-hidden="true" />}
              {submitting ? 'Queuing...' : 'Generate'}
            </button>
            <button
              ref={batchTriggerRef}
              className={styles.batchBtn}
              type="button"
              aria-expanded={batchOpen}
              aria-haspopup="dialog"
              aria-controls="batch-generation-popover"
              title="Queue multiple runs"
              disabled={!prompt.trim() || Boolean(validationError) || submitting || batchSubmitting}
              onClick={() => setBatchOpen((open) => !open)}
            >
              <ListPlus size={15} aria-hidden="true" />
              <span>Batch…</span>
            </button>
            <button
              className={styles.saveRecipeBtn}
              type="button"
              aria-label="Save prompt and settings as recipe"
              title="Save prompt and settings as recipe"
              disabled={!prompt.trim() || Boolean(validationError) || submitting || batchSubmitting}
              onClick={() => setSaveRecipeOpen(true)}
            >
              <BookmarkPlus size={16} aria-hidden="true" />
            </button>
          </div>
          {batchOpen && (
            <BatchPopover
              imagesPerRun={n}
              maxConcurrent={settings?.maxConcurrent ?? 48}
              submitting={batchSubmitting}
              triggerRef={batchTriggerRef}
              onClose={() => setBatchOpen(false)}
              onSubmit={(runs, policy) => { void handleBatchSubmit(runs, policy) }}
            />
          )}
        </div>
        {saveRecipeOpen && (
          <SaveRecipeDialog
            originalPrompt={prompt}
            settings={toRecipeSettings({
              ...currentParams(prompt),
              referenceCount: useParamStore.getState().references.length,
            })}
            onClose={() => setSaveRecipeOpen(false)}
            onSaved={(recipe) => {
              setSaveRecipeOpen(false)
              showNotice(`Saved “${recipe.name}” to Recipes`, 'success')
            }}
          />
        )}
        {organizationOpen && (
          <OrganizationDialog
            title="Organize generated images"
            selectedTagIds={tagIds}
            selectedCollectionIds={collectionIds}
            onClose={() => setOrganizationOpen(false)}
            onSave={(selection) => {
              const params = useParamStore.getState()
              params.setParam('tagIds', selection.tagIds)
              params.setParam('collectionIds', selection.collectionIds)
              setOrganizationOpen(false)
            }}
          />
        )}
    </div>
  )
}
