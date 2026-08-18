import type { HistoryEntry } from '../../api/client.ts'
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
  return {
    filename: entry.filename,
    workspaceId: entry.workspaceId,
    prompt: entry.userPrompt || entry.prompt,
    revisedPrompt: entry.revisedPrompt,
    createdAt: entry.createdAt,
    params: {
      quality: quality(entry.quality),
      size: entry.requested?.size ?? entry.size,
      format: entry.requested?.format ?? format(entry.format),
      approvedPrompt: entry.prompt,
      enhancedPrompt: entry.mode === 'direct' || entry.mode === 'faithful' ? null : entry.prompt,
      promptMode: entry.mode === 'direct' || entry.mode === 'faithful' ? 'faithful' : 'assisted',
      orchestratorModel: entry.requested?.model ?? entry.model,
      background: background(entry.background),
      moderation: entry.moderation === 'low' ? 'low' : 'auto',
      encodingQuality: entry.outputCompression ?? undefined,
    },
    requestedSize: entry.requested?.size ?? entry.size,
    actualWidth: entry.actual?.width ?? null,
    actualHeight: entry.actual?.height ?? null,
    actualFormat: entry.actual?.format ?? format(entry.format),
    warningCodes: entry.warningCodes ?? [],
  }
}
