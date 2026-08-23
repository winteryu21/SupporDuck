import { useCallback, useEffect, useState } from 'react'
import { Check, Copy, X } from 'lucide-react'
import type { RequestItem } from '../../stores/useRequestStore.ts'
import { summarizePromptIntegrity } from '../../shared/prompt-integrity.ts'
import styles from './RequestInfoPanel.module.css'

type Props = {
  job: RequestItem
  groupedJobs?: RequestItem[]
  mode: string
  status: string
  progressSummary: string
  onClose: () => void
}

function sentenceCase(value: string): string {
  return value.length > 0 ? `${value[0].toUpperCase()}${value.slice(1)}` : value
}

function formatDate(timestamp: number): string {
  return new Date(timestamp).toLocaleString()
}

/** Slide-out panel for the selected request's prompt and generation parameters. */
export function RequestInfoPanel({ job, groupedJobs, mode, status, progressSummary, onClose }: Props) {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [onClose])

  const copyPrompt = useCallback(() => {
    navigator.clipboard.writeText(job.prompt)
      .then(() => {
        setCopyState('copied')
        window.setTimeout(() => setCopyState('idle'), 1_500)
      })
      .catch(() => {
        setCopyState('failed')
        window.setTimeout(() => setCopyState('idle'), 2_000)
      })
  }, [job.prompt])

  const moderation = job.request.moderation === 'provider_default'
    ? 'Provider controlled'
    : sentenceCase(job.request.moderation)
  const orchestrator = job.request.promptMode === 'direct'
    ? 'Not used'
    : job.request.orchestratorModel ?? 'Unknown'
  const integrity = summarizePromptIntegrity(groupedJobs ?? [job])

  return (
    <div className={styles.overlay}>
      <button
        className={styles.backdrop}
        type="button"
        aria-label="Close request information"
        onClick={onClose}
      />
      <div
        className={styles.panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby="request-details-title"
      >
        <div className={styles.header}>
          <div>
            <span className={styles.eyebrow}>
              {job.batch
                ? `Batch #${job.batch.seq} · Run ${job.batch.index + 1}`
                : `Request #${job.seq}`}
            </span>
            <h2 id="request-details-title">Request information</h2>
          </div>
          <button className={styles.iconButton} onClick={onClose} type="button" aria-label="Close">
            <X size={16} aria-hidden="true" />
          </button>
        </div>
        <div className={styles.content}>
          <section className={styles.section}>
            <div className={styles.sectionHeader}>
              <h3>Prompt</h3>
              <button
                className={styles.iconButton}
                type="button"
                onClick={copyPrompt}
                aria-label={copyState === 'failed' ? 'Copy failed' : 'Copy prompt'}
                title={copyState === 'failed' ? 'Copy failed' : 'Copy prompt'}
              >
                {copyState === 'copied'
                  ? <Check size={15} aria-hidden="true" />
                  : <Copy size={15} aria-hidden="true" />}
              </button>
            </div>
            {copyState !== 'idle' && (
              <span
                className={copyState === 'failed' ? styles.copyError : styles.copyStatus}
                role="status"
                aria-live="polite"
              >
                {copyState === 'copied' ? 'Copied' : 'Copy failed'}
              </span>
            )}
            <div className={styles.promptBlock}>{job.prompt}</div>
          </section>

          {job.request.enhancedPrompt && job.request.enhancedPrompt !== job.prompt && (
            <PromptSection label="Enhanced prompt" text={job.request.enhancedPrompt} />
          )}
          {job.request.approvedPrompt !== job.prompt && (
            <PromptSection label="Approved prompt" text={job.request.approvedPrompt} />
          )}
          {job.request.additionalOrchestratorInstructions && (
            <PromptSection
              label="Additional orchestrator instructions"
              text={job.request.additionalOrchestratorInstructions}
            />
          )}

          {integrity.applicable && (
            <section className={styles.section}>
              <h3>Prompt delivery</h3>
              <div className={styles.detailsGrid}>
                <Detail label="Sent" value="As written" />
                <Detail label="Images reported" value={String(integrity.completed)} />
                <Detail label="Reported unchanged" value={String(integrity.unchanged)} />
                <Detail label="Revised by OpenAI" value={String(integrity.revised)} />
                <Detail label="Revision not reported" value={String(integrity.notReported)} />
              </div>
            </section>
          )}

          <section className={styles.section}>
            <h3>Parameters</h3>
            <div className={styles.detailsGrid}>
              <Detail label="Status" value={status} />
              <Detail label="Progress" value={progressSummary} />
              <Detail label="Mode" value={mode} />
              <Detail label="Orchestrator" value={orchestrator} />
              <Detail label="Quality" value={sentenceCase(job.request.quality)} />
              <Detail
                label="Requested size"
                value={job.request.size === 'auto' ? 'Auto' : job.request.size.replace('x', '×')}
              />
              <Detail label="Format" value={job.request.format.toUpperCase()} />
              <Detail label="Images" value={String(job.request.n)} />
              <Detail label="Moderation" value={moderation} />
              <Detail label="Web Search" value={job.request.useWebSearch ? 'Allowed' : 'Off'} />
              <Detail label="Created" value={formatDate(job.createdAt)} />
              <Detail label="Request ID" value={job.id} />
            </div>
          </section>

          {job.error && (
            <section className={styles.section}>
              <h3>Error</h3>
              <p className={styles.error} role="alert">{job.error}</p>
            </section>
          )}
        </div>
      </div>
    </div>
  )
}

function PromptSection({ label, text }: { label: string; text: string }) {
  return (
    <section className={styles.section}>
      <h3>{label}</h3>
      <div className={styles.promptBlock}>{text}</div>
    </section>
  )
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div className={styles.detailItem}>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  )
}
