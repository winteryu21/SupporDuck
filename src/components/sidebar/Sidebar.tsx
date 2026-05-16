import { CollapsibleSection } from './CollapsibleSection.tsx'
import { WorkspaceSelector } from './WorkspaceSelector.tsx'
import { RequestList } from './RequestList.tsx'
import { ParamPanel } from './ParamPanel.tsx'
import { Gallery } from './Gallery.tsx'
import { ReferenceImages } from './ReferenceImages.tsx'
import { useRequestStore } from '../../stores/useRequestStore.ts'
import { useParamStore, PARAM_OPTIONS, validateCustomSize } from '../../stores/useParamStore.ts'
import { useWorkspaceStore } from '../../stores/useWorkspaceStore.ts'
import { useState, useCallback } from 'react'
import styles from './Sidebar.module.css'

/**
 * Left sidebar containing all controls.
 * Sections: Logo, Workspace, Prompt, Requests, Reference Images, Parameters, History.
 */
export function Sidebar() {
  const addRequest = useRequestStore((s) => s.addRequest)
  const activeId = useWorkspaceStore((s) => s.activeId)
  // Only subscribe to model selectors (for the header) — other params read on-demand
  const model = useParamStore((s) => s.model)
  const imageModel = useParamStore((s) => s.imageModel)
  const setParam = useParamStore((s) => s.setParam)
  const [prompt, setPrompt] = useState('')

  /** Read params snapshot on submit — avoids subscribing to every param change. */
  const handleSubmit = useCallback(() => {
    if (!prompt.trim()) return

    const params = useParamStore.getState()

    // Resolve size: custom → WxH string
    let resolvedSize = params.size
    if (params.size === 'custom') {
      const err = validateCustomSize(params.customWidth, params.customHeight)
      if (err) return // Block submit if custom size is invalid
      resolvedSize = `${params.customWidth}x${params.customHeight}`
    }

    const needsCompression = params.format === 'webp' || params.format === 'jpeg'
    addRequest(prompt.trim(), activeId, {
      quality: params.quality,
      size: resolvedSize,
      moderation: params.moderation,
      mode: params.mode,
      background: params.background,
      ...(needsCompression && { outputCompression: params.outputCompression }),
      ...(params.references.length > 0 && { references: params.references }),
      n: params.n,
      model: params.model,
      imageModel: params.imageModel,
      useQualityGuide: params.useQualityGuide,
      useStyleGuide: params.useStyleGuide,
    })
  }, [prompt, activeId, addRequest])

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault()
      handleSubmit()
    }
  }

  return (
    <div className={styles.container}>
      {/* ── Fixed header ── */}
      <div className={styles.header}>
        <span className={styles.logo}>🦆</span>
        <h1 className={styles.title}>SupporDuck</h1>
        <div className={styles.modelSelects}>
          <select
            className={styles.modelSelect}
            value={imageModel}
            onChange={(e) => setParam('imageModel', e.target.value)}
            aria-label="Image Model"
            title="Image generation model"
          >
            {PARAM_OPTIONS.imageModel.map((opt) => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </select>
          <select
            className={styles.modelSelect}
            value={model}
            onChange={(e) => setParam('model', e.target.value)}
            aria-label="Orchestrator Model"
            title="Orchestrator LLM"
          >
            {PARAM_OPTIONS.model.map((opt) => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </select>
        </div>
      </div>

      {/* ── Workspace selector (always visible) ── */}
      <WorkspaceSelector />

      {/* ── Scrollable sections ── */}
      <div className={styles.sections}>
        <CollapsibleSection title="Prompt" defaultOpen>
          <div className={styles.promptArea}>
            <textarea
              className={styles.textarea}
              placeholder="Describe the image you want to generate..."
              rows={4}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={handleKeyDown}
            />
            <button
              className={styles.generateBtn}
              type="button"
              onClick={handleSubmit}
              disabled={!prompt.trim()}
            >
              Generate
            </button>
          </div>
        </CollapsibleSection>

        <CollapsibleSection title="Queue" defaultOpen>
          <RequestList filter="active" />
        </CollapsibleSection>

        <CollapsibleSection title="Completed" defaultOpen>
          <RequestList filter="finished" />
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

      {/* ── Fixed footer ── */}
      <div className={styles.footer}>
        <button className={styles.themeToggle} type="button" aria-label="Toggle theme">
          ☾
        </button>
      </div>
    </div>
  )
}
