import { useState, useCallback, useEffect, useRef } from 'react'

const SIDEBAR_MIN = 280
const SIDEBAR_MAX = 480
const SIDEBAR_DEFAULT = 360

/**
 * Hook for sidebar drag-to-resize functionality.
 * Double-click the handle to reset to default width.
 */
export function useSidebarResize() {
  const [sidebarWidth, setSidebarWidth] = useState(SIDEBAR_DEFAULT)
  const isDragging = useRef(false)

  const handleMouseDown = useCallback(() => {
    isDragging.current = true
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
  }, [])

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (!isDragging.current) return
      const newWidth = Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, e.clientX))
      setSidebarWidth(newWidth)
    }

    const handleMouseUp = () => {
      if (!isDragging.current) return
      isDragging.current = false
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }

    window.addEventListener('mousemove', handleMouseMove)
    window.addEventListener('mouseup', handleMouseUp)

    return () => {
      window.removeEventListener('mousemove', handleMouseMove)
      window.removeEventListener('mouseup', handleMouseUp)
    }
  }, [])

  const resetWidth = useCallback(() => {
    setSidebarWidth(SIDEBAR_DEFAULT)
  }, [])

  return { sidebarWidth, handleMouseDown, resetWidth }
}
