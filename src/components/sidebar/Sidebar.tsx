import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { LoaderCircle, Moon, Sun } from 'lucide-react'
import { apiEnhancePrompt } from '../../api/client.ts'
import type { ErrorResponse } from '../../shared/contracts.ts'
import {
  PromptReviewDialog,
  type PromptReviewPhase,
} from '../common/PromptReviewDialog.tsx'
import { CollapsibleSection } from './CollapsibleSection.tsx'
import { WorkspaceSelector } from './WorkspaceSelector.tsx'
import { RequestList } from './RequestList.tsx'
import { matchesRequestFilter, type RequestFilter } from './request-filter.ts'
import { ParamPanel } from './ParamPanel.tsx'
import { Gallery } from './Gallery.tsx'
import { ReferenceImages } from './ReferenceImages.tsx'
import {
  COMPOSER_RESTORE_EVENT,
  useRequestStore,
  type GenerateParams,
} from '../../stores/useRequestStore.ts'
import { useParamStore, PARAM_OPTIONS, validateCustomSize } from '../../stores/useParamStore.ts'
import { useRuntimeStore } from '../../stores/useRuntimeStore.ts'
import { useThemeStore } from '../../stores/useThemeStore.ts'
import { useWorkspaceStore } from '../../stores/useWorkspaceStore.ts'
import styles from './Sidebar.module.css'

type PendingGenerateParams = Omit<
  GenerateParams,
  'approvedPrompt' | 'enhancedPrompt' | 'promptMode'
>

type PromptReviewState = {
  originalPrompt: string
  enhancedPrompt: string
  enhancerOutput: string | null
  params: PendingGenerateParams
  phase: PromptReviewPhase
  error: string | null
}

type ComposerRestore = NonNullable<ErrorResponse['restore']>

