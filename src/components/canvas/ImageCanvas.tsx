import { useState } from 'react'
import { useRequestStore, type RequestItem } from '../../stores/useRequestStore.ts'
import { useWorkspaceStore } from '../../stores/useWorkspaceStore.ts'
import { getHistoryImageUrl, type GeneratedImage } from '../../api/client.ts'
import styles from './ImageCanvas.module.css'

/**
 * Resolve the display URL for an image.
 * Uses base64 data when available (current session), or
 * falls back to the history API URL after page reload.
 */
function resolveImageSrc(img: GeneratedImage, workspaceId: string | null): string {
  if (img.image) return img.image
  if (img.filename) return getHistoryImageUrl(workspaceId, img.filename)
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
 * Features:
 * - Checkerboard background for transparency
 * - Blue glow + shadow on images
 * - Top toolbar with image counter + actions
 * - Bottom info bar with metadata
 * - Left/right navigation for multi-image results
 */
export function ImageCanvas() {
  const { requests, selectedId, dismissRequest, retryRequest, selectRequest } = useRequestStore()
  const { activeId, workspaces } = useWorkspaceStore()
  const activeWorkspace = workspaces.find((ws) => ws.id === activeId)

  const [imageIndex, setImageIndex] = useState(0)

  // Find the selected request
  const selected = selectedId
    ? requests.find((r) => r.id === selectedId)
    : null

  // Show image viewer when request is completed with images
  if (selected?.status === 'completed' && selected.images.length > 0) {
    return <ImageViewer
      request={selected}
      imageIndex={imageIndex}
      setImageIndex={setImageIndex}
      onDismiss={() => dismissRequest(selected.id)}
      onRetry={() => retryRequest(selected.id)}
    />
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
      <div className={styles.viewport}>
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
