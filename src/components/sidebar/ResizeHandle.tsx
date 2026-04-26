import type { MouseEventHandler } from 'react'
import styles from './ResizeHandle.module.css'

type ResizeHandleProps = {
  onMouseDown: MouseEventHandler
}

/**
 * Draggable handle between sidebar and canvas for resizing.
 */
export function ResizeHandle({ onMouseDown }: ResizeHandleProps) {
  return (
    <div
      className={styles.handle}
      onMouseDown={onMouseDown}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize sidebar"
      tabIndex={0}
    />
  )
}
