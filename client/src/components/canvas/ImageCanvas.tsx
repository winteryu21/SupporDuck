import styles from './ImageCanvas.module.css'

/**
 * Right-side canvas area for image preview.
 * Shows a placeholder when no image is generated.
 */
export function ImageCanvas() {
  return (
    <div className={styles.canvas}>
      <div className={styles.placeholder}>
        <span className={styles.placeholderIcon}>🦆</span>
        <p className={styles.placeholderTitle}>No image yet</p>
        <p className={styles.placeholderSubtitle}>
          Enter a prompt and click Generate
        </p>
      </div>
    </div>
  )
}
