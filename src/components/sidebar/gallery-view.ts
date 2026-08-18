import type { HistoryEntry } from '../../api/client.ts'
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
  const promptMode = provenance?.mode ?? (
    entry.mode === 'direct' || entry.mode === 'faithful' ? 'faithful' : 'assisted'
  )

  return {
    filename: entry.filename,
    workspaceId: entry.workspaceId,
    prompt: provenance?.original ?? (entry.userPrompt || entry.prompt),
    revisedPrompt: provenance?.revised ?? entry.revisedPrompt,
    createdAt: entry.createdAt,
    params: {
      quality: quality(request?.quality ?? entry.quality),
      size: request?.size ?? entry.requested?.size ?? entry.size,
      format: request?.format ?? entry.requested?.format ?? format(entry.format),
      approvedPrompt: provenance?.approved ?? entry.prompt,
      enhancedPrompt: provenance?.enhanced ?? (promptMode === 'faithful' ? null : entry.prompt),
      promptMode,
      orchestratorModel: request
        ? request.orchestratorModel ?? DEFAULT_ORCHESTRATOR_MODEL
        : entry.requested?.orchestratorModel ?? entry.requested?.model ?? entry.model,
      background: background(request?.background ?? entry.background),
      moderation: (request?.moderation ?? entry.moderation) === 'low' ? 'low' : 'auto',
      encodingQuality: request?.encodingQuality ?? entry.outputCompression ?? undefined,
    },
    requestedSize: request?.size ?? entry.requested?.size ?? entry.size,
    actualWidth: entry.providerOutput?.width ?? entry.actual?.width ?? null,
    actualHeight: entry.providerOutput?.height ?? entry.actual?.height ?? null,
    actualFormat: entry.storedOutput?.format ?? entry.actual?.format ?? format(entry.format),
    warningCodes: entry.warningCodes ?? [],
  }
}
