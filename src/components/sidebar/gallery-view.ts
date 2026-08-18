import type { HistoryEntry } from '../../api/client.ts'
import type { GalleryView, GenerateParams } from '../../stores/useRequestStore.ts'

function quality(value: string): NonNullable<GenerateParams['quality']> {
  return value === 'low' || value === 'medium' || value === 'high' ? value : 'auto'
}

function format(value: string): NonNullable<GenerateParams['format']> {
  return value === 'jpeg' || value === 'webp' ? value : 'png'
}

function background(value: string | null): NonNullable<GenerateParams['background']> {
  return value === 'opaque' || value === 'transparent' ? value : 'auto'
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
      mode: entry.mode === 'direct' ? 'direct' : 'auto',
      model: entry.requested?.model ?? entry.model,
      imageModel: entry.requested?.imageModel ?? entry.imageModel,
      background: background(entry.background),
      moderation: entry.moderation === 'low' ? 'low' : 'auto',
      outputCompression: entry.outputCompression ?? undefined,
    },
    requestedSize: entry.requested?.size ?? entry.size,
    actualWidth: entry.actual?.width ?? null,
    actualHeight: entry.actual?.height ?? null,
    actualFormat: entry.actual?.format ?? format(entry.format),
    warningCodes: entry.warningCodes ?? [],
  }
}
