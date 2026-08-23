import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronLeft, ChevronRight, Copy, FileDiff, X } from 'lucide-react'
import { diffPrompts, type PromptDiffPart } from '../../shared/prompt-diff.ts'
import styles from './PromptComparisonDialog.module.css'

type Props = {
  sentPrompt: string
  revisedPrompt: string
  imageNumber?: number
  runNumber?: number
  navigation?: {
    index: number
    total: number
    onNavigate: (index: number) => void
  }
  onClose: () => void
}

/** Compare the exact app-sent prompt with the provider-reported image prompt. */
export function PromptComparisonDialog({
  sentPrompt,
  revisedPrompt,
  imageNumber,
  runNumber,
  navigation,
  onClose,
}: Props) {
  const diff = useMemo(() => diffPrompts(sentPrompt, revisedPrompt), [revisedPrompt, sentPrompt])
  const contentRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    contentRef.current?.scrollTo({ top: 0 })
  }, [revisedPrompt])

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose()
      } else if (event.key === 'ArrowLeft' && navigation && navigation.index > 0) {
        event.preventDefault()
        navigation.onNavigate(navigation.index - 1)
      } else if (
        event.key === 'ArrowRight' &&
        navigation &&
        navigation.index < navigation.total - 1
      ) {
        event.preventDefault()
        navigation.onNavigate(navigation.index + 1)
      }
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [navigation, onClose])

  return (
    <div className={styles.overlay}>
      <button className={styles.backdrop} type="button" aria-label="Close prompt comparison" onClick={onClose} />
      <div className={styles.dialog} role="dialog" aria-modal="true" aria-labelledby="prompt-comparison-title">
        <div className={styles.header}>
          <div>
            <span className={styles.eyebrow}><FileDiff size={14} aria-hidden="true" />Revised by OpenAI</span>
            <h2 id="prompt-comparison-title">
              Prompt comparison
              {runNumber ? ` · Run ${runNumber}` : ''}
              {imageNumber ? ` · Image ${imageNumber}` : ''}
            </h2>
          </div>
          <div className={styles.headerActions}>
            {navigation && navigation.total > 1 && (
              <div className={styles.navigation} aria-label="Revised prompt navigation">
                <button
                  className={styles.iconButton}
                  type="button"
                  aria-label="Previous revised prompt"
                  title="Previous revised prompt"
                  disabled={navigation.index === 0}
                  onClick={() => navigation.onNavigate(navigation.index - 1)}
                >
                  <ChevronLeft size={16} aria-hidden="true" />
                </button>
                <span className={styles.navigationStatus} aria-live="polite">
                  {navigation.index + 1} of {navigation.total}
                </span>
                <button
                  className={styles.iconButton}
                  type="button"
                  aria-label="Next revised prompt"
                  title="Next revised prompt"
                  disabled={navigation.index === navigation.total - 1}
                  onClick={() => navigation.onNavigate(navigation.index + 1)}
                >
                  <ChevronRight size={16} aria-hidden="true" />
                </button>
              </div>
            )}
            <button className={styles.iconButton} type="button" aria-label="Close" title="Close" onClick={onClose}>
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        </div>
        <div ref={contentRef} className={styles.content}>
          <PromptDiffSection label="Sent to OpenAI" value={sentPrompt} parts={diff.sent} variant="sent" />
          <PromptDiffSection label="Revised by OpenAI" value={revisedPrompt} parts={diff.revised} variant="revised" />
        </div>
      </div>
    </div>
  )
}

function PromptDiffSection({
  label,
  value,
  parts,
  variant,
}: {
  label: string
  value: string
  parts: PromptDiffPart[]
  variant: 'sent' | 'revised'
}) {
  const [copied, setCopied] = useState(false)
  return (
    <section className={styles.section}>
      <div className={styles.sectionHeader}>
        <h3>{label}</h3>
        <button
          className={styles.iconButton}
          type="button"
          aria-label={`Copy ${label.toLowerCase()}`}
          title="Copy prompt"
          onClick={() => {
            void navigator.clipboard.writeText(value).then(() => {
              setCopied(true)
              window.setTimeout(() => setCopied(false), 1_500)
            })
          }}
        >
          {copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
        </button>
      </div>
      <div className={styles.prompt}>
        {parts.map((part, index) => part.changed
          ? <mark key={index} className={variant === 'sent' ? styles.removed : styles.added}>{part.text}</mark>
          : <span key={index}>{part.text}</span>)}
      </div>
    </section>
  )
}
