import { useState, useEffect, useCallback } from 'react'
import { Check, Copy, Pencil, X } from 'lucide-react'
import { apiLoadImageMeta, apiLoadImageOrganization } from '../../api/client.ts'
import type { LibraryImageOrganization } from '../../shared/contracts.ts'
import { useLibraryStore } from '../../stores/useLibraryStore.ts'
import { OrganizationDialog } from '../common/OrganizationDialog.tsx'
import styles from './ImageInfoPanel.module.css'

type Props = {
  workspaceId: string | null
  filename: string
  onClose: () => void
}

/** Format a Unix timestamp to locale string. */
function fmtDate(ts: unknown): string {
  if (typeof ts !== 'number') return '—'
  return new Date(ts).toLocaleString()
}

/** Format a number with commas. */
function fmtNum(n: unknown): string {
  if (typeof n !== 'number') return '—'
  return n.toLocaleString()
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function firstString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === 'string') return value
  }
  return null
}

function firstNumber(...values: unknown[]): number | null {
  for (const value of values) {
    if (typeof value === 'number') return value
  }
  return null
}

function fmtSize(output: Record<string, unknown> | null): string {
  return typeof output?.width === 'number' && typeof output.height === 'number'
    ? `${output.width}×${output.height}`
    : 'Unknown'
}

function fmtRequestedSize(value: string): string {
  return value === 'auto' ? 'Auto' : value.replace('x', '×')
}

function webSearchSources(value: unknown): Array<{ url: string; title: string | null }> {
  if (!Array.isArray(value)) return []
  return value.flatMap((candidate) => {
    const source = asRecord(candidate)
    if (typeof source?.url !== 'string') return []
    try {
      const url = new URL(source.url)
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return []
      return [{
        url: url.href,
        title: typeof source.title === 'string' && source.title.trim()
          ? source.title.trim()
          : null,
      }]
    } catch {
      return []
    }
  })
}

/**
 * Slide-out panel showing the full JSON sidecar metadata
 * for the currently viewed image.
 */