/** Left sidebar containing workspace, generation controls, requests, and gallery. */
export function Sidebar() {
  const activeId = useWorkspaceStore((state) => state.activeId)
  const requests = useRequestStore((state) => state.requests)
  const initializeWorkspace = useRequestStore((state) => state.initializeWorkspace)
  const notice = useRequestStore((state) => state.notice)
  const clearNotice = useRequestStore((state) => state.clearNotice)
  const initializeRuntime = useRuntimeStore((state) => state.initialize)
  const theme = useThemeStore((state) => state.theme)
  const toggleTheme = useThemeStore((state) => state.toggleTheme)
  const [requestFilter, setRequestFilter] = useState<RequestFilter>('active')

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

  const counts = useMemo(() => ({
    active: requests.filter((item) => matchesRequestFilter(item, 'active')).length,
    completed: requests.filter((item) => matchesRequestFilter(item, 'completed')).length,
    failed: requests.filter((item) => matchesRequestFilter(item, 'failed')).length,
  }), [requests])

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
        <CollapsibleSection title={`Requests (${requests.length})`} defaultOpen>
          <div className={styles.requestTabs} role="tablist" aria-label="Request status">
            {(['active', 'completed', 'failed'] as const).map((filter) => (
              <button
                key={filter}
                className={`${styles.requestTab} ${requestFilter === filter ? styles.requestTabActive : ''}`}
                type="button"
                role="tab"
                aria-selected={requestFilter === filter}
                onClick={() => setRequestFilter(filter)}
              >
                <span>{filter[0].toUpperCase() + filter.slice(1)}</span>
                <span className={styles.countBadge}>{counts[filter]}</span>
              </button>
            ))}
          </div>
          <RequestList filter={requestFilter} />
        </CollapsibleSection>

        <CollapsibleSection title="Reference Images" defaultOpen>
          <ReferenceImages />
        </CollapsibleSection>

        <CollapsibleSection title="Parameters">
          <ParamPanel />
        </CollapsibleSection>

        <CollapsibleSection title="Gallery" defaultOpen>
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
  const capabilities = useRuntimeStore((state) => state.capabilities)
  const health = useRuntimeStore((state) => state.health)
  const quality = useParamStore((state) => state.quality)
  const size = useParamStore((state) => state.size)
  const customWidth = useParamStore((state) => state.customWidth)
  const customHeight = useParamStore((state) => state.customHeight)
  const format = useParamStore((state) => state.format)
  const background = useParamStore((state) => state.background)
  const promptMode = useParamStore((state) => state.promptMode)
  const orchestratorModel = useParamStore((state) => state.orchestratorModel)
  const n = useParamStore((state) => state.n)
  const [prompt, setPrompt] = useState(() => (
    window.localStorage.getItem(`supporduck-draft:${workspaceId ?? '_scratchpad'}`) ?? ''
  ))
  const [submitting, setSubmitting] = useState(false)
  const [review, setReview] = useState<PromptReviewState | null>(null)
  const enhancerController = useRef<AbortController | null>(null)

  useEffect(() => () => enhancerController.current?.abort(), [])

  const resolvedSize = size === 'custom' ? `${customWidth}x${customHeight}` : size
  const customSizeError = size === 'custom' ? validateCustomSize(customWidth, customHeight) : null
  const capabilityError = useMemo(() => {
    if (!capabilities) return null
    if (!capabilities.imageBackend.model) {
      return 'gpt-image-2 is not available from the OAuth proxy.'
    }
    if (promptMode === 'assisted' && !capabilities.orchestratorModels.includes(orchestratorModel)) {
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
  const validationError = customSizeError ?? capabilityError ?? healthError

  const orchestratorModels = capabilities?.orchestratorModels
    ?? PARAM_OPTIONS.orchestratorModel.map((option) => option.value)
  const imageBackendLabel = capabilities?.imageBackend.label ?? 'gpt-image-2'

  const handlePromptChange = (value: string) => {
    setPrompt(value)
    window.localStorage.setItem(`supporduck-draft:${workspaceId ?? '_scratchpad'}`, value)
  }

  useEffect(() => {
    const handleRestore = (event: Event) => {
      const detail = (event as CustomEvent<{
        workspaceId: string | null
        restore: ComposerRestore
      }>).detail
      if (!detail || detail.workspaceId !== workspaceId) return

      const restored = detail.restore
      const params = useParamStore.getState()
      const sizeOption = PARAM_OPTIONS.size.some((option) => option.value === restored.size)
      const customSize = /^(\d+)x(\d+)$/.exec(restored.size)
      params.setParam('promptMode', restored.promptMode)
      params.setParam('orchestratorModel', restored.orchestratorModel)
      params.setParam('quality', restored.quality)
      params.setParam('format', restored.format)
      params.setParam('moderation', restored.moderation)
      params.setParam('background', restored.background)
      params.setParam('n', restored.n)
      params.setParam('encodingQuality', restored.encodingQuality ?? 90)
      params.setParam('useQualityGuide', restored.useQualityGuide)
      params.setParam('useStyleGuide', restored.useStyleGuide)
      if (sizeOption) {
        params.setParam('size', restored.size)
      } else if (customSize) {
        params.setParam('size', 'custom')
        params.setParam('customWidth', Number(customSize[1]))
        params.setParam('customHeight', Number(customSize[2]))
      }
      setPrompt(restored.prompt)
      setReview(null)
    }

    window.addEventListener(COMPOSER_RESTORE_EVENT, handleRestore)
    return () => window.removeEventListener(COMPOSER_RESTORE_EVENT, handleRestore)
  }, [workspaceId])

  const handleSubmit = useCallback(async () => {
    if (!prompt.trim() || validationError || submitting || review) return
    const params = useParamStore.getState()
    const needsCompression = params.format === 'webp' || params.format === 'jpeg'
    const pendingParams: PendingGenerateParams = {
      quality: params.quality,
      size: resolvedSize,
      format: params.format,
      moderation: params.moderation,
      background: params.background,
      ...(needsCompression ? { encodingQuality: params.encodingQuality } : {}),
      ...(params.references.length > 0 ? { references: params.references } : {}),
      n: params.n,
      orchestratorModel: params.orchestratorModel,
      useQualityGuide: params.useQualityGuide,
      useStyleGuide: params.useStyleGuide,
    }

    if (params.promptMode === 'assisted') {
      const controller = new AbortController()
      enhancerController.current = controller
      setSubmitting(true)
      setReview({
        originalPrompt: prompt,
        enhancedPrompt: '',
        enhancerOutput: null,
        params: pendingParams,
        phase: 'loading',
        error: null,
      })
      try {
        const response = await apiEnhancePrompt({
          prompt,
          orchestratorModel: params.orchestratorModel,
          useQualityGuide: params.useQualityGuide,
          useStyleGuide: params.useStyleGuide,
        }, controller.signal)
        setReview((current) => current && current.originalPrompt === prompt
          ? {
              ...current,
              enhancedPrompt: response.enhancedPrompt,
              enhancerOutput: response.enhancedPrompt,
              phase: 'ready',
            }
          : current)
      } catch (error) {
        if (!(error instanceof DOMException && error.name === 'AbortError')) {
          const message = error instanceof Error ? error.message : 'Prompt enhancement failed'
          setReview((current) => current && current.originalPrompt === prompt
            ? { ...current, phase: 'error', error: message }
            : current)
        }
      } finally {
        if (enhancerController.current === controller) enhancerController.current = null
        setSubmitting(false)
      }
      return
    }

    setSubmitting(true)
    try {
      await addRequest(prompt, workspaceId, {
        ...pendingParams,
        promptMode: 'faithful',
        approvedPrompt: prompt,
        enhancedPrompt: null,
      })
    } finally {
      setSubmitting(false)
    }
  }, [addRequest, prompt, resolvedSize, review, submitting, validationError, workspaceId])

  const closeReview = useCallback(() => {
    enhancerController.current?.abort()
    enhancerController.current = null
    setReview(null)
    setSubmitting(false)
  }, [])

  const approveReview = useCallback(async () => {
    if (!review || review.phase !== 'ready' || !review.enhancedPrompt.trim()) return
    setReview({ ...review, phase: 'submitting' })
    const id = await addRequest(review.originalPrompt, workspaceId, {
      ...review.params,
      promptMode: 'assisted',
      enhancedPrompt: review.enhancerOutput,
      approvedPrompt: review.enhancedPrompt,
    })
    if (id) setReview(null)
    else setReview({ ...review, phase: 'ready' })
  }, [addRequest, review, workspaceId])

  const generateFaithfully = useCallback(async () => {
    if (!review || review.phase !== 'error') return
    setReview({ ...review, phase: 'submitting' })
    const id = await addRequest(review.originalPrompt, workspaceId, {
      ...review.params,
      promptMode: 'faithful',
      enhancedPrompt: null,
      approvedPrompt: review.originalPrompt,
      useQualityGuide: false,
      useStyleGuide: false,
    })
    if (id) setReview(null)
    else setReview({ ...review, phase: 'error' })
  }, [addRequest, review, workspaceId])

  return (
    <>
      <div className={styles.promptPanel}>
        <div className={styles.modelSelects}>
          <label className={styles.compactField}>
            <span>Image</span>
            <span className={styles.managedBackend}>{imageBackendLabel}</span>
          </label>
          <label className={styles.compactField}>
            <span>Enhancer</span>
            <select
              className={styles.modelSelect}
              value={orchestratorModel}
              onChange={(event) => useParamStore.getState().setParam('orchestratorModel', event.target.value)}
              aria-label="Enhancer model"
              title="Used for Assisted prompt enhancement"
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
        <p className={styles.paramSummary}>
          {imageBackendLabel} · {resolvedSize.replace('x', '×')} · {quality} · {n} image{n === 1 ? '' : 's'}
        </p>
        {validationError && <p className={styles.validationError}>{validationError}</p>}
        <button
          className={styles.generateBtn}
          type="button"
          onClick={() => { void handleSubmit() }}
          disabled={!prompt.trim() || Boolean(validationError) || submitting}
        >
          {submitting && <LoaderCircle className={styles.generateSpinner} size={16} aria-hidden="true" />}
          {submitting
            ? review?.phase === 'loading' ? 'Enhancing...' : 'Queuing...'
            : promptMode === 'assisted' ? 'Review & Generate' : 'Generate'}
        </button>
      </div>
      {review && (
        <PromptReviewDialog
          originalPrompt={review.originalPrompt}
          enhancedPrompt={review.enhancedPrompt}
          phase={review.phase}
          error={review.error}
          onEnhancedPromptChange={(value) => setReview((current) => (
            current ? { ...current, enhancedPrompt: value } : current
          ))}
          onApprove={() => { void approveReview() }}
          onGenerateFaithfully={() => { void generateFaithfully() }}
          onClose={closeReview}
        />
      )}
    </>
  )
}
