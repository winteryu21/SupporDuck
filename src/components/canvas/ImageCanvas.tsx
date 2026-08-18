import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Copy,
  Download,
  Folder,
  FolderOpen,
  Image as ImageIcon,
  Info,
  LoaderCircle,
} from 'lucide-react'
import {
  useRequestStore,
  type GalleryView,
  type GenerateParams,
  type RequestItem,
} from '../../stores/useRequestStore.ts'
import { useWorkspaceStore } from '../../stores/useWorkspaceStore.ts'
import { apiOpenImageFolder, getImageUrl } from '../../api/client.ts'
import { ImageInfoPanel } from './ImageInfoPanel.tsx'
import styles from './ImageCanvas.module.css'

function formatDate(timestamp: number): string {
  return new Date(timestamp).toLocaleString()
}

function modeLabel(mode?: string): string {
  if (mode === 'direct' || mode === 'faithful') return 'Direct'
  if (mode === 'preserve') return 'Preserve'
  return 'Adaptive'
}

function jobParams(job: RequestItem): GenerateParams {
  return {
    quality: job.request.quality,
    size: job.request.size,
    format: job.request.format,
    moderation: job.request.moderation,
    approvedPrompt: job.request.approvedPrompt,
    enhancedPrompt: job.request.enhancedPrompt,
    promptMode: job.request.promptMode,
    orchestratorModel: job.request.orchestratorModel,
    background: job.request.background,
    encodingQuality: job.request.encodingQuality,
    n: job.request.n,
    useQualityGuide: job.request.useQualityGuide,
    useStyleGuide: job.request.useStyleGuide,
    useWebSearch: job.request.useWebSearch,
  }
}

/** Right-side canvas showing either a selected job or a stored gallery image. */
export function ImageCanvas() {
  const galleryView = useRequestStore((state) => state.galleryView)
  const selectedId = useRequestStore((state) => state.selectedId)
  const requests = useRequestStore((state) => state.requests)
  const activeId = useWorkspaceStore((state) => state.activeId)
  const workspaces = useWorkspaceStore((state) => state.workspaces)
  const selectedJob = requests.find((job) => job.id === selectedId) ?? null
  const activeWorkspace = workspaces.find((workspace) => workspace.id === activeId)

  if (galleryView) return <GalleryImageViewer view={galleryView} />
  if (selectedJob) return <JobViewer job={selectedJob} />

  return (
    <div className={styles.canvas}>
      <div className={styles.placeholderViewport}>
        <div className={styles.placeholder}>
          {activeId === null
            ? <ImageIcon className={styles.placeholderIcon} aria-hidden="true" />
            : <Folder className={styles.placeholderIcon} aria-hidden="true" />}
          <p className={styles.placeholderTitle}>
            {activeId === null ? 'No image selected' : activeWorkspace?.name ?? 'Workspace'}
          </p>
          <p className={styles.placeholderSubtitle}>
            Select a request or gallery image, or start a new generation.
          </p>
        </div>
      </div>
    </div>
  )
}

