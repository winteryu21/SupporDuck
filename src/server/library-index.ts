import type { LibraryImageSummary, PromptMode } from '../shared/contracts.ts'
import type { ImageMeta } from './file-storage.ts'

function promptMode(meta: ImageMeta): PromptMode {
  const stored = meta.promptProvenance?.mode ?? meta.mode
  if (stored === 'faithful') return 'direct'
  if (stored === 'direct' && !meta.promptProvenance) return 'preserve'
  if (stored === 'direct' || stored === 'preserve') return stored
  return 'adaptive'
}

function quality(value: string): LibraryImageSummary['quality'] {
  return value === 'low' || value === 'medium' || value === 'high' ? value : 'auto'
}

function format(value: string | undefined): LibraryImageSummary['format'] {
  if (value === 'jpeg' || value === 'jpg') return 'jpeg'
  if (value === 'webp') return 'webp'
  return 'png'
}

function createdAt(meta: ImageMeta): number {
  if (Number.isFinite(meta.createdAt) && meta.createdAt > 0) return meta.createdAt
  const fromFilename = Number(meta.filename.split('_', 1)[0])
  return Number.isFinite(fromFilename) && fromFilename > 0 ? fromFilename : 0
}

/** Convert sidecar versions 2-5 into the compact Library index contract. */
export function imageMetaToLibrarySummary(meta: ImageMeta): LibraryImageSummary {
  const mode = promptMode(meta)
  const request = meta.request
  const provenance = meta.promptProvenance
  const originalPrompt = provenance?.original ?? meta.userPrompt ?? meta.prompt
  const storedFormat = meta.storedOutput?.format ?? meta.actual?.format ?? format(meta.format)
  const storedModeration = request?.moderation ?? meta.moderation

  return {
    filename: meta.filename,
    workspaceId: meta.workspaceId,
    createdAt: createdAt(meta),
    prompt: originalPrompt,
    revisedPrompt: provenance?.revised ?? meta.revisedPrompt,
    promptMode: mode,
    orchestratorModel: mode === 'direct'
      ? null
      : request?.orchestratorModel ?? meta.requested?.orchestratorModel ?? meta.model,
    quality: quality(request?.quality ?? meta.quality),
    requestedSize: request?.size ?? meta.requested?.size ?? meta.size,
    format: storedFormat,
    moderation: mode === 'direct'
      ? 'provider_default'
      : storedModeration === 'auto' ? 'auto' : 'low',
    background: request?.background === 'opaque' || meta.background === 'opaque' ? 'opaque' : 'auto',
    encodingQuality: request?.encodingQuality ?? meta.outputCompression ?? null,
    actualWidth: meta.providerOutput?.width ?? meta.actual?.width ?? null,
    actualHeight: meta.providerOutput?.height ?? meta.actual?.height ?? null,
    warningCodes: meta.warningCodes ?? [],
    referenceCount: request?.referenceCount ?? 0,
    useWebSearch: mode !== 'direct' && request?.useWebSearch === true,
    additionalOrchestratorInstructions: mode === 'preserve'
      ? request?.additionalOrchestratorInstructions ?? null
      : null,
    tagIds: [],
    collectionIds: [],
    note: null,
  }
}
