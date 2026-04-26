import { useWorkspaceStore } from '../../stores/useWorkspaceStore.ts'
import styles from './ImageCanvas.module.css'

/**
 * Right-side canvas area for image preview.
 * Displays workspace-aware placeholder when no image is generated.
 */
export function ImageCanvas() {
  const { activeId, workspaces } = useWorkspaceStore()
  const activeWorkspace = workspaces.find((ws) => ws.id === activeId)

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
