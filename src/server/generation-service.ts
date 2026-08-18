import type { GeneratedImage } from '../shared/contracts.ts'
import { saveGeneratedImage } from './file-storage.ts'
import { generateImage } from './image-gen.ts'
import type { ClaimedJobItem } from './job-repository.ts'

/** Executes claimed queue items and persists their generated image metadata. */
export class GenerationService {
  async execute(item: ClaimedJobItem, signal: AbortSignal): Promise<GeneratedImage> {
    const result = await generateImage(item.request, signal)
    const saved = await saveGeneratedImage(result.b64, {
      prompt: result.textPrompt,
      userPrompt: item.request.prompt,
      revisedPrompt: result.revisedPrompt,
      mode: item.request.promptMode,
      quality: item.request.quality,
      size: item.request.size,
      format: item.request.format,
      background: item.request.background,
      outputCompression: item.request.encodingQuality ?? null,
      moderation: item.request.moderation,
      model: item.request.orchestratorModel,
      imageModel: result.imageModel ?? 'unknown',
      workspaceId: item.request.workspaceId,
      usage: result.usage,
      webSearchCalls: 0,
      responseId: result.responseId,
    })

    return {
      image: '',
      filename: saved.filename,
      revisedPrompt: saved.revisedPrompt,
      usage: saved.usage,
      width: saved.actual?.width ?? null,
      height: saved.actual?.height ?? null,
      format: saved.actual?.format ?? null,
      requestedSize: saved.requested?.size ?? saved.size,
      warningCodes: saved.warningCodes ?? [],
    }
  }
}
