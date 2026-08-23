import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  BookmarkPlus,
  ChevronRight,
  Copy,
  Download,
  FileDiff,
  Folder,
  FolderOpen,
  Grid3X3,
  Image as ImageIcon,
  ImagePlay,
  Info,
  LoaderCircle,
  Maximize2,
  RefreshCw,
  RotateCcw,
  Star,
  Trash2,
  TriangleAlert,
  X,
} from 'lucide-react'
import {
  useRequestStore,
  type GalleryView,
  type GenerateParams,
  type QueueSourceView,
  type RequestItem,
} from '../../stores/useRequestStore.ts'
import { useWorkspaceStore } from '../../stores/useWorkspaceStore.ts'
import { imageLibraryKey, useLibraryStore } from '../../stores/useLibraryStore.ts'
import type { JobProgress, JobStatus } from '../../shared/contracts.ts'
import { aggregateJobProgress } from '../../shared/job-groups.ts'
import { formatSuccessRate } from '../../shared/progress.ts'
import { toRecipeSettings } from '../../shared/recipes.ts'
import {
  classifyPromptIntegrity,
  itemPromptIntegrity,
  summarizePromptIntegrity,
} from '../../shared/prompt-integrity.ts'
import { apiOpenImageFolder, getImageUrl, getThumbUrl } from '../../api/client.ts'
import { SaveRecipeDialog } from '../common/SaveRecipeDialog.tsx'
import { ConfirmDialog } from '../common/ConfirmDialog.tsx'
import { ImageInfoPanel } from './ImageInfoPanel.tsx'
import { RequestInfoPanel } from './RequestInfoPanel.tsx'
import { PromptComparisonDialog } from './PromptComparisonDialog.tsx'
import styles from './ImageCanvas.module.css'

function formatDate(timestamp: number): string {
  return new Date(timestamp).toLocaleString()
}

function modeLabel(mode?: string, customized = false): string {
  if (mode === 'direct' || mode === 'faithful') return 'Direct'
  if (mode === 'preserve') return customized ? 'Preserve · Custom' : 'Preserve'
  return 'Adaptive'
}

function sentenceCase(value: string): string {
  return value.length > 0 ? `${value[0].toUpperCase()}${value.slice(1)}` : value
}

function promptPreview(prompt: string): string {
  return prompt.replace(/\s+/g, ' ').trim() || 'No prompt'
}

function requestedAspectRatio(size: string): string {
  const match = /^(\d+)x(\d+)$/.exec(size)
  if (!match) return '1 / 1'
  return `${match[1]} / ${match[2]}`
}

function jobStatusLabel(job: RequestItem): string {
  if (job.cancelRequested && job.status === 'running') return 'Cancelling'
  if (job.status === 'running') return 'Generating'
  if (job.status === 'retry_wait') return 'Retrying'
  if (job.status === 'completed' && job.outcome === 'partial') return 'Partial'
  return sentenceCase(job.status)
}

function progressSummary(progress: JobProgress): string {
  const parts: string[] = []
  if (progress.running > 0) parts.push(`${progress.running} running`)
  parts.push(`${progress.succeeded} complete`)
  if (progress.queued > 0) parts.push(`${progress.queued} queued`)
  if (progress.retryWaiting > 0) parts.push(`${progress.retryWaiting} retrying`)
  if (progress.failed > 0) parts.push(`${progress.failed} failed`)
  if (progress.cancelled > 0) parts.push(`${progress.cancelled} cancelled`)
  if (progress.interrupted > 0) parts.push(`${progress.interrupted} interrupted`)
  if (
    progress.total > 0 &&
    progress.running + progress.queued + progress.retryWaiting === 0
  ) parts.push(`${formatSuccessRate(progress)} success`)
  return parts.join(' · ')
}

function itemStatusLabel(status: JobStatus): string {
  if (status === 'running') return 'Generating'
  if (status === 'retry_wait') return 'Waiting to retry'
  return sentenceCase(status)
}

function progressSegmentClass(status: JobStatus): string {
  switch (status) {
    case 'running': return styles.progressRunning
    case 'retry_wait': return styles.progressRetry
    case 'completed': return styles.progressCompleted
    case 'failed': return styles.progressFailed
    case 'cancelled': return styles.progressCancelled
    case 'interrupted': return styles.progressInterrupted
    default: return styles.progressQueued
  }
}

function jobItemStateClass(status: JobStatus): string {
  switch (status) {
    case 'running': return styles.jobItemRunning
    case 'retry_wait': return styles.jobItemRetry
    case 'completed': return styles.jobItemCompleted
    case 'failed': return styles.jobItemFailed
    case 'cancelled': return styles.jobItemCancelled
    case 'interrupted': return styles.jobItemInterrupted
    default: return styles.jobItemQueued
  }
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
    additionalOrchestratorInstructions: job.request.additionalOrchestratorInstructions,
  }
}

type PromptComparisonState = {
  key: string
  sentPrompt: string
  revisedPrompt: string
  imageNumber: number
  runNumber?: number
}

type BatchDisplayState = {
  label: string
  active: boolean
  cancelling: boolean
  spinning: boolean
}

function isJobActive(job: RequestItem): boolean {
  return job.status === 'queued' || job.status === 'running' || job.status === 'retry_wait'
}

function batchDisplayState(jobs: RequestItem[], progress = aggregateJobProgress(jobs)): BatchDisplayState {
  const activeJobs = jobs.filter(isJobActive)
  const active = activeJobs.length > 0
  const cancelling = active && activeJobs.every((job) => job.cancelRequested)
  const stopped = progress.failed + progress.cancelled + progress.interrupted
  const label = cancelling ? 'Cancelling'
    : progress.running > 0 ? 'Generating'
      : progress.retryWaiting > 0 ? 'Retrying'
        : progress.queued > 0 ? 'Queued'
          : progress.succeeded > 0
            ? stopped > 0 ? 'Partial' : 'Completed'
            : 'Failed'
  return {
    label,
    active,
    cancelling,
    spinning: progress.running + progress.retryWaiting > 0,
  }
}

function galleryViewForItem(
  job: RequestItem,
  item: RequestItem['items'][number],
): GalleryView | null {
  if (!item.image || item.imageDeletedAt !== null && item.imageDeletedAt !== undefined) return null
  return {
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
    referenceCount: job.request.referenceCount,
    sourceJobId: job.id,
    ...(job.batch ? { sourceBatchId: job.batch.id } : {}),
  }
}

