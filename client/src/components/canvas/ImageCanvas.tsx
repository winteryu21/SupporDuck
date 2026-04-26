import { useGenerateStore } from '../../stores/useGenerateStore.ts'
import { useWorkspaceStore } from '../../stores/useWorkspaceStore.ts'
import styles from './ImageCanvas.module.css'

/**
 * Right-side canvas area for image preview.
 * Shows generated images or a workspace-aware placeholder.
 */
export function ImageCanvas() {
  const { generatedImages, isGenerating, error, clearError } = useGenerateStore()
  const { activeId, workspaces } = useWorkspaceStore()
  const activeWorkspace = workspaces.find((ws) => ws.id === activeId)

  // Show error toast
  if (error) {
    return (
      <div className={styles.canvas}>
        <div className={styles.errorContainer}>
          <p className={styles.errorMessage}>⚠ {error}</p>
          <button className={styles.errorDismiss} onClick={clearError} type="button">
            Dismiss
          </button>
        </div>
      </div>
    )
  }

  // Show loading
  if (isGenerating) {
    return (
      <div className={styles.canvas}>
        <div className={styles.placeholder}>
          <span className={styles.loadingIcon}>🦆</span>
          <p className={styles.placeholderTitle}>Generating...</p>
          <p className={styles.placeholderSubtitle}>This usually takes 10-30 seconds</p>
        </div>
      </div>
    )
  }

  // Show generated image(s)
  if (generatedImages && generatedImages.length > 0) {
    const latest = generatedImages[0]
    return (
      <div className={styles.canvas}>
        <img
          src={latest.image}
          alt={latest.revisedPrompt || 'Generated image'}
          className={styles.generatedImage}
        />
      </div>
    )
  }

  // Placeholder
  const title = activeId === null
    ? 'No image yet'
    : `${activeWorkspace?.name ?? 'Workspace'}`
  const subtitle = activeId === null
    ? 'Enter a prompt and click Generate'
    : 'No images in this workspace yet — start generating!'

  return (
    <div className={styles.canvas}>
      <div className={styles.placeholder}>
        <span className={styles.placeholderIcon}>
          {activeId === null ? '🦆' : '📁'}
        </span>
        <p className={styles.placeholderTitle}>{title}</p>
        <p className={styles.placeholderSubtitle}>{subtitle}</p>
      </div>
    </div>
  )
}
