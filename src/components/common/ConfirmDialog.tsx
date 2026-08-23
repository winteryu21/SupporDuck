import { useEffect, useRef } from 'react'
import styles from './ConfirmDialog.module.css'

type ConfirmDialogProps = {
  title: string
  message: string
  confirmLabel: string
  cancelLabel?: string
  onConfirm: () => void
  onCancel?: () => void
  onClose: () => void
  disabled?: boolean
}

/**
 * Modal confirmation dialog with two or three action buttons:
 * - Confirm (destructive action)
 * - Optional alternative (non-destructive option)
 * - Dismiss (close without action)
 */
export function ConfirmDialog({
  title,
  message,
  confirmLabel,
  cancelLabel,
  onConfirm,
  onCancel,
  onClose,
  disabled = false,
}: ConfirmDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null)

  // Close on Escape key
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !disabled) onClose()
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [disabled, onClose])

  // Close on backdrop click
  const handleBackdropClick = (e: React.MouseEvent) => {
    if (e.target === e.currentTarget && !disabled) onClose()
  }

  return (
    <div className={styles.backdrop} onClick={handleBackdropClick}>
      <div className={styles.dialog} ref={dialogRef} role="alertdialog" aria-labelledby="confirm-title">
        <h2 id="confirm-title" className={styles.title}>{title}</h2>
        <p className={styles.message}>{message}</p>
        <div className={styles.actions}>
          <button
            className={styles.dismissBtn}
            onClick={onClose}
            type="button"
            disabled={disabled}
          >
            Cancel
          </button>
          <div className={styles.actionsSpacer} />
          {cancelLabel && onCancel && (
            <button
              className={styles.cancelBtn}
              onClick={onCancel}
              type="button"
              disabled={disabled}
            >
              {cancelLabel}
            </button>
          )}
          <button
            className={styles.confirmBtn}
            onClick={onConfirm}
            type="button"
            disabled={disabled}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
