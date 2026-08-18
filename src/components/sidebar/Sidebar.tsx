import { useCallback, useEffect, useMemo, useState } from 'react'
import { LoaderCircle, Moon, Sun } from 'lucide-react'
import { CollapsibleSection } from './CollapsibleSection.tsx'
import { WorkspaceSelector } from './WorkspaceSelector.tsx'
import { RequestList } from './RequestList.tsx'
import { matchesRequestFilter, type RequestFilter } from './request-filter.ts'
import { ParamPanel } from './ParamPanel.tsx'
import { Gallery } from './Gallery.tsx'
import { ReferenceImages } from './ReferenceImages.tsx'
import { useRequestStore, type GenerateParams } from '../../stores/useRequestStore.ts'
import { useParamStore, PARAM_OPTIONS, validateCustomSize } from '../../stores/useParamStore.ts'
import { useRuntimeStore } from '../../stores/useRuntimeStore.ts'
import { useThemeStore } from '../../stores/useThemeStore.ts'
import { useWorkspaceStore } from '../../stores/useWorkspaceStore.ts'
import styles from './Sidebar.module.css'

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
  const mode = useParamStore((state) => state.mode)
  const model = useParamStore((state) => state.model)
  const imageModel = useParamStore((state) => state.imageModel)
  const n = useParamStore((state) => state.n)
  const [prompt, setPrompt] = useState(() => (
    window.localStorage.getItem(`supporduck-draft:${workspaceId ?? '_scratchpad'}`) ?? ''
  ))
  const [submitting, setSubmitting] = useState(false)

  const resolvedSize = size === 'custom' ? `${customWidth}x${customHeight}` : size
  const customSizeError = size === 'custom' ? validateCustomSize(customWidth, customHeight) : null
  const capabilityError = useMemo(() => {
    if (!capabilities) return null
    if (mode === 'auto' && !capabilities.textModels.includes(model)) {
      return `${model} is not available for prompt enhancement.`
    }
    if (!capabilities.imageModels.includes(imageModel)) return `${imageModel} is not available for image generation.`
    if (!capabilities.image.formats.includes(format)) return `${format.toUpperCase()} is not supported by this image model.`
    if (!capabilities.image.backgrounds.includes(background as 'auto' | 'opaque')) {
      return `${background} background is not supported by ${imageModel}.`
    }
    return null
  }, [background, capabilities, format, imageModel, mode, model])
  const healthError = health && !health.ok
    ? health.oauth.error ?? 'OAuth proxy is unavailable.'
    : null
  const validationError = customSizeError ?? capabilityError ?? healthError

  const textModels = capabilities?.textModels ?? PARAM_OPTIONS.model.map((option) => option.value)
  const imageModels = capabilities?.imageModels ?? PARAM_OPTIONS.imageModel.map((option) => option.value)

  const handlePromptChange = (value: string) => {
    setPrompt(value)
    window.localStorage.setItem(`supporduck-draft:${workspaceId ?? '_scratchpad'}`, value)
  }

  const handleSubmit = useCallback(async () => {
    if (!prompt.trim() || validationError || submitting) return
    const params = useParamStore.getState()
    const needsCompression = params.format === 'webp' || params.format === 'jpeg'
    const generateParams: GenerateParams = {
      quality: params.quality,
      size: resolvedSize,
      format: params.format,
      moderation: params.moderation,
      mode: params.mode,
      background: params.background,
      ...(needsCompression ? { outputCompression: params.outputCompression } : {}),
      ...(params.references.length > 0 ? { references: params.references } : {}),
      n: params.n,
      model: params.model,
      imageModel: params.imageModel,
      useQualityGuide: params.useQualityGuide,
      useStyleGuide: params.useStyleGuide,
    }
    setSubmitting(true)
    try {
      await addRequest(prompt.trim(), workspaceId, generateParams)
    } finally {
      setSubmitting(false)
    }
  }, [addRequest, prompt, resolvedSize, submitting, validationError, workspaceId])

  return (
    <div className={styles.promptPanel}>
      <div className={styles.modelSelects}>
        <label className={styles.compactField}>
          <span>Image</span>
          <select
            className={styles.modelSelect}
            value={imageModel}
            onChange={(event) => useParamStore.getState().setParam('imageModel', event.target.value)}
            aria-label="Image model"
          >
            {!imageModels.includes(imageModel) && <option value={imageModel}>{imageModel} (unavailable)</option>}
            {imageModels.map((value) => <option key={value} value={value}>{value}</option>)}
          </select>
        </label>
        <label className={styles.compactField}>
          <span>Prompt</span>
          <select
            className={styles.modelSelect}
            value={model}
            onChange={(event) => useParamStore.getState().setParam('model', event.target.value)}
            aria-label="Prompt enhancement model"
            disabled={mode === 'direct'}
          >
            {!textModels.includes(model) && <option value={model}>{model} (unavailable)</option>}
            {textModels.map((value) => <option key={value} value={value}>{value}</option>)}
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
        {imageModel} · {resolvedSize.replace('x', '×')} · {quality} · {n} image{n === 1 ? '' : 's'}
      </p>
      {validationError && <p className={styles.validationError}>{validationError}</p>}
      <button
        className={styles.generateBtn}
        type="button"
        onClick={() => { void handleSubmit() }}
        disabled={!prompt.trim() || Boolean(validationError) || submitting}
      >
        {submitting && <LoaderCircle className={styles.generateSpinner} size={16} aria-hidden="true" />}
        {submitting ? 'Queuing...' : 'Generate'}
      </button>
    </div>
  )
}
