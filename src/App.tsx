import { Sidebar } from './components/sidebar/Sidebar.tsx'
import { ImageCanvas } from './components/canvas/ImageCanvas.tsx'
import { ResizeHandle } from './components/sidebar/ResizeHandle.tsx'
import { ErrorBoundary } from './components/common/ErrorBoundary.tsx'
import { useSidebarResize } from './hooks/useSidebarResize.ts'
import styles from './App.module.css'

/**
 * Root application component.
 * Two-panel layout: left sidebar (controls) + right canvas (image preview).
 */
export function App() {
  const { sidebarWidth, handleMouseDown } = useSidebarResize()

  return (
    <ErrorBoundary>
      <div className={styles.layout}>
        <aside
          className={styles.sidebar}
          style={{ width: `${sidebarWidth}px` }}
        >
          <Sidebar />
        </aside>
        <ResizeHandle onMouseDown={handleMouseDown} />
        <main className={styles.canvas}>
          <ImageCanvas />
        </main>
      </div>
    </ErrorBoundary>
  )
}