function promptComparisonForItem(
  job: RequestItem,
  item: RequestItem['items'][number],
): PromptComparisonState | null {
  if (!item.image?.revisedPrompt) return null
  return {
    key: `${job.id}:${item.id}`,
    sentPrompt: job.request.approvedPrompt,
    revisedPrompt: item.image.revisedPrompt,
    imageNumber: item.index + 1,
    ...(job.batch ? { runNumber: job.batch.index + 1 } : {}),
  }
}

function promptComparisonsForJobs(jobs: RequestItem[]): PromptComparisonState[] {
  return [...jobs]
    .sort((left, right) => (
      (left.batch?.index ?? 0) - (right.batch?.index ?? 0) || left.seq - right.seq
    ))
    .flatMap((job) => [...job.items]
      .sort((left, right) => left.index - right.index)
      .flatMap((item) => {
        if (itemPromptIntegrity(job, item) !== 'revised') return []
        const comparison = promptComparisonForItem(job, item)
        return comparison ? [comparison] : []
      }))
}

function firstBatchResult(jobs: RequestItem[]): {
  job: RequestItem
  item: RequestItem['items'][number]
} | null {
  let first: { job: RequestItem; item: RequestItem['items'][number] } | null = null
  for (const job of jobs) {
    for (const item of job.items) {
      if (!item.image || item.imageDeletedAt !== null && item.imageDeletedAt !== undefined) continue
      if (!first) {
        first = { job, item }
        continue
      }
      const completedAt = item.completedAt ?? Number.POSITIVE_INFINITY
      const firstCompletedAt = first.item.completedAt ?? Number.POSITIVE_INFINITY
      const runIndex = job.batch?.index ?? 0
      const firstRunIndex = first.job.batch?.index ?? 0
      if (
        completedAt < firstCompletedAt ||
        (completedAt === firstCompletedAt && runIndex < firstRunIndex) ||
        (completedAt === firstCompletedAt && runIndex === firstRunIndex && item.index < first.item.index)
      ) first = { job, item }
    }
  }
  return first
}

function batchGalleryViews(jobs: RequestItem[]): GalleryView[] {
  return jobs.flatMap((job) => job.items.flatMap((item) => {
    const view = galleryViewForItem(job, item)
    return view ? [{
      view,
      completedAt: item.completedAt ?? job.createdAt,
      runIndex: job.batch?.index ?? 0,
      itemIndex: item.index,
    }] : []
  })).sort((left, right) => (
    right.completedAt - left.completedAt ||
    right.runIndex - left.runIndex ||
    right.itemIndex - left.itemIndex
  )).map(({ view }) => view)
}

function withQueueOrigin(
  view: GalleryView,
  sourceView: QueueSourceView,
  sourceScrollTop: number,
): GalleryView {
  return { ...view, sourceView, sourceScrollTop }
}

function useQueueScrollRestore(
  viewportRef: React.RefObject<HTMLDivElement | null>,
  sourceView: QueueSourceView,
  sourceJobId: string | null,
  sourceBatchId: string | null,
): void {
  const restore = useRequestStore((state) => state.queueViewRestore)
  const clearRestore = useRequestStore((state) => state.clearQueueViewRestore)

  useLayoutEffect(() => {
    if (!restore || restore.sourceView !== sourceView || !viewportRef.current) return
    const matches = sourceView === 'batch-overview'
      ? restore.sourceBatchId === sourceBatchId
      : restore.sourceJobId === sourceJobId
    if (!matches) return
    viewportRef.current.scrollTop = restore.scrollTop
    clearRestore()
  }, [clearRestore, restore, sourceBatchId, sourceJobId, sourceView, viewportRef])
}

/** Right-side canvas showing either a selected job or a stored gallery image. */
export function ImageCanvas() {
  const galleryView = useRequestStore((state) => state.galleryView)
  const selectedId = useRequestStore((state) => state.selectedId)
  const selectedBatchId = useRequestStore((state) => state.selectedBatchId)
  const requests = useRequestStore((state) => state.requests)
  const selectionLoading = useRequestStore((state) => state.selectionLoading)
  const activeId = useWorkspaceStore((state) => state.activeId)
  const workspaces = useWorkspaceStore((state) => state.workspaces)
  const selectedJob = requests.find((job) => job.id === selectedId) ?? null
  const selectedBatchJobs = selectedBatchId
    ? requests.filter((job) => job.batch?.id === selectedBatchId)
    : []
  const activeWorkspace = workspaces.find((workspace) => workspace.id === activeId)

  if (galleryView) return <GalleryImageViewer view={galleryView} />
  if (selectedBatchJobs.length > 0) return <BatchViewer jobs={selectedBatchJobs} />
  if (selectedJob) return <JobViewer job={selectedJob} />
  if ((selectedId || selectedBatchId) && selectionLoading) {
    return <RequestLoadingPlaceholder />
  }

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

function RequestLoadingPlaceholder() {
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), 120)
    return () => window.clearTimeout(timer)
  }, [])

  return (
    <div className={styles.canvas}>
      <div className={styles.placeholderViewport}>
        {visible && (
          <div className={styles.placeholder} role="status" aria-live="polite">
            <LoaderCircle className={styles.inlineSpinner} size={20} aria-hidden="true" />
            <p className={styles.placeholderTitle}>Loading request</p>
          </div>
        )}
      </div>
    </div>
  )
}

function BatchViewer({ jobs }: { jobs: RequestItem[] }) {
  const sorted = useMemo(() => [...jobs].sort((left, right) => (
    (left.batch?.index ?? 0) - (right.batch?.index ?? 0)
  )), [jobs])
  const queueViewRestore = useRequestStore((state) => state.queueViewRestore)
  const batchId = sorted[0].batch?.id ?? null
  const returningToRun = queueViewRestore?.sourceView === 'batch-run' &&
    queueViewRestore.sourceBatchId === batchId
  const [selectedJobId, setSelectedJobId] = useState(() => (
    returningToRun
      ? queueViewRestore.sourceJobId
      : sorted.find((job) => job.status === 'running')?.id ?? sorted[0].id
  ))
  const [view, setView] = useState<'all' | 'run'>(() => returningToRun ? 'run' : 'all')
  const selected = sorted.find((job) => job.id === selectedJobId) ?? sorted[0]

  if (view === 'all') {
    return (
      <BatchOverview
        jobs={sorted}
        onFocusRun={(jobId) => {
          setSelectedJobId(jobId)
          setView('run')
        }}
      />
    )
  }

  return (
    <JobViewer
      job={selected}
      batchJobs={sorted}
      onSelectRun={setSelectedJobId}
      onShowAllRuns={() => setView('all')}
    />
  )
}

