import { useState, useRef, useEffect, useCallback } from 'react'
import { useRequestStore, type RequestItem, type GalleryView } from '../../stores/useRequestStore.ts'
import { useWorkspaceStore } from '../../stores/useWorkspaceStore.ts'
import { getImageUrl, type GeneratedImage } from '../../api/client.ts'
import styles from './ImageCanvas.module.css'

/**
 * Get the display URL for an image.
 * Always uses the static file URL — no base64.
 */
function resolveImageSrc(img: GeneratedImage, workspaceId: string | null): string {
  if (img.filename) return getImageUrl(workspaceId, img.filename)
  return ''
}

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
 * Priority: selectedId request > galleryView > placeholder
 */
export function ImageCanvas() {
  const { requests, selectedId, galleryView, dismissRequest, retryRequest } = useRequestStore()
  const { activeId, workspaces } = useWorkspaceStore()
  const activeWorkspace = workspaces.find((ws) => ws.id === activeId)

  const [imageIndex, setImageIndex] = useState(0)

  // 1. Show selected request's image (from Completed list)
  const selected = selectedId
    ? requests.find((r) => r.id === selectedId)
    : null

  if (selected?.status === 'completed' && selected.images.length > 0) {
    return <ImageViewer
      request={selected}
      imageIndex={imageIndex}
      setImageIndex={setImageIndex}
      onDismiss={() => dismissRequest(selected.id)}
      onRetry={() => retryRequest(selected.id)}
    />
  }

  // 2. Show gallery view (from Gallery thumbnails)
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
        <span className={styles.imageCounter}>Gallery</span>
        <div className={styles.toolbarActions}>
          <button className={styles.toolbarBtn} onClick={() => {
            const a = document.createElement('a')
            a.href = src
            a.download = view.filename
            document.body.appendChild(a)
            a.click()
            document.body.removeChild(a)
          }} title="Download">⬇</button>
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
    </div>
  )
}

/**
 * Image viewer with toolbar, navigation, and metadata bar.
 */
function ImageViewer({
  request,
  imageIndex,
  setImageIndex,
  onDismiss,
  onRetry,
}: {
  request: RequestItem
  imageIndex: number
  setImageIndex: (i: number) => void
  onDismiss: () => void
  onRetry: () => void
}) {
  const images = request.images
  const total = images.length
  // Clamp index to valid range
  const idx = Math.min(imageIndex, total - 1)
  const current = images[idx]
  const src = resolveImageSrc(current, request.workspaceId)

  const hasPrev = idx > 0
  const hasNext = idx < total - 1
  const viewportRef = useRef<HTMLDivElement>(null)

  // Wheel navigation: scroll up/down → prev/next image (for n>1)
  useEffect(() => {
    const el = viewportRef.current
    if (!el || total <= 1) return
    const handler = (e: WheelEvent) => {
      e.preventDefault()
      const delta = e.deltaY > 0 ? 1 : -1
      const newIdx = Math.max(0, Math.min(total - 1, idx + delta))
      if (newIdx !== idx) setImageIndex(newIdx)
    }
    el.addEventListener('wheel', handler, { passive: false })
    return () => el.removeEventListener('wheel', handler)
  }, [total, idx, setImageIndex])

  /** Download the current image. */
  const handleDownload = () => {
    if (!src) return
    const a = document.createElement('a')
    a.href = src
    a.download = current.filename || `image_${idx + 1}.png`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
  }

  const params = request.params
  const quality = (params.quality ?? 'auto')
  const size = (params.size ?? 'auto')
  const format = params.outputCompression !== undefined ? 'JPEG' : 'PNG'
  const background = (params.background ?? 'auto')
  const mode = modeLabel(params.mode)

  return (
    <div className={styles.canvas}>
      {/* ── Top toolbar ── */}
      <div className={styles.toolbar}>
        <span className={styles.imageCounter}>
          Image {idx + 1} of {total}
        </span>
        <div className={styles.toolbarActions}>
          <button className={styles.toolbarBtn} onClick={handleDownload} title="Download">
            ⬇
          </button>
          <button className={styles.toolbarBtn} onClick={onRetry} title="Regenerate">
            ↻
          </button>
          <button className={`${styles.toolbarBtn} ${styles.toolbarBtnDanger}`} onClick={onDismiss} title="Delete">
            🗑
          </button>
        </div>
      </div>

      {/* ── Image viewport with checkerboard ── */}
      <div className={styles.viewport} ref={viewportRef}>
        {hasPrev && (
          <button
            className={`${styles.navBtn} ${styles.navPrev}`}
            onClick={() => setImageIndex(idx - 1)}
            aria-label="Previous image"
          >
            ‹
          </button>
        )}

        <div className={styles.imageWrapper}>
          <img
            key={`${request.id}_${idx}`}
            src={src}
            alt={current.revisedPrompt || request.prompt || 'Generated image'}
            className={styles.generatedImage}
          />
        </div>

        {hasNext && (
          <button
            className={`${styles.navBtn} ${styles.navNext}`}
            onClick={() => setImageIndex(idx + 1)}
            aria-label="Next image"
          >
            ›
          </button>
        )}
      </div>

      {/* ── Bottom info bar ── */}
      <div className={styles.infoBar}>
        <p className={styles.infoPrompt}>
          {current.revisedPrompt || request.prompt}
        </p>
        <div className={styles.infoMeta}>
          <MetaChip label="Quality" value={quality} />
          <MetaSep />
          <MetaChip label="Size" value={size} />
          <MetaSep />
          <MetaChip label="Format" value={format} />
          <MetaSep />
          <MetaChip label="Background" value={background} />
          <MetaSep />
          <MetaChip label="Mode" value={mode} />
          <MetaSep />
          <MetaChip label="Generated" value={formatDate(request.createdAt)} />
        </div>
      </div>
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
