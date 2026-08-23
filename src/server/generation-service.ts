import type { GeneratedImage } from '../shared/contracts.ts'
import { saveGeneratedImage } from './file-storage.ts'
import { generateImage } from './image-gen.ts'
import type { ClaimedJobItem } from './job-repository.ts'
import {
  buildOrchestratorPrompt,
  getOrchestratorPromptVersion,
} from './prompts.ts'

/** Executes claimed queue items and persists their generated image metadata. */
export class GenerationService {
  async execute(item: ClaimedJobItem, signal: AbortSignal): Promise<GeneratedImage> {
    const result = await generateImage(item.request, signal)
    const orchestratorInstruction = item.request.promptMode !== 'direct'
      ? buildOrchestratorPrompt({
          mode: item.request.promptMode,
          useQualityGuide: item.request.useQualityGuide,
          useStyleGuide: item.request.useStyleGuide,
          useWebSearch: item.request.useWebSearch,
          additionalInstructions: item.request.additionalOrchestratorInstructions,
        })
      : null
    const saved = await saveGeneratedImage(result.b64, {
      originalPrompt: item.request.prompt,
      enhancedPrompt: item.request.enhancedPrompt,
      approvedPrompt: item.request.approvedPrompt,
      sentPrompt: result.textPrompt,
      revisedPrompt: result.revisedPrompt,
      promptMode: item.request.promptMode,
      developerPrompt: orchestratorInstruction,
      developerPromptVersion: item.request.promptMode !== 'direct'
        ? getOrchestratorPromptVersion(item.request.promptMode)
        : null,
      quality: item.request.quality,
      size: item.request.size,
      format: item.request.format,
      background: item.request.background,
      encodingQuality: item.request.encodingQuality ?? null,
      moderation: item.request.moderation,
      orchestratorModel: item.request.promptMode === 'direct' ? null : item.request.orchestratorModel,
      requestedImageModel: result.requestedImageModel,
      providerImageModel: result.imageModel,
      transport: result.transport,
      moderationDetails: result.moderationDetails,
      referenceCount: item.request.references.length,
      workspaceId: item.request.workspaceId,
      usage: result.usage,
      responseId: result.responseId,
      useWebSearch: item.request.useWebSearch,
      additionalOrchestratorInstructions: item.request.additionalOrchestratorInstructions ?? null,
      webSearchCalls: result.webSearchCalls,
      webSearchSources: result.webSearchSources,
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
