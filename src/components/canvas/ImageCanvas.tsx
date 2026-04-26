import { useRequestStore } from '../../stores/useRequestStore.ts'
import { useWorkspaceStore } from '../../stores/useWorkspaceStore.ts'
import { getHistoryImageUrl } from '../../api/client.ts'
import styles from './ImageCanvas.module.css'

/**
 * Right-side canvas area for image preview.
 * Shows the selected request's image or a workspace-aware placeholder.
 */
export function ImageCanvas() {
  const { requests, selectedId } = useRequestStore()
  const { activeId, workspaces } = useWorkspaceStore()
  const activeWorkspace = workspaces.find((ws) => ws.id === activeId)

  // Find the selected request
  const selected = selectedId
    ? requests.find((r) => r.id === selectedId)
    : null

  // Show selected request's image
  if (selected?.status === 'completed' && selected.images.length > 0) {
    const latest = selected.images[0]
    // Use base64 data if available (current session), fall back to
    // history API URL (after page reload, base64 is stripped from persist).
    const src = latest.image || (latest.filename
      ? getHistoryImageUrl(selected.workspaceId, latest.filename)
      : '')
    if (src) {
      return (
        <div className={styles.canvas}>
          <img
            src={src}
            alt={latest.revisedPrompt || 'Generated image'}
            className={styles.generatedImage}
          />
        </div>
      )
    }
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
