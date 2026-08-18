import { useState, useEffect, useCallback } from 'react'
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

  const usage = meta?.usage as Record<string, unknown> | null

  return (
    <div className={styles.overlay}>
      <div className={styles.backdrop} onClick={onClose} />
      <div className={styles.panel}>
        {/* Header */}
        <div className={styles.header}>
          <span className={styles.title}>Image Info</span>
          <button className={styles.closeBtn} onClick={onClose} type="button" aria-label="Close">
            ✕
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
                <Param label="Model" value={meta.model as string} />
                <Param label="Quality" value={meta.quality as string} />
                <Param label="Size" value={meta.size as string} />
                <Param label="Mode" value={meta.mode as string} />
                <Param label="Format" value={meta.format as string} />
                <Param label="Background" value={(meta.background as string) || 'auto'} />
                <Param label="Moderation" value={meta.moderation as string} />
                {typeof meta.outputCompression === 'number' && (
                  <Param label="Compression" value={`${meta.outputCompression}%`} />
                )}
              </div>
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
  const [copied, setCopied] = useState(false)

  const handleCopy = useCallback(() => {
    navigator.clipboard.writeText(text).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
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
          title="Copy to clipboard"
        >
          {copied ? '✓' : '📋'}
        </button>
      </div>
      <div className={styles.promptBlock}>{text}</div>
    </div>
  )
}

/** Single parameter display. */
function Param({ label, value }: { label: string; value: string }) {
  return (
    <div className={styles.paramItem}>
      <span className={styles.paramLabel}>{label}</span>
      <span className={styles.paramValue}>{value || '—'}</span>
    </div>
  )
}
