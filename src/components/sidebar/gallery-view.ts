import type { HistoryEntry, LibraryImageSummary } from '../../api/client.ts'
import { DEFAULT_ORCHESTRATOR_MODEL } from '../../shared/contracts.ts'
import type { GalleryView, GenerateParams } from '../../stores/useRequestStore.ts'

function quality(value: string): NonNullable<GenerateParams['quality']> {
  return value === 'low' || value === 'medium' || value === 'high' ? value : 'auto'
}

function format(value: string): NonNullable<GenerateParams['format']> {
  return value === 'jpeg' || value === 'webp' ? value : 'png'
}

function background(value: string | null): NonNullable<GenerateParams['background']> {
  return value === 'opaque' ? value : 'auto'
}

export function entryToGalleryView(entry: HistoryEntry): GalleryView {
  const provenance = entry.promptProvenance
  const request = entry.request
  const storedMode = provenance?.mode ?? entry.mode
  const promptMode = storedMode === 'direct' && provenance
    ? 'direct'
    : storedMode === 'faithful'
      ? 'direct'
      : storedMode === 'direct' || storedMode === 'preserve'
        ? 'preserve'
        : 'adaptive'
  const originalPrompt = provenance?.original ?? (entry.userPrompt || entry.prompt)
  const storedModeration = request?.moderation ?? entry.moderation

  return {
    filename: entry.filename,
    workspaceId: entry.workspaceId,
    prompt: originalPrompt,
    revisedPrompt: provenance?.revised ?? entry.revisedPrompt,
    createdAt: entry.createdAt,
    params: {
      quality: quality(request?.quality ?? entry.quality),
      size: request?.size ?? entry.requested?.size ?? entry.size,
      format: request?.format ?? entry.requested?.format ?? format(entry.format),
      approvedPrompt: originalPrompt,
      enhancedPrompt: null,
      promptMode,
      orchestratorModel: request
        ? request.orchestratorModel ?? DEFAULT_ORCHESTRATOR_MODEL
        : entry.requested?.orchestratorModel ?? entry.requested?.model ?? entry.model,
      background: background(request?.background ?? entry.background),
      moderation: promptMode === 'direct'
        ? 'provider_default'
        : storedModeration === 'auto' ? 'auto' : 'low',
      useWebSearch: promptMode !== 'direct' && request?.useWebSearch === true,
      additionalOrchestratorInstructions: promptMode === 'preserve'
        ? request?.additionalOrchestratorInstructions ?? null
        : null,
      encodingQuality: request?.encodingQuality ?? entry.outputCompression ?? undefined,
      tagIds: [],
      collectionIds: [],
    },
    requestedSize: request?.size ?? entry.requested?.size ?? entry.size,
    actualWidth: entry.providerOutput?.width ?? entry.actual?.width ?? null,
    actualHeight: entry.providerOutput?.height ?? entry.actual?.height ?? null,
    actualFormat: entry.storedOutput?.format ?? entry.actual?.format ?? format(entry.format),
    warningCodes: entry.warningCodes ?? [],
    referenceCount: request?.referenceCount ?? 0,
  }
}

export function librarySummaryToGalleryView(entry: LibraryImageSummary): GalleryView {
  return {
    filename: entry.filename,
    workspaceId: entry.workspaceId,
    prompt: entry.prompt,
    revisedPrompt: entry.revisedPrompt,
    createdAt: entry.createdAt,
    params: {
      quality: entry.quality,
      size: entry.requestedSize,
      format: entry.format,
      approvedPrompt: entry.prompt,
      enhancedPrompt: null,
      promptMode: entry.promptMode,
      orchestratorModel: entry.orchestratorModel ?? DEFAULT_ORCHESTRATOR_MODEL,
      background: entry.background,
      moderation: entry.moderation,
      useWebSearch: entry.useWebSearch,
      additionalOrchestratorInstructions: entry.additionalOrchestratorInstructions,
      encodingQuality: entry.encodingQuality ?? undefined,
      tagIds: entry.tagIds,
      collectionIds: entry.collectionIds,
    },
    requestedSize: entry.requestedSize,
    actualWidth: entry.actualWidth,
    actualHeight: entry.actualHeight,
    actualFormat: entry.format,
    warningCodes: entry.warningCodes,
    referenceCount: entry.referenceCount,
  }
}