export function ImageInfoPanel({ workspaceId, filename, onClose }: Props) {
  const requestKey = `${workspaceId ?? '_scratchpad'}:${filename}`
  const [loadState, setLoadState] = useState<{
    key: string
    meta: Record<string, unknown> | null
    error: string | null
  }>({ key: requestKey, meta: null, error: null })
  const tags = useLibraryStore((state) => state.tags)
  const collections = useLibraryStore((state) => state.collections)
  const initializeLibrary = useLibraryStore((state) => state.initialize)
  const updateImageOrganization = useLibraryStore((state) => state.updateImageOrganization)
  const [organization, setOrganization] = useState<LibraryImageOrganization>({
    tagIds: [],
    collectionIds: [],
    note: null,
  })
  const [organizationError, setOrganizationError] = useState<string | null>(null)
  const [organizationOpen, setOrganizationOpen] = useState(false)

  useEffect(() => {
    let cancelled = false
    apiLoadImageMeta(workspaceId, filename)
      .then((meta) => {
        if (!cancelled) setLoadState({ key: requestKey, meta, error: null })
      })
      .catch((error: unknown) => {
        if (cancelled) return
        const message = error instanceof Error ? error.message : 'Failed to load image metadata'
        setLoadState({ key: requestKey, meta: null, error: message })
      })
    return () => { cancelled = true }
  }, [workspaceId, filename, requestKey])

  useEffect(() => {
    let cancelled = false
    void initializeLibrary()
    apiLoadImageOrganization(workspaceId, filename)
      .then((value) => {
        if (!cancelled) {
          setOrganization(value)
          setOrganizationError(null)
        }
      })
      .catch((loadError: unknown) => {
        if (!cancelled) {
          setOrganizationError(
            loadError instanceof Error ? loadError.message : 'Failed to load organization',
          )
        }
      })
    return () => { cancelled = true }
  }, [filename, initializeLibrary, workspaceId])

  const isCurrent = loadState.key === requestKey
  const meta = isCurrent ? loadState.meta : null
  const error = isCurrent ? loadState.error : null

  const provenance = asRecord(meta?.promptProvenance)
  const developerInstruction = asRecord(meta?.developerInstruction)
  const request = asRecord(meta?.request)
  const providerOutput = asRecord(meta?.providerOutput)
  const storedOutput = asRecord(meta?.storedOutput)
  const requested = asRecord(meta?.requested)
  const actual = asRecord(meta?.actual)
  const usage = asRecord(providerOutput?.usage) ?? asRecord(meta?.usage)
  const moderationDetails = asRecord(providerOutput?.moderationDetails)
  const isV3 = (
    meta?.schemaVersion === 3 || meta?.schemaVersion === 4 || meta?.schemaVersion === 5
  ) && provenance !== null
  const requestedSize = fmtRequestedSize(
    firstString(request?.size, requested?.size, meta?.size) ?? 'Unknown',
  )
  const providerSize = fmtSize(providerOutput ?? actual)
  const storedSize = fmtSize(storedOutput ?? actual)
  const requestedFormat = firstString(request?.format, requested?.format, meta?.format) ?? 'Unknown'
  const providerFormat = firstString(providerOutput?.format, actual?.format, meta?.format) ?? 'Unknown'
  const storedFormat = firstString(storedOutput?.format, meta?.format, actual?.format) ?? 'Unknown'
  const encodingQuality = firstNumber(
    storedOutput?.encodingQuality,
    request?.encodingQuality,
    meta?.outputCompression,
  )
  const warnings = Array.isArray(meta?.warningCodes)
    ? meta.warningCodes.filter((warning): warning is string => typeof warning === 'string')
    : []
  const moderation = firstString(request?.moderation, meta?.moderation)
  const searchAllowed = request?.useWebSearch === true
  const searchCalls = firstNumber(providerOutput?.webSearchCalls, meta?.webSearchCalls) ?? 0
  const searchSources = webSearchSources(providerOutput?.webSearchSources)
  const providerTransport = firstString(providerOutput?.transport)
  const imageBackend = providerTransport?.startsWith('oauth_images_')
    ? 'OAuth Images API'
    : providerTransport === 'oauth_responses_image_generation'
      ? 'OAuth Responses image tool'
      : firstString(meta?.provider) ?? 'Unknown'

  return (
    <div className={styles.overlay}>
      <div className={styles.backdrop} onClick={onClose} />
      <div className={styles.panel}>
        {/* Header */}
        <div className={styles.header}>
          <span className={styles.title}>Image Info</span>
          <button className={styles.closeBtn} onClick={onClose} type="button" aria-label="Close">
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        {/* Content */}
        {error && <div className={styles.error} role="alert">{error}</div>}
        {!meta && !error && <div className={styles.loading}>Loading...</div>}
        {meta && (
          <div className={styles.content}>
            <div className={styles.section}>
              <div className={styles.sectionHeader}>
                <span className={styles.sectionLabel}>Organization</span>
                <button
                  className={styles.editButton}
                  type="button"
                  onClick={() => setOrganizationOpen(true)}
                >
                  <Pencil size={13} aria-hidden="true" />
                  Edit
                </button>
              </div>
              <div className={styles.organizationRows}>
                <OrganizationRow
                  label="Collections"
                  values={collections
                    .filter((collection) => organization.collectionIds.includes(collection.id))
                    .map((collection) => collection.name)}
                />
                <OrganizationRow
                  label="Tags"
                  values={tags
                    .filter((tag) => organization.tagIds.includes(tag.id))
                    .map((tag) => tag.name)}
                />
                {organization.note && (
                  <div className={styles.noteBlock}>
                    <span>Note</span>
                    <p>{organization.note}</p>
                  </div>
                )}
              </div>
              {organizationError && <p className={styles.organizationError} role="alert">{organizationError}</p>}
            </div>

            {/* Prompt provenance */}
            {isV3 ? (
              <>
                <PromptSection
                  label="Original"
                  text={firstString(provenance.original) ?? '—'}
                />
                {typeof provenance.enhanced === 'string' && (
                  <PromptSection label="Enhanced" text={provenance.enhanced} />
                )}
                <PromptSection
                  label="Approved"
                  text={firstString(provenance.approved) ?? '—'}
                />
                <PromptSection
                  label="Sent to OpenAI"
                  text={firstString(provenance.sent) ?? '—'}
                />
                <PromptSection
                  label="Revised by OpenAI"
                  text={typeof provenance.revised === 'string' && provenance.revised.length > 0
                    ? provenance.revised
                    : 'Not reported by provider'}
                />
                {typeof developerInstruction?.text === 'string' && (
                  <PromptSection
                    label={`${developerInstruction.stage === 'enhancement'
                      ? 'Enhancer Instruction'
                      : developerInstruction.stage === 'orchestration'
                        ? 'Orchestrator Instruction'
                        : 'Developer Instruction'} (${firstString(developerInstruction.version) ?? 'unversioned'})`}
                    text={developerInstruction.text}
                  />
                )}
              </>
            ) : (
              <>
                <PromptSection
                  label="User Prompt"
                  text={firstString(meta.userPrompt) ?? '—'}
                />
                {typeof meta.prompt === 'string' && meta.prompt !== meta.userPrompt && (
                  <PromptSection label="Prompt (sent to API)" text={meta.prompt || '—'} />
                )}
                {typeof meta.revisedPrompt === 'string' && meta.revisedPrompt.length > 0 && (
                  <PromptSection label="Revised Prompt (by LLM)" text={meta.revisedPrompt} />
                )}
              </>
            )}

            {/* Generation Parameters */}
            <div className={styles.section}>
              <span className={styles.sectionLabel}>Parameters</span>
              <div className={styles.paramsGrid}>
                <Param
                  label="Orchestrator"
                  value={isV3
                    ? firstString(request?.orchestratorModel) ?? 'Not used (Direct)'
                    : firstString(requested?.orchestratorModel, requested?.model, meta.model) ?? 'Unknown'}
                />
                <Param label="Image Backend" value={imageBackend} />
                <Param
                  label="Requested Image Model"
                  value={firstString(request?.imageModel, requested?.imageModel) ?? 'Not recorded'}
                />
                <Param
                  label="Provider Image Model"
                  value={firstString(providerOutput?.imageModel, actual?.model, meta.imageModel) ?? 'Not reported'}
                />
                <Param label="Quality" value={firstString(request?.quality, meta.quality) ?? 'Unknown'} />
                <Param label="Requested Size" value={requestedSize} />
                <Param
                  label="Provider Actual Size"
                  value={providerSize}
                  warning={warnings.includes('OUTPUT_SIZE_MISMATCH')}
                />
                {isV3 && <Param label="Stored Size" value={storedSize} />}
                <Param label="Mode" value={firstString(provenance?.mode, meta.mode) ?? 'Unknown'} />
                <Param label="Requested Format" value={requestedFormat} />
                <Param label="Provider Format" value={providerFormat} />
                <Param
                  label="Stored Format"
                  value={storedFormat}
                  warning={!isV3 && warnings.includes('OUTPUT_FORMAT_MISMATCH')}
                />
                <Param label="Background" value={firstString(request?.background, meta.background) ?? 'auto'} />
                <Param
                  label="Moderation"
                  value={moderation === 'provider_default' ? 'Provider controlled' : moderation ?? 'Unknown'}
                />
                {encodingQuality !== null && (
                  <Param label="Encoding Quality" value={`${encodingQuality}%`} />
                )}
                {typeof request?.referenceCount === 'number' && (
                  <Param label="Reference Images" value={String(request.referenceCount)} />
                )}
                {typeof request?.useWebSearch === 'boolean' && (
                  <Param label="Web Search" value={searchAllowed ? 'Allowed' : 'Off'} />
                )}
                {searchAllowed && <Param label="Search Calls" value={String(searchCalls)} />}
              </div>
              {warnings.includes('OUTPUT_SIZE_MISMATCH') && (
                <p className={styles.warning} role="status">
                  OpenAI returned {providerSize} for the requested {requestedSize}. SupporDuck kept the
                  pixel dimensions unchanged; only the requested file encoding may have been applied.
                </p>
              )}
              {warnings.some((warning) => warning !== 'OUTPUT_SIZE_MISMATCH') && (
                <p className={styles.warning} role="status">
                  Additional output warnings: {warnings.filter((warning) => warning !== 'OUTPUT_SIZE_MISMATCH').join(', ')}
                </p>
              )}
            </div>

            {/* Usage */}
            {usage !== null && (
              <div className={styles.section}>
                <span className={styles.sectionLabel}>Usage</span>
                <div className={styles.usageGrid}>
                  <Param label="Input" value={fmtNum(usage.input_tokens)} />
                  <Param label="Output" value={fmtNum(usage.output_tokens)} />
                  <Param label="Total" value={fmtNum(usage.total_tokens)} />
                </div>
              </div>
            )}

            {searchSources.length > 0 && (
              <div className={styles.section}>
                <span className={styles.sectionLabel}>Web Sources</span>
                <ul className={styles.sourceList}>
                  {searchSources.map((source) => (
                    <li key={source.url}>
                      <a href={source.url} target="_blank" rel="noreferrer">
                        {source.title ?? new URL(source.url).hostname}
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* Provider moderation details */}
            {moderationDetails !== null && (
              <PromptSection
                label="Moderation Details"
                text={JSON.stringify(moderationDetails, null, 2)}
              />
            )}

            {/* Metadata */}
            <div className={styles.section}>
              <span className={styles.sectionLabel}>Metadata</span>
              <div className={styles.paramsGrid}>
                <Param label="Created" value={fmtDate(meta.createdAt)} />
                <Param label="Filename" value={firstString(meta.filename) ?? 'Unknown'} />
                {typeof meta.schemaVersion === 'number' && (
                  <Param label="Sidecar Schema" value={`v${meta.schemaVersion}`} />
                )}
                {typeof providerOutput?.transport === 'string' && (
                  <Param label="Transport" value={providerOutput.transport} />
                )}
                {!isV3 && typeof meta.webSearchCalls === 'number' && (
                  <Param label="Web Searches" value={String(meta.webSearchCalls)} />
                )}
                {firstString(providerOutput?.responseId, meta.responseId) && (
                  <Param
                    label="Response ID"
                    value={firstString(providerOutput?.responseId, meta.responseId) ?? 'Unknown'}
                  />
                )}
              </div>
            </div>
          </div>
        )}
      </div>
      {organizationOpen && (
        <OrganizationDialog
          title="Organize image"
          selectedTagIds={organization.tagIds}
          selectedCollectionIds={organization.collectionIds}
          note={organization.note}
          onClose={() => setOrganizationOpen(false)}
          onSave={async (selection) => {
            const next = {
              tagIds: selection.tagIds,
              collectionIds: selection.collectionIds,
              note: selection.note ?? null,
            }
            await updateImageOrganization({
              images: [{ workspaceId, filename }],
              addTagIds: next.tagIds.filter((id) => !organization.tagIds.includes(id)),
              removeTagIds: organization.tagIds.filter((id) => !next.tagIds.includes(id)),
              addCollectionIds: next.collectionIds.filter((id) => !organization.collectionIds.includes(id)),
              removeCollectionIds: organization.collectionIds.filter((id) => !next.collectionIds.includes(id)),
              note: next.note,
            })
            setOrganization(next)
            setOrganizationError(null)
            setOrganizationOpen(false)
          }}
        />
      )}
    </div>
  )
}

function OrganizationRow({ label, values }: { label: string; values: string[] }) {
  return (
    <div className={styles.organizationRow}>
      <span>{label}</span>
      <div>
        {values.length > 0
          ? values.map((value) => <span className={styles.organizationChip} key={value}>{value}</span>)
          : <span className={styles.organizationEmpty}>None</span>}
      </div>
    </div>
  )
}

/** Prompt section with copy button. */
function PromptSection({ label, text }: { label: string; text: string }) {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')

  const handleCopy = useCallback(() => {
    navigator.clipboard.writeText(text)
      .then(() => {
        setCopyState('copied')
        setTimeout(() => setCopyState('idle'), 1500)
      })
      .catch(() => {
        setCopyState('failed')
        setTimeout(() => setCopyState('idle'), 2000)
      })
  }, [text])

  return (
    <div className={styles.section}>
      <div className={styles.sectionHeader}>
        <span className={styles.sectionLabel}>{label}</span>
        <button
          className={styles.copyBtn}
          type="button"
          onClick={handleCopy}
          title={copyState === 'failed' ? 'Copy failed' : 'Copy to clipboard'}
          aria-label={copyState === 'failed' ? 'Copy failed' : 'Copy to clipboard'}
        >
          {copyState === 'copied'
            ? <Check size={14} aria-hidden="true" />
            : <Copy size={14} aria-hidden="true" />}
        </button>
      </div>
      {copyState === 'failed' && <span className={styles.copyError} role="alert" aria-live="polite">Copy failed</span>}
      <div className={styles.promptBlock}>{text}</div>
    </div>
  )
}

/** Single parameter display. */
function Param({ label, value, warning = false }: { label: string; value: string; warning?: boolean }) {
  return (
    <div className={styles.paramItem}>
      <span className={styles.paramLabel}>{label}</span>
      <span className={`${styles.paramValue} ${warning ? styles.paramWarning : ''}`}>{value || '—'}</span>
    </div>
  )
}
