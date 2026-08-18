import { useEffect, useRef } from 'react'
import { ImagePlus, LoaderCircle, X } from 'lucide-react'
import styles from './PromptReviewDialog.module.css'

export type PromptReviewPhase = 'loading' | 'ready' | 'error' | 'submitting'

type PromptReviewDialogProps = {
  originalPrompt: string
  enhancedPrompt: string
  phase: PromptReviewPhase
  error: string | null
  onEnhancedPromptChange: (value: string) => void
  onApprove: () => void
  onGenerateFaithfully: () => void
  onClose: () => void
}

/** Explicit review gate between Assisted enhancement and durable job creation. */
export function PromptReviewDialog({
  originalPrompt,
  enhancedPrompt,
  phase,
  error,
  onEnhancedPromptChange,
  onApprove,
  onGenerateFaithfully,
  onClose,
}: PromptReviewDialogProps) {
  const enhancedRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    const activeElement = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && phase !== 'submitting') onClose()
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      activeElement?.focus()
    }
  }, [onClose, phase])

  useEffect(() => {
    if (phase === 'ready') enhancedRef.current?.focus()
  }, [phase])

  return (
    <div
      className={styles.backdrop}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && phase !== 'submitting') onClose()
      }}
    >
      <section
        className={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="prompt-review-title"
        aria-describedby={error ? 'prompt-review-error' : undefined}
      >
        <header className={styles.header}>
          <h2 id="prompt-review-title">Review enhanced prompt</h2>
          <button
            className={styles.closeButton}
            type="button"
            onClick={onClose}
            disabled={phase === 'submitting'}
            aria-label="Close prompt review"
            title="Close prompt review"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </header>

        <div className={styles.content}>
          <label className={styles.promptField}>
            <span>Original</span>
            <textarea value={originalPrompt} readOnly rows={9} />
          </label>

          {phase === 'loading' ? (
            <div className={styles.pending} role="status" aria-live="polite">
              <LoaderCircle size={22} aria-hidden="true" />
              <span>Enhancing prompt...</span>
            </div>
          ) : phase === 'error' || (phase === 'submitting' && error) ? (
            <div className={styles.failure} id="prompt-review-error" role="alert">
              <strong>Enhancement stopped</strong>
              <span>{error}</span>
            </div>
          ) : (
            <label className={styles.promptField}>
              <span>Enhanced</span>
              <textarea
                ref={enhancedRef}
                value={enhancedPrompt}
                rows={9}
                onChange={(event) => onEnhancedPromptChange(event.target.value)}
                disabled={phase === 'submitting'}
              />
            </label>
          )}
        </div>

        <footer className={styles.actions}>
          <button
            className={styles.cancelButton}
            type="button"
            onClick={onClose}
            disabled={phase === 'submitting'}
          >
            Cancel
          </button>
          {(phase === 'error' || (phase === 'submitting' && error)) && (
            <button
              className={styles.secondaryButton}
              type="button"
              onClick={onGenerateFaithfully}
              disabled={phase === 'submitting'}
            >
              {phase === 'submitting' && (
                <LoaderCircle className={styles.spinner} size={16} aria-hidden="true" />
              )}
              <span>{phase === 'submitting' ? 'Queuing...' : 'Generate faithfully'}</span>
            </button>
          )}
          {(phase === 'ready' || (phase === 'submitting' && !error)) && (
            <button
              className={styles.primaryButton}
              type="button"
              onClick={onApprove}
              disabled={phase === 'submitting' || !enhancedPrompt.trim()}
            >
              {phase === 'submitting'
                ? <LoaderCircle className={styles.spinner} size={16} aria-hidden="true" />
                : <ImagePlus size={16} aria-hidden="true" />}
              <span>{phase === 'submitting' ? 'Queuing...' : 'Approve & Generate'}</span>
            </button>
          )}
        </footer>
      </section>
    </div>
  )
}