function JobViewer({ job }: { job: RequestItem }) {
  const setGalleryView = useRequestStore((state) => state.setGalleryView)
  const { progress } = job
  const active = job.status === 'queued' || job.status === 'running' || job.status === 'retry_wait'
  const status = job.cancelRequested && job.status === 'running'
    ? 'Cancelling'
    : job.status === 'running'
      ? `Generating ${progress.succeeded}/${progress.total}`
      : job.status === 'retry_wait'
        ? `Waiting to retry · attempt ${job.attempt}/${job.maxRetries}`
        : job.status === 'queued'
          ? 'Queued'
          : job.outcome === 'partial'
            ? `Partial ${progress.succeeded}/${progress.total}`
            : `${job.status[0].toUpperCase()}${job.status.slice(1)} ${progress.succeeded}/${progress.total}`

  const openImage = (item: RequestItem['items'][number]) => {
    if (!item.image) return
    setGalleryView({
      filename: item.image.filename,
      workspaceId: job.workspaceId,
      prompt: job.prompt,
      revisedPrompt: item.image.revisedPrompt,
      createdAt: item.completedAt ?? job.createdAt,
      params: jobParams(job),
      requestedSize: item.image.requestedSize,
      actualWidth: item.image.width,
      actualHeight: item.image.height,
      actualFormat: item.image.format,
      warningCodes: item.image.warningCodes,
    })
  }

  return (
    <div className={styles.canvas}>
      <div className={styles.toolbar}>
        <div className={styles.toolbarContext}>
          <span className={styles.imageCounter}>Request #{job.seq}</span>
          <span className={styles.jobStatus}>
            {active && <LoaderCircle className={styles.inlineSpinner} size={14} aria-hidden="true" />}
            {status}
          </span>
        </div>
        <span className={styles.jobModel}>GPT Image via OAuth · {job.request.size.replace('x', '×')}</span>
      </div>
      <div className={styles.jobViewport}>
        <div className={styles.jobHeader}>
          <h2>{job.prompt}</h2>
          {job.error && <p role="alert">{job.error}</p>}
        </div>
        <div className={styles.itemGrid}>
          {job.items.map((item) => {
            const image = item.image
            const itemLabel = image
              ? `Image ${item.index + 1}, completed`
              : `Image ${item.index + 1}, ${item.status.replace('_', ' ')}`
            return (
              <div
                key={item.id}
                className={`${styles.jobItem} ${image ? styles.jobItemReady : ''}`}
                role={image ? 'button' : undefined}
                tabIndex={image ? 0 : undefined}
                aria-label={itemLabel}
                onClick={() => openImage(item)}
                onKeyDown={(event) => {
                  if (image && (event.key === 'Enter' || event.key === ' ')) {
                    event.preventDefault()
                    openImage(item)
                  }
                }}
              >
                {image ? (
                  <img
                    src={getImageUrl(job.workspaceId, image.filename)}
                    alt={image.revisedPrompt ?? job.prompt}
                    className={styles.jobImage}
                  />
                ) : (
                  <div className={styles.itemPending}>
                    {(item.status === 'running' || item.status === 'retry_wait') && (
                      <LoaderCircle className={styles.inlineSpinner} size={20} aria-hidden="true" />
                    )}
                    <span>{item.status.replace('_', ' ')}</span>
                    {item.status === 'retry_wait' && <small>Attempt {item.attempt}/{item.maxRetries}</small>}
                    {item.error && <small title={item.error}>{item.error}</small>}
                  </div>
                )}
                <span className={styles.itemIndex}>{item.index + 1}</span>
                {image?.warningCodes.includes('OUTPUT_SIZE_MISMATCH') && (
                  <span className={styles.mismatchBadge}>Size mismatch</span>
                )}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

function GalleryImageViewer({ view }: { view: GalleryView }) {
  const navigateGallery = useRequestStore((state) => state.navigateGallery)
  const src = getImageUrl(view.workspaceId, view.filename)
  const viewportRef = useRef<HTMLDivElement>(null)
  const [showInfo, setShowInfo] = useState(false)
  const [pendingAction, setPendingAction] = useState<'folder' | 'download' | 'copy' | null>(null)
  const [notice, setNotice] = useState<{ message: string; error: boolean } | null>(null)

  const runAction = useCallback(async (
    action: 'folder' | 'download' | 'copy',
  ) => {
    setPendingAction(action)
    setNotice(null)
    try {
      if (action === 'folder') {
        await apiOpenImageFolder(view.workspaceId, view.filename)
        setNotice({ message: 'Opened in file manager', error: false })
      } else {
        const response = await fetch(src)
        if (!response.ok) throw new Error('Failed to load the image file')
        const blob = await response.blob()
        if (action === 'download') {
          const objectUrl = URL.createObjectURL(blob)
          const anchor = document.createElement('a')
          anchor.href = objectUrl
          anchor.download = view.filename
          document.body.appendChild(anchor)
          anchor.click()
          anchor.remove()
          URL.revokeObjectURL(objectUrl)
          setNotice({ message: 'Download started', error: false })
        } else {
          await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })])
          setNotice({ message: 'Image copied to clipboard', error: false })
        }
      }
    } catch (error) {
      setNotice({
        message: error instanceof Error ? error.message : `Failed to ${action} image`,
        error: true,
      })
    } finally {
      setPendingAction(null)
    }
  }, [src, view.filename, view.workspaceId])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), 3_000)
    return () => window.clearTimeout(timer)
  }, [notice])

  useEffect(() => {
    const element = viewportRef.current
    if (!element) return
    const handler = (event: WheelEvent) => {
      event.preventDefault()
      navigateGallery(event.deltaY > 0 ? 1 : -1)
    }
    element.addEventListener('wheel', handler, { passive: false })
    return () => element.removeEventListener('wheel', handler)
  }, [navigateGallery])

  const actualSize = view.actualWidth && view.actualHeight
    ? `${view.actualWidth}×${view.actualHeight}`
    : 'Unknown'

  return (
    <div className={styles.canvas}>
      <div className={styles.toolbar}>
        <div className={styles.toolbarContext}>
          <span className={styles.imageCounter}>Gallery</span>
          {notice && (
            <span
              className={`${styles.toolbarStatus} ${notice.error ? styles.toolbarStatusError : ''}`}
              role={notice.error ? 'alert' : 'status'}
              aria-live="polite"
            >
              {notice.message}
            </span>
          )}
        </div>
        <div className={styles.toolbarActions}>
          <ToolbarButton
            label="Download image"
            disabled={pendingAction !== null}
            onClick={() => { void runAction('download') }}
          >
            <Download size={17} aria-hidden="true" />
          </ToolbarButton>
          <ToolbarButton
            label="Copy image"
            disabled={pendingAction !== null}
            onClick={() => { void runAction('copy') }}
          >
            <Copy size={17} aria-hidden="true" />
          </ToolbarButton>
          <ToolbarButton
            label="Open containing folder"
            disabled={pendingAction !== null}
            onClick={() => { void runAction('folder') }}
          >
            <FolderOpen size={17} aria-hidden="true" />
          </ToolbarButton>
          <ToolbarButton label="Image information" onClick={() => setShowInfo((visible) => !visible)}>
            <Info size={17} aria-hidden="true" />
          </ToolbarButton>
        </div>
      </div>
      <div className={styles.viewport} ref={viewportRef}>
        <div className={styles.imageWrapper}>
          <img
            key={view.filename}
            src={src}
            alt={view.revisedPrompt || view.prompt || 'Generated image'}
            className={styles.generatedImage}
            onError={() => setNotice({ message: 'Failed to load image', error: true })}
          />
        </div>
      </div>
      <div className={styles.infoBar}>
        <p className={styles.infoPrompt}>{view.revisedPrompt || view.prompt}</p>
        <div className={styles.infoMeta}>
          <MetaChip label="Requested" value={view.requestedSize.replace('x', '×')} />
          <MetaSep />
          <MetaChip label="Actual" value={actualSize} warning={view.warningCodes.includes('OUTPUT_SIZE_MISMATCH')} />
          <MetaSep />
          <MetaChip label="Format" value={(view.actualFormat ?? view.params.format ?? 'unknown').toUpperCase()} />
          <MetaSep />
          <MetaChip label="Quality" value={view.params.quality ?? 'auto'} />
          <MetaSep />
          <MetaChip label="Mode" value={modeLabel(view.params.promptMode)} />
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

function ToolbarButton({
  label,
  disabled = false,
  onClick,
  children,
}: {
  label: string
  disabled?: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      className={styles.toolbarBtn}
      onClick={onClick}
      title={label}
      type="button"
      aria-label={label}
      disabled={disabled}
    >
      {children}
    </button>
  )
}

function MetaChip({ label, value, warning = false }: { label: string; value: string; warning?: boolean }) {
  return (
    <span className={styles.metaItem}>
      <span className={styles.metaLabel}>{label}:</span>
      <span className={`${styles.metaValue} ${warning ? styles.metaWarning : ''}`}>{value}</span>
    </span>
  )
}

function MetaSep() {
  return <span className={styles.metaSep}>·</span>
}
