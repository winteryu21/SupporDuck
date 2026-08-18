import { useState, useRef, useEffect, useCallback } from 'react'
import { FolderOpen } from 'lucide-react'
import { useRequestStore, type GalleryView } from '../../stores/useRequestStore.ts'
import { useWorkspaceStore } from '../../stores/useWorkspaceStore.ts'
import { apiOpenImageFolder, getImageUrl } from '../../api/client.ts'
import { ImageInfoPanel } from './ImageInfoPanel.tsx'
import styles from './ImageCanvas.module.css'

/**
 * Format a timestamp for display.
 */
function formatDate(ts: number): string {
  return new Date(ts).toLocaleString()
}

/**
 * Get a human-friendly label for the generation mode.
 */
function modeLabel(mode?: string): string {
  if (mode === 'direct') return 'Direct (as-is)'
  return 'Auto'
}

/**
 * Right-side canvas area for image preview.
 * All images are displayed through galleryView only.
 */
export function ImageCanvas() {
  const { galleryView } = useRequestStore()
  const { activeId, workspaces } = useWorkspaceStore()
  const activeWorkspace = workspaces.find((ws) => ws.id === activeId)

  // Show gallery view (from Gallery thumbnails or Completed click)
  if (galleryView) {
    return <GalleryImageViewer view={galleryView} />
  }

  // 3. Placeholder
  const title = activeId === null
    ? 'No image yet'
    : `${activeWorkspace?.name ?? 'Workspace'}`
  const subtitle = activeId === null
    ? 'Enter a prompt and click Generate'
    : 'No images in this workspace yet — start generating!'

  return (
    <div className={styles.canvas}>
      <div className={styles.placeholderViewport}>
        <div className={styles.placeholder}>
          <span className={styles.placeholderIcon}>
            {activeId === null ? '🦆' : '📁'}
          </span>
          <p className={styles.placeholderTitle}>{title}</p>
          <p className={styles.placeholderSubtitle}>{subtitle}</p>
        </div>
      </div>
    </div>
  )
}

/**
 * Simplified viewer for gallery images (not tied to a request).
 * Supports mouse wheel navigation between gallery entries.
 */
function GalleryImageViewer({ view }: { view: GalleryView }) {
  const navigateGallery = useRequestStore((s) => s.navigateGallery)
  const src = getImageUrl(view.workspaceId, view.filename)
  const params = view.params
  const format = params.outputCompression !== undefined ? 'JPEG' : 'PNG'
  const viewportRef = useRef<HTMLDivElement>(null)
  const [showInfo, setShowInfo] = useState(false)
  const [openingFolder, setOpeningFolder] = useState(false)
  const [folderNotice, setFolderNotice] = useState<{ message: string; error: boolean } | null>(null)

  const handleOpenFolder = useCallback(async () => {
    setOpeningFolder(true)
    setFolderNotice(null)
    try {
      await apiOpenImageFolder(view.workspaceId, view.filename)
      setFolderNotice({ message: 'Opened in file manager', error: false })
    } catch (error) {
      setFolderNotice({
        message: error instanceof Error ? error.message : 'Failed to open folder',
        error: true,
      })
    } finally {
      setOpeningFolder(false)
    }
  }, [view.filename, view.workspaceId])

  useEffect(() => {
    if (!folderNotice) return
    const timer = window.setTimeout(() => setFolderNotice(null), 3000)
    return () => window.clearTimeout(timer)
  }, [folderNotice])

  // Wheel navigation: scroll up/down → prev/next gallery image
  useEffect(() => {
    const el = viewportRef.current
    if (!el) return
    const handler = (e: WheelEvent) => {
      e.preventDefault()
      const delta = e.deltaY > 0 ? 1 : -1
      navigateGallery(delta)
    }
    el.addEventListener('wheel', handler, { passive: false })
    return () => el.removeEventListener('wheel', handler)
  }, [navigateGallery])

  return (
    <div className={styles.canvas}>
      <div className={styles.toolbar}>
        <div className={styles.toolbarContext}>
          <span className={styles.imageCounter}>Gallery</span>
          {folderNotice && (
            <span
              className={`${styles.toolbarStatus} ${folderNotice.error ? styles.toolbarStatusError : ''}`}
              role={folderNotice.error ? 'alert' : 'status'}
              aria-live="polite"
            >
              {folderNotice.message}
            </span>
          )}
        </div>
        <div className={styles.toolbarActions}>
          <button className={styles.toolbarBtn} onClick={() => {
            const a = document.createElement('a')
            a.href = src
            a.download = view.filename
            document.body.appendChild(a)
            a.click()
            document.body.removeChild(a)
          }} title="Download">⬇</button>
          <button
            className={styles.toolbarBtn}
            onClick={() => { void handleOpenFolder() }}
            title="Open folder"
            type="button"
            aria-label="Open containing folder"
            disabled={openingFolder}
          >
            <FolderOpen size={17} strokeWidth={1.8} aria-hidden="true" />
          </button>
          <button className={styles.toolbarBtn} onClick={() => setShowInfo(!showInfo)} title="Image Info">
            ℹ
          </button>
        </div>
      </div>
      <div className={styles.viewport} ref={viewportRef}>
        <div className={styles.imageWrapper}>
          <img
            key={view.filename}
            src={src}
            alt={view.revisedPrompt || view.prompt || 'Generated image'}
            className={styles.generatedImage}
          />
        </div>
      </div>
      <div className={styles.infoBar}>
        <p className={styles.infoPrompt}>
          {view.revisedPrompt || view.prompt}
        </p>
        <div className={styles.infoMeta}>
          <MetaChip label="Quality" value={params.quality ?? 'auto'} />
          <MetaSep />
          <MetaChip label="Size" value={params.size ?? 'auto'} />
          <MetaSep />
          <MetaChip label="Format" value={format} />
          <MetaSep />
          <MetaChip label="Background" value={params.background ?? 'auto'} />
          <MetaSep />
          <MetaChip label="Mode" value={modeLabel(params.mode)} />
          <MetaSep />
          <MetaChip label="Generated" value={formatDate(view.createdAt)} />
        </div>
      </div>
      {showInfo && (
        <ImageInfoPanel
          workspaceId={view.workspaceId}
          filename={view.filename}
          onClose={() => setShowInfo(false)}
        />
      )}
    </div>
  )
}

/** Single metadata chip (label: value). */
function MetaChip({ label, value }: { label: string; value: string }) {
  return (
    <span className={styles.metaItem}>
      <span className={styles.metaLabel}>{label}:</span>
      <span className={styles.metaValue}>{value}</span>
    </span>
  )
}

/** Separator dot between metadata items. */
function MetaSep() {
  return <span className={styles.metaSep}>·</span>
}
