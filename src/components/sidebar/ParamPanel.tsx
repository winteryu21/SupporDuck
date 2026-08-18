import { useParamStore, PARAM_OPTIONS, validateCustomSize } from '../../stores/useParamStore.ts'
import styles from './ParamPanel.module.css'

/**
 * Parameter controls for image generation.
 * Rendered inside the collapsible "Parameters" section.
 */
export function ParamPanel() {
  const params = useParamStore()
  const { setParam } = params

  const showCompression = params.format === 'webp' || params.format === 'jpeg'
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
          {params.background === 'transparent' && (
            <option value="transparent" disabled>Transparent (not supported by gpt-image-2)</option>
          )}
          {PARAM_OPTIONS.background.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
        {params.background === 'transparent' && (
          <p className={styles.sizeError}>Choose Auto or Opaque before generating.</p>
        )}
      </div>

      {/* Moderation */}
      <div className={styles.field}>
        <label className={styles.label} htmlFor="param-mod">Moderation</label>
        <select
          id="param-mod"
          className={styles.select}
          value={params.moderation}
          onChange={(e) => setParam('moderation', e.target.value as typeof params.moderation)}
        >
          {PARAM_OPTIONS.moderation.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
      </div>

      {/* Mode */}
      <div className={styles.field}>
        <label className={styles.label} htmlFor="param-mode">Mode</label>
        <select
          id="param-mode"
          className={styles.select}
          value={params.mode}
          onChange={(e) => setParam('mode', e.target.value as 'auto' | 'direct')}
        >
          {PARAM_OPTIONS.mode.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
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
          >
            −
          </button>
          <span className={styles.counterValue}>{params.n}</span>
          <button
            className={styles.counterBtn}
            type="button"
            disabled={params.n >= 8}
            onClick={() => setParam('n', Math.min(8, params.n + 1))}
          >
            +
          </button>
        </div>
      </div>

      {/* Compression (only for webp/jpeg) */}
      {showCompression && (
        <div className={`${styles.field} ${styles.fieldFull}`}>
          <label className={styles.label} htmlFor="param-compression">
            Compression ({params.outputCompression}%)
          </label>
          <input
            id="param-compression"
            className={styles.slider}
            type="range"
            min={25}
            max={100}
            value={params.outputCompression}
            onChange={(e) => setParam('outputCompression', Number(e.target.value))}
          />
        </div>
      )}

      {/* Developer prompt add-ons */}
      <div className={`${styles.field} ${styles.fieldFull}`}>
        <label className={styles.label}>Developer Guides</label>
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
