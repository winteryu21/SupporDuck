import { useState, useEffect, useCallback } from 'react'
import { Check, Copy, X } from 'lucide-react'
import { apiLoadImageMeta } from '../../api/client.ts'
import styles from './ImageInfoPanel.module.css'

type Props = {
  workspaceId: string | null
  filename: string
  onClose: () => void
}

/** Format a Unix timestamp to locale string. */
function fmtDate(ts: unknown): string {
  if (typeof ts !== 'number') return '—'
  return new Date(ts).toLocaleString()
}

/** Format a number with commas. */
function fmtNum(n: unknown): string {
  if (typeof n !== 'number') return '—'
  return n.toLocaleString()
}

/**
 * Slide-out panel showing the full JSON sidecar metadata
 * for the currently viewed image.
 */
export function ImageInfoPanel({ workspaceId, filename, onClose }: Props) {
  const requestKey = `${workspaceId ?? '_scratchpad'}:${filename}`
  const [loadState, setLoadState] = useState<{
    key: string
    meta: Record<string, unknown> | null
    error: string | null
  }>({ key: requestKey, meta: null, error: null })

  useEffect(() => {
    let cancelled = false
    apiLoadImageMeta(workspaceId, filename)
      .then((meta) => {
        if (!cancelled) setLoadState({ key: requestKey, meta, error: null })
      })
      .catch((error: unknown) => {
        if (cancelled) return
        const message = error instanceof Error ? error.message : 'Failed to load image metadata'
        setLoadState({ key: requestKey, meta: null, error: message })
      })
    return () => { cancelled = true }
  }, [workspaceId, filename, requestKey])

  const isCurrent = loadState.key === requestKey
  const meta = isCurrent ? loadState.meta : null
  const error = isCurrent ? loadState.error : null

  const usage = meta?.usage && typeof meta.usage === 'object'
    ? meta.usage as Record<string, unknown>
    : null
  const requested = meta?.requested && typeof meta.requested === 'object'
    ? meta.requested as Record<string, unknown>
    : null
  const actual = meta?.actual && typeof meta.actual === 'object'
    ? meta.actual as Record<string, unknown>
    : null
  const actualSize = typeof actual?.width === 'number' && typeof actual.height === 'number'
    ? `${actual.width}×${actual.height}`
    : 'Unknown'
  const warnings = Array.isArray(meta?.warningCodes)
    ? meta.warningCodes.filter((warning): warning is string => typeof warning === 'string')
    : []

  return (
    <div className={styles.overlay}>
      <div className={styles.backdrop} onClick={onClose} />
      <div className={styles.panel}>
        {/* Header */}
        <div className={styles.header}>
          <span className={styles.title}>Image Info</span>
          <button className={styles.closeBtn} onClick={onClose} type="button" aria-label="Close">
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        {/* Content */}
        {error && <div className={styles.error}>{error}</div>}
        {!meta && !error && <div className={styles.loading}>Loading...</div>}
        {meta && (
          <div className={styles.content}>
            {/* User Prompt */}
            <PromptSection
              label="User Prompt"
              text={(meta.userPrompt as string) || '—'}
            />

            {/* Prompt (sent to API) */}
            {typeof meta.prompt === 'string' && meta.prompt !== meta.userPrompt && (
              <PromptSection
                label="Prompt (sent to API)"
                text={(meta.prompt as string) || '—'}
              />
            )}

            {/* Revised Prompt */}
            {typeof meta.revisedPrompt === 'string' && meta.revisedPrompt.length > 0 && (
              <PromptSection
                label="Revised Prompt (by LLM)"
                text={meta.revisedPrompt as string}
              />
            )}

            {/* Generation Parameters */}
            <div className={styles.section}>
              <span className={styles.sectionLabel}>Parameters</span>
              <div className={styles.paramsGrid}>
                <Param label="Prompt Model" value={(requested?.model as string) || (meta.model as string)} />
                <Param label="Image Model" value={(actual?.model as string) || (requested?.imageModel as string) || (meta.imageModel as string)} />
                <Param label="Quality" value={meta.quality as string} />
                <Param label="Requested Size" value={(requested?.size as string) || (meta.size as string)} />
                <Param label="Actual Size" value={actualSize} warning={warnings.includes('OUTPUT_SIZE_MISMATCH')} />
                <Param label="Mode" value={meta.mode as string} />
                <Param label="Requested Format" value={(requested?.format as string) || (meta.format as string)} />
                <Param label="Actual Format" value={(actual?.format as string) || (meta.format as string)} warning={warnings.includes('OUTPUT_FORMAT_MISMATCH')} />
                <Param label="Background" value={(meta.background as string) || 'auto'} />
                <Param label="Moderation" value={meta.moderation as string} />
                {typeof meta.outputCompression === 'number' && (
                  <Param label="Compression" value={`${meta.outputCompression}%`} />
                )}
              </div>
              {warnings.length > 0 && (
                <p className={styles.warning} role="status">
                  The provider output differs from the request. The original image was preserved unchanged.
                </p>
              )}
            </div>

            {/* Usage */}
            {usage !== null && (
              <div className={styles.section}>
                <span className={styles.sectionLabel}>Usage</span>
                <div className={styles.usageGrid}>
                  <Param label="Input" value={fmtNum(usage.input_tokens)} />
                  <Param label="Output" value={fmtNum(usage.output_tokens)} />
                  <Param label="Total" value={fmtNum(usage.total_tokens)} />
                </div>
              </div>
            )}

            {/* Metadata */}
            <div className={styles.section}>
              <span className={styles.sectionLabel}>Metadata</span>
              <div className={styles.paramsGrid}>
                <Param label="Created" value={fmtDate(meta.createdAt)} />
                <Param label="Filename" value={meta.filename as string} />
                {typeof meta.webSearchCalls === 'number' && (
                  <Param label="Web Searches" value={String(meta.webSearchCalls)} />
                )}
                {typeof meta.responseId === 'string' && meta.responseId.length > 0 && (
                  <Param label="Response ID" value={meta.responseId.slice(-12)} />
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

/** Prompt section with copy button. */
function PromptSection({ label, text }: { label: string; text: string }) {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')

  const handleCopy = useCallback(() => {
    navigator.clipboard.writeText(text)
      .then(() => {
        setCopyState('copied')
        setTimeout(() => setCopyState('idle'), 1500)
      })
      .catch(() => {
        setCopyState('failed')
        setTimeout(() => setCopyState('idle'), 2000)
      })
  }, [text])

  return (
    <div className={styles.section}>
      <div className={styles.sectionHeader}>
        <span className={styles.sectionLabel}>{label}</span>
        <button
          className={styles.copyBtn}
          type="button"
          onClick={handleCopy}
          title={copyState === 'failed' ? 'Copy failed' : 'Copy to clipboard'}
          aria-label={copyState === 'failed' ? 'Copy failed' : 'Copy to clipboard'}
        >
          {copyState === 'copied'
            ? <Check size={14} aria-hidden="true" />
            : <Copy size={14} aria-hidden="true" />}
        </button>
      </div>
      {copyState === 'failed' && <span className={styles.copyError} role="alert" aria-live="polite">Copy failed</span>}
      <div className={styles.promptBlock}>{text}</div>
    </div>
  )
}

/** Single parameter display. */
function Param({ label, value, warning = false }: { label: string; value: string; warning?: boolean }) {
  return (
    <div className={styles.paramItem}>
      <span className={styles.paramLabel}>{label}</span>
      <span className={`${styles.paramValue} ${warning ? styles.paramWarning : ''}`}>{value || '—'}</span>
    </div>
  )
}