function BatchOverview({
  jobs,
  onFocusRun,
}: {
  jobs: RequestItem[]
  onFocusRun: (jobId: string) => void
}) {
  const setGalleryView = useRequestStore((state) => state.setGalleryView)
  const setGalleryEntries = useRequestStore((state) => state.setGalleryEntries)
  const cancelRequest = useRequestStore((state) => state.cancelRequest)
  const cancelBatch = useRequestStore((state) => state.cancelBatch)
  const retryRequest = useRequestStore((state) => state.retryRequest)
  const jobViewportRef = useRef<HTMLDivElement>(null)
  const [showInfo, setShowInfo] = useState(false)
  const [comparisonKey, setComparisonKey] = useState<string | null>(null)
  const first = jobs[0]
  const batch = first.batch
  useQueueScrollRestore(jobViewportRef, 'batch-overview', first.id, batch?.id ?? null)
  const progress = aggregateJobProgress(jobs)
  const display = batchDisplayState(jobs, progress)
  const integrity = summarizePromptIntegrity(jobs)
  const imagesPerRun = first.request.n
  const aspectRatio = requestedAspectRatio(first.request.size)
  const minimumMatrixWidth = 112 + imagesPerRun * 80
  const firstResult = firstBatchResult(jobs)
  const galleryEntries = useMemo(() => batchGalleryViews(jobs), [jobs])
  const comparisons = useMemo(() => promptComparisonsForJobs(jobs), [jobs])
  const comparisonIndex = comparisonKey === null
    ? -1
    : comparisons.findIndex((entry) => entry.key === comparisonKey)
  const comparison = comparisonIndex >= 0 ? comparisons[comparisonIndex] : null

  if (!batch) return <JobViewer job={first} />

  const openImage = (job: RequestItem, item: RequestItem['items'][number]) => {
    const view = galleryViewForItem(job, item)
    if (view) {
      const scrollTop = jobViewportRef.current?.scrollTop ?? 0
      setGalleryEntries(galleryEntries.map((entry) => (
        withQueueOrigin(entry, 'batch-overview', scrollTop)
      )), 'queue')
      setGalleryView(withQueueOrigin(view, 'batch-overview', scrollTop))
    }
  }

  const openComparison = (job: RequestItem, item: RequestItem['items'][number]) => {
    const next = promptComparisonForItem(job, item)
    if (next) setComparisonKey(next.key)
  }

  return (
    <div className={styles.canvas}>
      <div className={`${styles.toolbar} ${styles.jobToolbar}`}>
        <div className={`${styles.toolbarContext} ${styles.jobToolbarContext}`}>
          <div className={styles.jobTitleLine}>
            <span className={styles.imageCounter}>Batch #{batch.seq}</span>
            <span className={styles.jobStatus}>
              {display.spinning && <LoaderCircle className={styles.inlineSpinner} size={14} aria-hidden="true" />}
              {display.label}
            </span>
          </div>
          <span className={styles.progressSummary}>{progressSummary(progress)}</span>
        </div>
        <div className={`${styles.toolbarActions} ${styles.jobToolbarActions}`}>
          <ToolbarButton
            label="Open first completed image in Library"
            disabled={!firstResult}
            onClick={() => {
              if (firstResult) openImage(firstResult.job, firstResult.item)
            }}
          >
            <ImagePlay size={17} aria-hidden="true" />
          </ToolbarButton>
          <ToolbarButton label="Batch information" onClick={() => setShowInfo(true)}>
            <Info size={17} aria-hidden="true" />
          </ToolbarButton>
          {display.active && (
            <ToolbarButton
              label={display.cancelling ? 'Cancelling batch' : 'Cancel batch'}
              disabled={display.cancelling}
              danger
              onClick={() => { void cancelBatch(batch.id) }}
            >
              <X size={17} aria-hidden="true" />
            </ToolbarButton>
          )}
        </div>
      </div>

      <div className={styles.jobViewport} ref={jobViewportRef} data-queue-scroll="batch-overview">
        <div className={`${styles.jobOverview} ${styles.batchOverviewHeader}`}>
          <button
            className={styles.promptPreview}
            type="button"
            onClick={() => setShowInfo(true)}
            title="View full prompt and batch details"
          >
            <span className={styles.promptLabel}>Prompt</span>
            <span className={styles.promptText}>{promptPreview(first.prompt)}</span>
            <ChevronRight className={styles.promptChevron} size={16} aria-hidden="true" />
          </button>
          <div className={styles.requestMeta} aria-label="Batch parameters">
            <span>{batch.runCount} runs</span>
            <span>{modeLabel(first.request.promptMode, Boolean(first.request.additionalOrchestratorInstructions))}</span>
            <span>{sentenceCase(first.request.quality)}</span>
            <span>{first.request.size === 'auto' ? 'Auto size' : first.request.size.replace('x', '×')}</span>
            <span>{imagesPerRun} image{imagesPerRun === 1 ? '' : 's'} per run</span>
            <span>{first.request.format.toUpperCase()}</span>
          </div>
          {integrity.applicable && (
            <button
              className={`${styles.integritySummary} ${integrity.revised > 0 ? styles.integrityRevised : ''}`}
              type="button"
              disabled={integrity.revised === 0}
              title={integrity.revised > 0 ? 'Compare a provider-revised prompt' : undefined}
              onClick={() => {
                if (comparisons[0]) setComparisonKey(comparisons[0].key)
              }}
            >
              <span>Sent as written</span>
              <span aria-hidden="true">·</span>
              {integrity.revised > 0
                ? <span><FileDiff size={13} aria-hidden="true" />OpenAI revised {integrity.revised}/{integrity.completed}</span>
                : integrity.notReported > 0
                  ? <span>Revision not reported {integrity.notReported}</span>
                  : integrity.completed > 0 ? <span>Reported unchanged</span> : <span>Awaiting results</span>}
            </button>
          )}
        </div>

        <div className={styles.batchRunsSection}>
          <div className={styles.batchRunsHeading}>
            <div>
              <h2>All runs</h2>
              <span>{jobs.length} runs · {imagesPerRun} image{imagesPerRun === 1 ? '' : 's'} each</span>
            </div>
            <span>{batch.dispatchPolicy === 'global' ? 'Global dispatch' : 'Run by run'}</span>
          </div>
          <div className={styles.batchRunsScroll}>
            <div
              className={styles.batchRuns}
              style={{ minWidth: `${minimumMatrixWidth}px` }}
              role="list"
              aria-label="Batch runs"
            >
              {jobs.map((job) => (
                <BatchRunRow
                  key={job.id}
                  job={job}
                  aspectRatio={aspectRatio}
                  onFocus={() => onFocusRun(job.id)}
                  onCancel={() => { void cancelRequest(job.id) }}
                  onRetry={(scope) => { void retryRequest(job.id, scope) }}
                  onOpenImage={(item) => openImage(job, item)}
                  onCompare={(item) => openComparison(job, item)}
                />
              ))}
            </div>
          </div>
        </div>
      </div>

      {showInfo && (
        <RequestInfoPanel
          job={first}
          groupedJobs={jobs}
          mode={modeLabel(first.request.promptMode, Boolean(first.request.additionalOrchestratorInstructions))}
          status={display.label}
          progressSummary={progressSummary(progress)}
          onClose={() => setShowInfo(false)}
        />
      )}
      {comparison && (
        <PromptComparisonDialog
          sentPrompt={comparison.sentPrompt}
          revisedPrompt={comparison.revisedPrompt}
          imageNumber={comparison.imageNumber}
          runNumber={comparison.runNumber}
          navigation={{
            index: comparisonIndex,
            total: comparisons.length,
            onNavigate: (index) => setComparisonKey(comparisons[index]?.key ?? null),
          }}
          onClose={() => setComparisonKey(null)}
        />
      )}
    </div>
  )
}

