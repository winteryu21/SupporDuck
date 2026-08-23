import { useRef, useState } from 'react'
import { Minus, Plus } from 'lucide-react'
import {
  MAX_IMAGE_CONCURRENCY,
  MAX_ORCHESTRATOR_INSTRUCTIONS_LENGTH,
  MIN_IMAGE_CONCURRENCY,
  type PromptMode,
} from '../../shared/contracts.ts'
import { useParamStore, PARAM_OPTIONS, validateCustomSize } from '../../stores/useParamStore.ts'
import { useRuntimeStore } from '../../stores/useRuntimeStore.ts'
import styles from './ParamPanel.module.css'

const MODE_TITLES: Record<PromptMode, string> = {
  direct: 'Send the prompt directly through OAuth Images without an orchestrator',
  preserve: 'Use an orchestrator instructed to relay the prompt verbatim',
  adaptive: 'Allow an orchestrator to interpret and enrich the prompt before generation',
}

/**
 * Parameter controls for image generation.
 * Rendered inside the collapsible "Parameters" section.
 */
export function ParamPanel() {
  const params = useParamStore()
  const { setParam, setPromptMode } = params
  const settings = useRuntimeStore((state) => state.settings)
  const capabilities = useRuntimeStore((state) => state.capabilities)
  const settingsSaving = useRuntimeStore((state) => state.settingsSaving)
  const updateMaxConcurrent = useRuntimeStore((state) => state.updateMaxConcurrent)
  const [settingsError, setSettingsError] = useState<string | null>(null)
  const concurrencyInput = useRef<HTMLInputElement>(null)

  const commitConcurrency = (value: number) => {
    if (!Number.isInteger(value) || value < MIN_IMAGE_CONCURRENCY || value > MAX_IMAGE_CONCURRENCY) {
      setSettingsError(`Enter a value from ${MIN_IMAGE_CONCURRENCY} to ${MAX_IMAGE_CONCURRENCY}`)
      return
    }
    setSettingsError(null)
    void updateMaxConcurrent(value).catch(() => {
      setSettingsError('Failed to update parallel image limit')
      if (concurrencyInput.current) {
        concurrencyInput.current.value = String(settings?.maxConcurrent ?? '')
      }
    })
  }

  const showCompression = params.format === 'webp' || params.format === 'jpeg'
  const webSearchSupported = params.promptMode !== 'direct' && (
    capabilities?.tools.webSearch.supportedModes.includes(params.promptMode) ?? true
  )
  return (
    <div className={styles.grid}>
      {/* Quality */}
      <div className={styles.field}>
        <label className={styles.label} htmlFor="param-quality">Quality</label>
        <select
          id="param-quality"
          className={styles.select}
          value={params.quality}
          onChange={(e) => setParam('quality', e.target.value as typeof params.quality)}
        >
          {PARAM_OPTIONS.quality.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
      </div>

      {/* Size */}
      <div className={params.size === 'custom' ? `${styles.field} ${styles.fieldFull}` : styles.field}>
        <label className={styles.label} htmlFor="param-size">Size</label>
        <select
          id="param-size"
          className={styles.select}
          value={params.size}
          onChange={(e) => setParam('size', e.target.value)}
        >
          {PARAM_OPTIONS.size.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
        {params.size === 'custom' && (() => {
          const err = validateCustomSize(params.customWidth, params.customHeight)
          return (
            <div className={styles.customSizeRow}>
              <input
                className={styles.sizeInput}
                type="number"
                min={16}
                max={3840}
                step={16}
                value={params.customWidth}
                onChange={(e) => setParam('customWidth', Number(e.target.value))}
                placeholder="W"
              />
              <span className={styles.sizeSeparator}>×</span>
              <input
                className={styles.sizeInput}
                type="number"
                min={16}
                max={3840}
                step={16}
                value={params.customHeight}
                onChange={(e) => setParam('customHeight', Number(e.target.value))}
                placeholder="H"
              />
              {err && <p className={styles.sizeError}>{err}</p>}
              {!err && (
                <p className={styles.sizeHint}>
                  {((params.customWidth * params.customHeight) / 1_000_000).toFixed(1)}MP
                </p>
              )}
            </div>
          )
        })()}
      </div>

      <div className={styles.field}>
        <label className={styles.label} htmlFor="param-format">Format</label>
        <select
          id="param-format"
          className={styles.select}
          value={params.format}
          onChange={(e) => {
            setParam('format', e.target.value as typeof params.format)
          }}
        >
          {PARAM_OPTIONS.format.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
      </div>

      {/* Background */}
      <div className={styles.field}>
        <label className={styles.label} htmlFor="param-bg">Background</label>
        <select
          id="param-bg"
          className={styles.select}
          value={params.background}
          onChange={(e) => setParam('background', e.target.value as typeof params.background)}
        >
          {PARAM_OPTIONS.background.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
      </div>

      {/* Moderation */}
      <div className={styles.field}>
        <label className={styles.label} htmlFor="param-moderation">Moderation</label>
        {params.promptMode === 'direct' ? (
          <output className={styles.readOnlyValue} id="param-moderation">Provider controlled</output>
        ) : (
          <select
            id="param-moderation"
            className={styles.select}
            value={params.moderation}
            onChange={(e) => setParam('moderation', e.target.value as 'low' | 'auto')}
          >
            {PARAM_OPTIONS.moderation.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
        )}
      </div>

      {/* Mode */}
      <div className={`${styles.field} ${styles.fieldFull}`}>
        <span className={styles.label}>Mode</span>
        <div className={styles.segmented} role="group" aria-label="Prompt mode">
          {PARAM_OPTIONS.mode.map((option) => (
            <button
              key={option.value}
              className={`${styles.segment} ${params.promptMode === option.value ? styles.segmentActive : ''}`}
              type="button"
              aria-pressed={params.promptMode === option.value}
              title={MODE_TITLES[option.value]}
              onClick={() => setPromptMode(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      {params.promptMode === 'preserve' && (
        <div className={`${styles.field} ${styles.fieldFull}`}>
          <label className={styles.switchRow}>
            <span className={styles.label}>Additional instructions</span>
            <input
              className={styles.switchInput}
              type="checkbox"
              role="switch"
              checked={params.useAdditionalOrchestratorInstructions}
              onChange={(event) => setParam('useAdditionalOrchestratorInstructions', event.target.checked)}
            />
            <span className={styles.switchTrack} aria-hidden="true" />
          </label>
          {params.useAdditionalOrchestratorInstructions && (
            <textarea
              className={styles.instructionsInput}
              aria-label="Additional orchestrator instructions"
              placeholder="Instructions appended to the Preserve policy..."
              rows={4}
              maxLength={MAX_ORCHESTRATOR_INSTRUCTIONS_LENGTH}
              value={params.additionalOrchestratorInstructions}
              onChange={(event) => setParam('additionalOrchestratorInstructions', event.target.value)}
            />
          )}
        </div>
      )}

      {/* Global queue concurrency */}
      <div className={styles.field}>
        <label className={styles.label} htmlFor="param-concurrency">Parallel images</label>
        <div className={styles.counterRow}>
          <button
            className={styles.counterBtn}
            type="button"
            disabled={!settings || settingsSaving || settings.maxConcurrent <= MIN_IMAGE_CONCURRENCY}
            onClick={() => commitConcurrency((settings?.maxConcurrent ?? MIN_IMAGE_CONCURRENCY) - 1)}
            aria-label="Decrease parallel image limit"
            title="Decrease parallel image limit"
          >
            <Minus size={15} aria-hidden="true" />
          </button>
          <input
            key={settings?.maxConcurrent ?? 'loading'}
            ref={concurrencyInput}
            id="param-concurrency"
            className={styles.counterInput}
            type="number"
            min={MIN_IMAGE_CONCURRENCY}
            max={MAX_IMAGE_CONCURRENCY}
            defaultValue={settings?.maxConcurrent ?? ''}
            disabled={!settings || settingsSaving}
            onBlur={(event) => {
              const value = Number(event.currentTarget.value)
              if (
                !Number.isInteger(value) ||
                value < MIN_IMAGE_CONCURRENCY ||
                value > MAX_IMAGE_CONCURRENCY
              ) {
                event.currentTarget.value = String(settings?.maxConcurrent ?? '')
              }
              commitConcurrency(value)
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.currentTarget.blur()
              }
            }}
          />
          <button
            className={styles.counterBtn}
            type="button"
            disabled={!settings || settingsSaving || settings.maxConcurrent >= MAX_IMAGE_CONCURRENCY}
            onClick={() => commitConcurrency((settings?.maxConcurrent ?? MIN_IMAGE_CONCURRENCY) + 1)}
            aria-label="Increase parallel image limit"
            title="Increase parallel image limit"
          >
            <Plus size={15} aria-hidden="true" />
          </button>
        </div>
        {settingsError && <p className={styles.sizeError} role="alert">{settingsError}</p>}
      </div>

      {/* Count */}
      <div className={styles.field}>
        <label className={styles.label} htmlFor="param-n">Count</label>
        <div className={styles.counterRow}>
          <button
            className={styles.counterBtn}
            type="button"
            disabled={params.n <= 1}
            onClick={() => setParam('n', Math.max(1, params.n - 1))}
            aria-label="Decrease image count"
            title="Decrease image count"
          >
            <Minus size={15} aria-hidden="true" />
          </button>
          <span className={styles.counterValue}>{params.n}</span>
          <button
            className={styles.counterBtn}
            type="button"
            disabled={params.n >= 8}
            onClick={() => setParam('n', Math.min(8, params.n + 1))}
            aria-label="Increase image count"
            title="Increase image count"
          >
            <Plus size={15} aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Compression (only for webp/jpeg) */}
      {showCompression && (
        <div className={`${styles.field} ${styles.fieldFull}`}>
          <label className={styles.label} htmlFor="param-compression">
            Encoding quality ({params.encodingQuality}%)
          </label>
          <input
            id="param-compression"
            className={styles.slider}
            type="range"
            min={25}
            max={100}
            value={params.encodingQuality}
            onChange={(e) => setParam('encodingQuality', Number(e.target.value))}
          />
        </div>
      )}

      {/* Adaptive prompt add-ons */}
      {params.promptMode === 'adaptive' && (
        <div className={`${styles.field} ${styles.fieldFull}`}>
          <span className={styles.label}>Enhancement guides</span>
          <label className={styles.checkRow}>
            <input
              type="checkbox"
              checked={params.useQualityGuide}
              onChange={(e) => setParam('useQualityGuide', e.target.checked)}
            />
            <span>Quality Guide</span>
          </label>
          <label className={styles.checkRow}>
            <input
              type="checkbox"
              checked={params.useStyleGuide}
              onChange={(e) => setParam('useStyleGuide', e.target.checked)}
            />
            <span>Style Guide</span>
          </label>
        </div>
      )}

      <div className={`${styles.field} ${styles.fieldFull}`}>
        <span className={styles.label}>Tools</span>
        <label
          className={`${styles.checkRow} ${webSearchSupported ? '' : styles.checkRowDisabled}`}
          title={webSearchSupported
            ? 'Allow optional web grounding before image generation'
            : 'Web Search requires Preserve or Adaptive mode'}
        >
          <input
            type="checkbox"
            aria-label="Web Search"
            checked={webSearchSupported && params.useWebSearch}
            disabled={!webSearchSupported}
            onChange={(event) => setParam('useWebSearch', event.target.checked)}
          />
          <span>Web Search</span>
          {!webSearchSupported && <span className={styles.checkMeta}>Responses only</span>}
        </label>
      </div>

      {/* Reset */}
      <div className={`${styles.field} ${styles.fieldFull}`}>
        <button
          className={styles.resetBtn}
          type="button"
          onClick={params.resetAll}
        >
          Reset to defaults
        </button>
      </div>
    </div>
  )
}
