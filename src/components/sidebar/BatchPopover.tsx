import { useEffect, useRef, useState, type RefObject } from 'react'
import { ListPlus, LoaderCircle, Minus, Plus, X } from 'lucide-react'
import {
  MAX_BATCH_RUNS,
  MIN_BATCH_RUNS,
  type BatchDispatchPolicy,
} from '../../shared/contracts.ts'
import styles from './BatchPopover.module.css'

const RUNS_STORAGE_KEY = 'supporduck-batch-runs'
const POLICY_STORAGE_KEY = 'supporduck-batch-dispatch'

function storedRuns(): number {
  const value = Number(window.localStorage.getItem(RUNS_STORAGE_KEY))
  return Number.isInteger(value) && value >= MIN_BATCH_RUNS && value <= MAX_BATCH_RUNS
    ? value
    : MIN_BATCH_RUNS
}

function storedPolicy(): BatchDispatchPolicy {
  return window.localStorage.getItem(POLICY_STORAGE_KEY) === 'run_by_run'
    ? 'run_by_run'
    : 'global'
}

type Props = {
  imagesPerRun: number
  maxConcurrent: number
  submitting: boolean
  triggerRef: RefObject<HTMLButtonElement | null>
  onClose: () => void
  onSubmit: (runs: number, policy: BatchDispatchPolicy) => void
}

/** Anchored controls for atomically queuing repeated generation runs. */
export function BatchPopover({
  imagesPerRun,
  maxConcurrent,
  submitting,
  triggerRef,
  onClose,
  onSubmit,
}: Props) {
  const [runs, setRuns] = useState(storedRuns)
  const [policy, setPolicy] = useState<BatchDispatchPolicy>(storedPolicy)
  const panel = useRef<HTMLDivElement>(null)
  const runsInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    runsInput.current?.focus()
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !submitting) onClose()
    }
    const closeOutside = (event: PointerEvent) => {
      const target = event.target as Node
      if (
        !submitting &&
        panel.current &&
        !panel.current.contains(target) &&
        !triggerRef.current?.contains(target)
      ) onClose()
    }
    window.addEventListener('keydown', closeOnEscape)
    window.addEventListener('pointerdown', closeOutside)
    return () => {
      window.removeEventListener('keydown', closeOnEscape)
      window.removeEventListener('pointerdown', closeOutside)
    }
  }, [onClose, submitting, triggerRef])

  const updateRuns = (value: number) => {
    const next = Math.max(MIN_BATCH_RUNS, Math.min(MAX_BATCH_RUNS, Math.trunc(value)))
    setRuns(next)
    window.localStorage.setItem(RUNS_STORAGE_KEY, String(next))
  }

  const updatePolicy = (value: BatchDispatchPolicy) => {
    setPolicy(value)
    window.localStorage.setItem(POLICY_STORAGE_KEY, value)
  }

  return (
    <div
      ref={panel}
      id="batch-generation-popover"
      className={styles.popover}
      role="dialog"
      aria-label="Batch generation"
    >
      <div className={styles.header}>
        <strong>Batch generation</strong>
        <button
          className={styles.iconButton}
          type="button"
          aria-label="Close batch generation"
          title="Close"
          disabled={submitting}
          onClick={onClose}
        >
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <div className={styles.field}>
        <label htmlFor="batch-runs">Runs</label>
        <div className={styles.stepper}>
          <button
            type="button"
            disabled={submitting || runs <= MIN_BATCH_RUNS}
            aria-label="Decrease batch runs"
            onClick={() => updateRuns(runs - 1)}
          >
            <Minus size={14} aria-hidden="true" />
          </button>
          <input
            ref={runsInput}
            id="batch-runs"
            type="number"
            min={MIN_BATCH_RUNS}
            max={MAX_BATCH_RUNS}
            value={runs}
            disabled={submitting}
            onChange={(event) => updateRuns(Number(event.target.value) || MIN_BATCH_RUNS)}
          />
          <button
            type="button"
            disabled={submitting || runs >= MAX_BATCH_RUNS}
            aria-label="Increase batch runs"
            onClick={() => updateRuns(runs + 1)}
          >
            <Plus size={14} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className={styles.field}>
        <span>Dispatch</span>
        <div className={styles.segmented} role="group" aria-label="Batch dispatch policy">
          <button
            className={policy === 'global' ? styles.segmentActive : ''}
            type="button"
            aria-pressed={policy === 'global'}
            title={`Use the global parallel image limit (${maxConcurrent})`}
            disabled={submitting}
            onClick={() => updatePolicy('global')}
          >
            Global ({maxConcurrent})
          </button>
          <button
            className={policy === 'run_by_run' ? styles.segmentActive : ''}
            type="button"
            aria-pressed={policy === 'run_by_run'}
            title="Release one run at a time"
            disabled={submitting}
            onClick={() => updatePolicy('run_by_run')}
          >
            Run by run
          </button>
        </div>
      </div>

      <output className={styles.summary}>
        {imagesPerRun} image{imagesPerRun === 1 ? '' : 's'} × {runs} runs
        <strong>{imagesPerRun * runs} total</strong>
      </output>

      <button
        className={styles.submit}
        type="button"
        disabled={submitting}
        onClick={() => onSubmit(runs, policy)}
      >
        {submitting
          ? <LoaderCircle className={styles.spinner} size={15} aria-hidden="true" />
          : <ListPlus size={15} aria-hidden="true" />}
        {submitting ? 'Queuing…' : `Queue ${runs} runs`}
      </button>
    </div>
  )
}