function BatchRunRow({
  job,
  aspectRatio,
  onFocus,
  onCancel,
  onRetry,
  onOpenImage,
  onCompare,
}: {
  job: RequestItem
  aspectRatio: string
  onFocus: () => void
  onCancel: () => void
  onRetry: (scope: 'failed' | 'all') => void
  onOpenImage: (item: RequestItem['items'][number]) => void
  onCompare: (item: RequestItem['items'][number]) => void
}) {
  const runNumber = (job.batch?.index ?? 0) + 1
  const active = isJobActive(job)
  const hasUnfinished = job.progress.failed + job.progress.cancelled + job.progress.interrupted > 0
  const safetyBlocked = job.errorCode === 'SAFETY_REFUSAL' || job.errorCode === 'MODERATION_BLOCKED'

  return (
    <div
      className={styles.batchRunRow}
      role="listitem"
      aria-label={`Run ${runNumber}, ${jobStatusLabel(job)}, ${job.progress.succeeded} of ${job.progress.total} complete`}
    >
      <div className={styles.batchRunMeta} title={job.error ?? undefined}>
        <div className={styles.batchRunTitle}>
          <strong>Run {runNumber}</strong>
          <button
            className={styles.batchRunAction}
            type="button"
            aria-label={`Open run ${runNumber}`}
            title={`Open run ${runNumber}`}
            onClick={onFocus}
          >
            <Maximize2 size={14} aria-hidden="true" />
          </button>
        </div>
        <span
          className={styles.batchRunStatus}
          data-status={job.status}
          data-outcome={job.outcome ?? undefined}
        >
          {(job.status === 'running' || job.status === 'retry_wait') && (
            <LoaderCircle className={styles.inlineSpinner} size={12} aria-hidden="true" />
          )}
          {jobStatusLabel(job)}
        </span>
        <span className={styles.batchRunCount}>{job.progress.succeeded}/{job.progress.total}</span>
        <div className={styles.batchRunActions}>
          {active && (
            <button
              className={styles.batchRunAction}
              type="button"
              aria-label={`Cancel run ${runNumber}`}
              title={`Cancel run ${runNumber}`}
              disabled={job.cancelRequested}
              onClick={onCancel}
            >
              <X size={14} aria-hidden="true" />
            </button>
          )}
          {!active && hasUnfinished && !safetyBlocked && (
            <button
              className={styles.batchRunAction}
              type="button"
              aria-label={`Retry failed images in run ${runNumber}`}
              title={`Retry failed images in run ${runNumber}`}
              onClick={() => onRetry('failed')}
            >
              <RotateCcw size={14} aria-hidden="true" />
            </button>
          )}
          {!active && !safetyBlocked && (
            <button
              className={styles.batchRunAction}
              type="button"
              aria-label={`Retry all images in run ${runNumber}`}
              title={`Retry all images in run ${runNumber}`}
              onClick={() => onRetry('all')}
            >
              <RefreshCw size={14} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      <div
        className={styles.batchRunGrid}
        style={{ gridTemplateColumns: `repeat(${job.items.length}, minmax(72px, 1fr))` }}
      >
        {job.items.map((item) => {
          const image = item.image
          const imageDeleted = item.imageDeletedAt !== null && item.imageDeletedAt !== undefined
          const imageAvailable = image !== null && !imageDeleted
          const integrity = itemPromptIntegrity(job, item)
          const label = imageDeleted
            ? `Run ${runNumber}, image ${item.index + 1}, deleted`
            : `Run ${runNumber}, image ${item.index + 1}, ${itemStatusLabel(item.status)}`
          return (
            <div
              key={item.id}
              className={`${styles.batchSlot} ${jobItemStateClass(item.status)} ${imageAvailable ? styles.batchSlotReady : ''} ${imageDeleted ? styles.batchSlotDeleted : ''}`}
              style={{ aspectRatio }}
              aria-label={label}
              title={item.error ?? label}
            >
              {imageAvailable ? (
                <button
                  className={styles.batchSlotOpen}
                  type="button"
                  aria-label={`Open run ${runNumber} image ${item.index + 1}`}
                  onClick={() => onOpenImage(item)}
                >
                  <img
                    src={getThumbUrl(job.workspaceId, image.filename)}
                    alt={job.prompt}
                    className={styles.batchSlotImage}
                    loading="lazy"
                    decoding="async"
                  />
                </button>
              ) : (
                <div className={styles.batchSlotPending}>
                  {imageDeleted ? (
                    <Trash2 size={16} aria-hidden="true" />
                  ) : (item.status === 'running' || item.status === 'retry_wait') && (
                    <LoaderCircle className={styles.inlineSpinner} size={16} aria-hidden="true" />
                  )}
                  <span>{imageDeleted ? 'Deleted' : itemStatusLabel(item.status)}</span>
                  {!imageDeleted && item.status === 'retry_wait' && <small>{item.attempt}/{item.maxRetries}</small>}
                </div>
              )}
              <span className={styles.batchSlotIndex}>{item.index + 1}</span>
              <span className={styles.batchSlotBadges}>
                {integrity === 'revised' && (
                  <button
                    className={styles.batchIconBadge}
                    type="button"
                    aria-label={`Compare revised prompt for run ${runNumber} image ${item.index + 1}`}
                    title="Revised by OpenAI"
                    onClick={() => onCompare(item)}
                  >
                    <FileDiff size={12} aria-hidden="true" />
                  </button>
                )}
                {imageAvailable && image.warningCodes.includes('OUTPUT_SIZE_MISMATCH') && (
                  <span className={styles.batchWarningBadge} title="Output size mismatch">
                    <TriangleAlert size={12} aria-hidden="true" />
                  </span>
                )}
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function JobViewer({
  job,
  batchJobs,
  onSelectRun,
  onShowAllRuns,
}: {
  job: RequestItem
  batchJobs?: RequestItem[]
  onSelectRun?: (jobId: string) => void
  onShowAllRuns?: () => void
}) {
  const setGalleryView = useRequestStore((state) => state.setGalleryView)
  const setGalleryEntries = useRequestStore((state) => state.setGalleryEntries)
  const cancelRequest = useRequestStore((state) => state.cancelRequest)
  const cancelBatch = useRequestStore((state) => state.cancelBatch)
  const retryRequest = useRequestStore((state) => state.retryRequest)
  const jobViewportRef = useRef<HTMLDivElement>(null)
  const [showInfo, setShowInfo] = useState(false)
  const [comparisonKey, setComparisonKey] = useState<string | null>(null)
  const groupedJobs = useMemo(() => batchJobs ?? [job], [batchJobs, job])
  const groupedProgress = batchJobs ? aggregateJobProgress(batchJobs) : job.progress
  const batchDisplay = batchJobs ? batchDisplayState(batchJobs, groupedProgress) : null
  const active = batchDisplay?.active ?? isJobActive(job)
  const batchCancelling = batchDisplay?.cancelling ?? false
  const status = batchDisplay?.label ?? jobStatusLabel(job)
  const statusSpinning = batchDisplay?.spinning ?? (
    job.status === 'running' || job.status === 'retry_wait'
  )
  const progressSummaryText = progressSummary(groupedProgress)
  const aspectRatio = requestedAspectRatio(job.request.size)
  const integrity = summarizePromptIntegrity(groupedJobs)
  const batch = job.batch
  const sourceView: QueueSourceView = batch ? 'batch-run' : 'job'
  useQueueScrollRestore(jobViewportRef, sourceView, job.id, batch?.id ?? null)
  const currentRun = batch?.index === undefined ? null : batch.index + 1
  const jobActive = isJobActive(job)
  const hasUnfinished = job.progress.failed + job.progress.cancelled + job.progress.interrupted > 0
  const safetyBlocked = job.errorCode === 'SAFETY_REFUSAL' || job.errorCode === 'MODERATION_BLOCKED'
  const comparisons = useMemo(() => promptComparisonsForJobs(groupedJobs), [groupedJobs])
  const galleryEntries = useMemo(() => batchGalleryViews([job]), [job])
  const comparisonIndex = comparisonKey === null
    ? -1
    : comparisons.findIndex((entry) => entry.key === comparisonKey)
  const comparison = comparisonIndex >= 0 ? comparisons[comparisonIndex] : null

  const openComparison = (entry: RequestItem, item: RequestItem['items'][number]) => {
    const next = promptComparisonForItem(entry, item)
    if (next) setComparisonKey(next.key)
  }

  const openImage = (item: RequestItem['items'][number]) => {
    const view = galleryViewForItem(job, item)
    if (view) {
      const scrollTop = jobViewportRef.current?.scrollTop ?? 0
      setGalleryEntries(galleryEntries.map((entry) => (
        withQueueOrigin(entry, sourceView, scrollTop)
      )), 'queue')
      setGalleryView(withQueueOrigin(view, sourceView, scrollTop))
    }
  }

  return (
    <div className={styles.canvas}>
      <div className={`${styles.toolbar} ${styles.jobToolbar}`}>
        <div className={`${styles.toolbarContext} ${styles.jobToolbarContext}`}>
          <div className={styles.jobTitleLine}>
            <span className={styles.imageCounter}>
              {batch ? `Batch #${batch.seq}` : `Request #${job.seq}`}
            </span>
            <span className={styles.jobStatus}>
              {statusSpinning && <LoaderCircle className={styles.inlineSpinner} size={14} aria-hidden="true" />}
              {status}
            </span>
          </div>
          <span className={styles.progressSummary}>{progressSummaryText}</span>
        </div>
        <div className={`${styles.toolbarActions} ${styles.jobToolbarActions}`}>
          {batch && onShowAllRuns && (
            <ToolbarButton label="All runs" onClick={onShowAllRuns}>
              <Grid3X3 size={17} aria-hidden="true" />
            </ToolbarButton>
          )}
          <ToolbarButton label="Request information" onClick={() => setShowInfo(true)}>
            <Info size={17} aria-hidden="true" />
          </ToolbarButton>
          {!jobActive && hasUnfinished && !safetyBlocked && (
            <ToolbarButton
              label={batch ? 'Retry failed images in this run' : 'Retry failed images'}
              onClick={() => { void retryRequest(job.id, 'failed') }}
            >
              <RotateCcw size={17} aria-hidden="true" />
            </ToolbarButton>
          )}
          {!jobActive && !safetyBlocked && (
            <ToolbarButton
              label={batch ? 'Retry this run as a new request' : 'Retry entire request'}
              onClick={() => { void retryRequest(job.id, 'all') }}
            >
              <RefreshCw size={17} aria-hidden="true" />
            </ToolbarButton>
          )}
          {active && batch && (
            <ToolbarButton
              label={batchCancelling ? 'Cancelling batch' : 'Cancel batch'}
              disabled={batchCancelling}
              danger
              onClick={() => { void cancelBatch(batch.id) }}
            >
              <X size={17} aria-hidden="true" />
            </ToolbarButton>
          )}
          {active && !batch && (
            <ToolbarButton
              label={job.cancelRequested ? 'Cancelling request' : 'Cancel request'}
              disabled={job.cancelRequested}
              danger
              onClick={() => { void cancelRequest(job.id) }}
            >
              <X size={17} aria-hidden="true" />
            </ToolbarButton>
          )}
        </div>
      </div>
      <div className={styles.jobViewport} ref={jobViewportRef} data-queue-scroll={sourceView}>
        <div className={styles.jobOverview}>
          {batchJobs && batch && onSelectRun && (
            <div className={styles.runBar}>
              <label htmlFor="batch-run-select">Run</label>
              <select
                id="batch-run-select"
                value={job.id}
                onChange={(event) => {
                  if (event.target.value === '__all__') onShowAllRuns?.()
                  else onSelectRun(event.target.value)
                }}
              >
                <option value="__all__">All runs</option>
                {batchJobs.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.batch ? entry.batch.index + 1 : 1} · {jobStatusLabel(entry)} · {entry.progress.succeeded}/{entry.progress.total}
                  </option>
                ))}
              </select>
              <span>{currentRun}/{batch.runCount}</span>
              <span>{batch.dispatchPolicy === 'global' ? 'Global dispatch' : 'Run by run'}</span>
            </div>
          )}
          <button
            className={styles.promptPreview}
            type="button"
            onClick={() => setShowInfo(true)}
            title="View full prompt and request details"
          >
            <span className={styles.promptLabel}>Prompt</span>
            <span className={styles.promptText}>{promptPreview(job.prompt)}</span>
            <ChevronRight className={styles.promptChevron} size={16} aria-hidden="true" />
          </button>
          <div className={styles.requestMeta} aria-label="Request parameters">
            {batch && <span>Run {currentRun} of {batch.runCount}</span>}
            <span>{modeLabel(job.request.promptMode, Boolean(job.request.additionalOrchestratorInstructions))}</span>
            <span>{sentenceCase(job.request.quality)}</span>
            <span>{job.request.size === 'auto' ? 'Auto size' : job.request.size.replace('x', '×')}</span>
            <span>{job.request.n} image{job.request.n === 1 ? '' : 's'}</span>
            <span>{job.request.format.toUpperCase()}</span>
          </div>
          {integrity.applicable && (
            <button
              className={`${styles.integritySummary} ${integrity.revised > 0 ? styles.integrityRevised : ''}`}
              type="button"
              disabled={integrity.revised === 0}
              title={integrity.revised > 0 ? 'Compare a provider-revised prompt' : undefined}
              onClick={() => {
                if (comparisons[0]) setComparisonKey(comparisons[0].key)
              }}
            >
              <span>Sent as written</span>
              <span aria-hidden="true">·</span>
              {integrity.revised > 0
                ? <span><FileDiff size={13} aria-hidden="true" />OpenAI revised {integrity.revised}/{integrity.completed}</span>
                : integrity.notReported > 0
                  ? <span>Revision not reported {integrity.notReported}</span>
                  : integrity.completed > 0 ? <span>Reported unchanged</span> : <span>Awaiting results</span>}
            </button>
          )}
          <div className={styles.progressStrip} role="list" aria-label="Image progress">
            {job.items.map((item) => {
              const label = `Image ${item.index + 1}: ${itemStatusLabel(item.status)}`
              return (
                <span
                  key={item.id}
                  className={`${styles.progressSegment} ${progressSegmentClass(item.status)}`}
                  role="listitem"
                  aria-label={label}
                  title={label}
                />
              )
            })}
          </div>
          {job.error && <p className={styles.jobAlert} role="alert">{job.error}</p>}
        </div>
        <div className={styles.itemGrid}>
          {job.items.map((item) => {
            const image = item.image
            const imageDeleted = item.imageDeletedAt !== null && item.imageDeletedAt !== undefined
            const imageAvailable = image !== null && !imageDeleted
            const promptIntegrity = itemPromptIntegrity(job, item)
            const itemLabel = imageDeleted
              ? `Image ${item.index + 1}, deleted`
              : imageAvailable
              ? `Image ${item.index + 1}, completed`
              : `Image ${item.index + 1}, ${item.status.replace('_', ' ')}`
            return (
              <div
                key={item.id}
                className={`${styles.jobItem} ${jobItemStateClass(item.status)} ${imageAvailable ? styles.jobItemReady : ''} ${imageDeleted ? styles.jobItemDeleted : ''}`}
                style={{ aspectRatio }}
                role={imageAvailable ? 'button' : undefined}
                tabIndex={imageAvailable ? 0 : undefined}
                aria-label={itemLabel}
                onClick={() => {
                  if (imageAvailable) openImage(item)
                }}
                onKeyDown={(event) => {
                  if (event.target !== event.currentTarget) return
                  if (imageAvailable && (event.key === 'Enter' || event.key === ' ')) {
                    event.preventDefault()
                    openImage(item)
                  }
                }}
              >
                {imageAvailable ? (
                  <img
                    src={getThumbUrl(job.workspaceId, image.filename)}
                    alt={job.prompt}
                    className={styles.jobImage}
                    loading="lazy"
                    decoding="async"
                  />
                ) : (
                  <div className={styles.itemPending}>
                    {imageDeleted ? (
                      <Trash2 size={20} aria-hidden="true" />
                    ) : (item.status === 'running' || item.status === 'retry_wait') && (
                      <LoaderCircle className={styles.inlineSpinner} size={20} aria-hidden="true" />
                    )}
                    <span>{imageDeleted ? 'Deleted' : itemStatusLabel(item.status)}</span>
                    {!imageDeleted && item.status === 'retry_wait' && <small>Attempt {item.attempt}/{item.maxRetries}</small>}
                    {!imageDeleted && item.error && <small title={item.error}>{item.error}</small>}
                  </div>
                )}
                <span className={styles.itemIndex}>{item.index + 1}</span>
                <span className={styles.itemBadges}>
                  {promptIntegrity === 'revised' && (
                    <button
                      className={styles.revisedBadge}
                      type="button"
                      title="Compare the prompt revised by OpenAI"
                      onClick={(event) => {
                        event.stopPropagation()
                        openComparison(job, item)
                      }}
                    >
                      <FileDiff size={12} aria-hidden="true" />Revised
                    </button>
                  )}
                  {promptIntegrity === 'not_reported' && (
                    <span className={styles.unknownBadge} title="OpenAI did not report a revised prompt">
                      Not reported
                    </span>
                  )}
                  {imageAvailable && image.warningCodes.includes('OUTPUT_SIZE_MISMATCH') && (
                    <span className={styles.mismatchBadge}>Size mismatch</span>
                  )}
                </span>
              </div>
            )
          })}
        </div>
      </div>
      {showInfo && (
        <RequestInfoPanel
          job={job}
          groupedJobs={groupedJobs}
          mode={modeLabel(job.request.promptMode, Boolean(job.request.additionalOrchestratorInstructions))}
          status={status}
          progressSummary={progressSummaryText}
          onClose={() => setShowInfo(false)}
        />
      )}
      {comparison && (
        <PromptComparisonDialog
          sentPrompt={comparison.sentPrompt}
          revisedPrompt={comparison.revisedPrompt}
          imageNumber={comparison.imageNumber}
          runNumber={comparison.runNumber}
          navigation={{
            index: comparisonIndex,
            total: comparisons.length,
            onNavigate: (index) => setComparisonKey(comparisons[index]?.key ?? null),
          }}
          onClose={() => setComparisonKey(null)}
        />
      )}
    </div>
  )
}

function GalleryImageViewer({ view }: { view: GalleryView }) {
  const navigateGallery = useRequestStore((state) => state.navigateGallery)
  const returnFromGallery = useRequestStore((state) => state.returnFromGallery)
  const galleryEntries = useRequestStore((state) => state.galleryEntries)
  const applyImageDeletion = useRequestStore((state) => state.applyImageDeletion)
  const showGlobalNotice = useRequestStore((state) => state.showNotice)
  const favorites = useLibraryStore((state) => state.favorites)
  const pendingFavorites = useLibraryStore((state) => state.pendingFavorites)
  const initializeLibrary = useLibraryStore((state) => state.initialize)
  const toggleFavorite = useLibraryStore((state) => state.toggleFavorite)
  const deleteImage = useLibraryStore((state) => state.deleteImage)
  const src = getImageUrl(view.workspaceId, view.filename)
  const viewportRef = useRef<HTMLDivElement>(null)
  const preloadedImagesRef = useRef<HTMLImageElement[]>([])
  const [displayedImage, setDisplayedImage] = useState(() => ({
    src,
    alt: view.prompt || 'Generated image',
  }))
  const [displayedImageReady, setDisplayedImageReady] = useState(false)
  const [failedImageSrc, setFailedImageSrc] = useState<string | null>(null)
  const [showInfo, setShowInfo] = useState(false)
  const [showPromptComparison, setShowPromptComparison] = useState(false)
  const [showSaveRecipe, setShowSaveRecipe] = useState(false)
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [pendingAction, setPendingAction] = useState<'folder' | 'download' | 'copy' | null>(null)
  const [notice, setNotice] = useState<{ message: string; error: boolean } | null>(null)
  const favoriteKey = imageLibraryKey(view.workspaceId, view.filename)
  const isFavorite = favorites.some((favorite) => (
    imageLibraryKey(favorite.workspaceId, favorite.filename) === favoriteKey
  ))
  const favoritePending = Boolean(pendingFavorites[favoriteKey])
  const backLabel = view.sourceView === 'batch-overview'
    ? 'Back to batch'
    : view.sourceView === 'batch-run' ? 'Back to run' : 'Back to request'

  useEffect(() => {
    void initializeLibrary()
  }, [initializeLibrary])

  useEffect(() => {
    if (displayedImage.src === src) return
    let cancelled = false
    const next = new Image()
    next.decoding = 'async'
    next.onload = () => {
      const show = async () => {
        try {
          await next.decode()
        } catch {
          // A completed load is still safe to display when explicit decoding is unavailable.
        }
        if (cancelled) return
        setDisplayedImage({ src, alt: view.prompt || 'Generated image' })
        setDisplayedImageReady(true)
        setFailedImageSrc(null)
      }
      void show()
    }
    next.onerror = () => {
      if (cancelled) return
      setFailedImageSrc(src)
      setNotice({ message: 'Failed to load image', error: true })
    }
    next.src = src
    return () => {
      cancelled = true
      next.onload = null
      next.onerror = null
    }
  }, [displayedImage.src, src, view.prompt])

  useEffect(() => {
    if (displayedImage.src !== src || !displayedImageReady) return
    const index = galleryEntries.findIndex((entry) => (
      entry.filename === view.filename && entry.workspaceId === view.workspaceId
    ))
    if (index === -1) return

    const timer = window.setTimeout(() => {
      const candidates = [index - 1, index + 1]
      const preloads: HTMLImageElement[] = []
      for (const candidate of candidates) {
        const entry = galleryEntries[candidate]
        if (!entry) continue
        const image = new Image()
        image.decoding = 'async'
        image.src = getImageUrl(entry.workspaceId, entry.filename)
        preloads.push(image)
      }
      preloadedImagesRef.current = preloads
    }, 200)
    return () => window.clearTimeout(timer)
  }, [displayedImage.src, displayedImageReady, galleryEntries, src, view.filename, view.workspaceId])

  const handleFavorite = useCallback(async () => {
    setNotice(null)
    try {
      const favorited = await toggleFavorite(view.workspaceId, view.filename)
      setNotice({
        message: favorited ? 'Added to Favorites' : 'Removed from Favorites',
        error: false,
      })
    } catch (error) {
      setNotice({
        message: error instanceof Error ? error.message : 'Failed to update favorite',
        error: true,
      })
    }
  }, [toggleFavorite, view.filename, view.workspaceId])

  const handleDelete = useCallback(async () => {
    setDeleting(true)
    setNotice(null)
    try {
      const result = await deleteImage(view.workspaceId, view.filename)
      setShowDeleteConfirm(false)
      setShowInfo(false)
      setShowPromptComparison(false)
      setShowSaveRecipe(false)
      applyImageDeletion(view.workspaceId, view.filename, result.deletedAt)
      showGlobalNotice(
        result.cleanupPending
          ? 'Image removed. Local file cleanup will retry when SupporDuck starts.'
          : 'Image permanently deleted',
        result.cleanupPending ? 'info' : 'success',
      )
    } catch (error) {
      setNotice({
        message: error instanceof Error ? error.message : 'Failed to delete image',
        error: true,
      })
    } finally {
      setDeleting(false)
    }
  }, [applyImageDeletion, deleteImage, showGlobalNotice, view.filename, view.workspaceId])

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
  const promptIntegrity = view.params.promptMode === 'preserve'
    ? classifyPromptIntegrity(view.prompt, view.revisedPrompt)
    : null
  const imageLoading = failedImageSrc !== src && (
    displayedImage.src !== src || !displayedImageReady
  )

  return (
    <div className={styles.canvas}>
      <div className={styles.toolbar}>
        <div className={styles.toolbarContext}>
          {view.sourceView && view.sourceJobId && (
            <ToolbarButton label={backLabel} onClick={returnFromGallery}>
              <ArrowLeft size={17} aria-hidden="true" />
            </ToolbarButton>
          )}
          <span className={styles.imageCounter}>Library</span>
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
            label={isFavorite ? 'Remove from Favorites' : 'Add to Favorites'}
            disabled={favoritePending || deleting}
            onClick={() => { void handleFavorite() }}
          >
            {favoritePending
              ? <LoaderCircle className={styles.inlineSpinner} size={17} aria-hidden="true" />
              : <Star size={17} fill={isFavorite ? 'currentColor' : 'none'} aria-hidden="true" />}
          </ToolbarButton>
          <ToolbarButton
            label="Save as recipe"
            disabled={deleting}
            onClick={() => setShowSaveRecipe(true)}
          >
            <BookmarkPlus size={17} aria-hidden="true" />
          </ToolbarButton>
          <ToolbarButton
            label="Download image"
            disabled={pendingAction !== null || deleting}
            onClick={() => { void runAction('download') }}
          >
            <Download size={17} aria-hidden="true" />
          </ToolbarButton>
          <ToolbarButton
            label="Copy image"
            disabled={pendingAction !== null || deleting}
            onClick={() => { void runAction('copy') }}
          >
            <Copy size={17} aria-hidden="true" />
          </ToolbarButton>
          <ToolbarButton
            label="Open containing folder"
            disabled={pendingAction !== null || deleting}
            onClick={() => { void runAction('folder') }}
          >
            <FolderOpen size={17} aria-hidden="true" />
          </ToolbarButton>
          <ToolbarButton label="Image information" onClick={() => setShowInfo((visible) => !visible)}>
            <Info size={17} aria-hidden="true" />
          </ToolbarButton>
          <ToolbarButton
            label="Delete image"
            disabled={pendingAction !== null || deleting}
            danger
            onClick={() => setShowDeleteConfirm(true)}
          >
            {deleting
              ? <LoaderCircle className={styles.inlineSpinner} size={17} aria-hidden="true" />
              : <Trash2 size={17} aria-hidden="true" />}
          </ToolbarButton>
        </div>
      </div>
      <div className={styles.viewport} ref={viewportRef}>
        <div className={styles.imageWrapper}>
          <img
            key={displayedImage.src}
            src={displayedImage.src}
            alt={displayedImage.alt}
            className={styles.generatedImage}
            onLoad={() => {
              if (displayedImage.src === src) {
                setDisplayedImageReady(true)
                setFailedImageSrc(null)
              }
            }}
            onError={() => {
              setFailedImageSrc(displayedImage.src)
              setNotice({ message: 'Failed to load image', error: true })
            }}
          />
        </div>
        {imageLoading && (
          <span className={styles.imageLoading} role="status" aria-live="polite">
            <LoaderCircle className={styles.inlineSpinner} size={16} aria-hidden="true" />
            Loading image
          </span>
        )}
      </div>
      <div className={styles.infoBar}>
        <div className={styles.infoPromptRow}>
          <p className={styles.infoPrompt}>{view.prompt}</p>
          {promptIntegrity === 'revised' && (
            <button
              className={styles.infoIntegrity}
              type="button"
              onClick={() => setShowPromptComparison(true)}
            >
              <FileDiff size={13} aria-hidden="true" />Revised by OpenAI
            </button>
          )}
          {promptIntegrity === 'not_reported' && (
            <span className={styles.infoIntegrityUnknown}>Revision not reported</span>
          )}
          {promptIntegrity === 'unchanged' && (
            <span className={styles.infoIntegrityExact}>Reported unchanged</span>
          )}
        </div>
        <div className={styles.infoMeta}>
          <MetaChip label="Requested" value={view.requestedSize.replace('x', '×')} />
          <MetaSep />
          <MetaChip label="Actual" value={actualSize} warning={view.warningCodes.includes('OUTPUT_SIZE_MISMATCH')} />
          <MetaSep />
          <MetaChip label="Format" value={(view.actualFormat ?? view.params.format ?? 'unknown').toUpperCase()} />
          <MetaSep />
          <MetaChip label="Quality" value={view.params.quality ?? 'auto'} />
          <MetaSep />
          <MetaChip
            label="Mode"
            value={modeLabel(view.params.promptMode, Boolean(view.params.additionalOrchestratorInstructions))}
          />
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
      {showPromptComparison && view.revisedPrompt && (
        <PromptComparisonDialog
          sentPrompt={view.prompt}
          revisedPrompt={view.revisedPrompt}
          onClose={() => setShowPromptComparison(false)}
        />
      )}
      {showSaveRecipe && (
        <SaveRecipeDialog
          originalPrompt={view.prompt}
          revisedPrompt={view.revisedPrompt}
          settings={toRecipeSettings({
            ...view.params,
            referenceCount: view.referenceCount,
          })}
          source={{ workspaceId: view.workspaceId, filename: view.filename }}
          onClose={() => setShowSaveRecipe(false)}
          onSaved={(recipe) => {
            setShowSaveRecipe(false)
            setNotice({ message: `Saved “${recipe.name}” to Recipes`, error: false })
          }}
        />
      )}
      {showDeleteConfirm && (
        <ConfirmDialog
          title="Permanently delete image?"
          message="The full-resolution image, metadata, and thumbnail will be deleted. Its request slot will remain as Deleted. This cannot be undone."
          confirmLabel={deleting ? 'Deleting...' : 'Delete image'}
          disabled={deleting}
          onConfirm={() => { void handleDelete() }}
          onClose={() => setShowDeleteConfirm(false)}
        />
      )}
    </div>
  )
}

function ToolbarButton({
  label,
  disabled = false,
  danger = false,
  onClick,
  children,
}: {
  label: string
  disabled?: boolean
  danger?: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      className={`${styles.toolbarBtn} ${danger ? styles.toolbarBtnDanger : ''}`}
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
