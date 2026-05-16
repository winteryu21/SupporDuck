import { useState, useEffect } from 'react'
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
  const [meta, setMeta] = useState<Record<string, unknown> | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setMeta(null)
    setError(null)
    apiLoadImageMeta(workspaceId, filename)
      .then(setMeta)
      .catch((e) => setError(e.message))
  }, [workspaceId, filename])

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
            <div className={styles.section}>
              <span className={styles.sectionLabel}>User Prompt</span>
              <div className={styles.promptBlock}>
                {(meta.userPrompt as string) || '—'}
              </div>
            </div>

            {/* Prompt (sent to API) */}
            {meta.prompt !== meta.userPrompt && (
              <div className={styles.section}>
                <span className={styles.sectionLabel}>Prompt (sent to API)</span>
                <div className={styles.promptBlock}>
                  {(meta.prompt as string) || '—'}
                </div>
              </div>
            )}

            {/* Revised Prompt */}
            {meta.revisedPrompt && (
              <div className={styles.section}>
                <span className={styles.sectionLabel}>Revised Prompt (by LLM)</span>
                <div className={styles.promptBlock}>
                  {meta.revisedPrompt as string}
                </div>
              </div>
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
                {meta.outputCompression != null && (
                  <Param label="Compression" value={`${meta.outputCompression}%`} />
                )}
              </div>
            </div>

            {/* Usage */}
            {usage && (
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
                {meta.webSearchCalls != null && (
                  <Param label="Web Searches" value={String(meta.webSearchCalls)} />
                )}
                {meta.responseId && (
                  <Param label="Response ID" value={(meta.responseId as string).slice(-12)} />
                )}
              </div>
            </div>
          </div>
        )}
      </div>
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
