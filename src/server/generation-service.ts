import type { GeneratedImage } from '../shared/contracts.ts'
import { saveGeneratedImage } from './file-storage.ts'
import { enhanceImagePrompt, generateImage } from './image-gen.ts'
import { JobRepository, type ClaimedJobItem } from './job-repository.ts'

/** Executes claimed queue items and persists their generated image metadata. */
export class GenerationService {
  private readonly repository: JobRepository
  private readonly promptPreparations = new Map<string, Promise<string>>()

  constructor(repository: JobRepository) {
    this.repository = repository
  }

  async execute(item: ClaimedJobItem, signal: AbortSignal): Promise<GeneratedImage> {
    const prompt = await this.preparePrompt(item, signal)
    const result = await generateImage(item.request, prompt, signal)
    const saved = await saveGeneratedImage(result.b64, {
      prompt: result.textPrompt,
      userPrompt: item.request.prompt,
      revisedPrompt: result.revisedPrompt,
      mode: item.request.mode,
      quality: item.request.quality,
      size: item.request.size,
      format: item.request.format,
      background: item.request.background,
      outputCompression: item.request.outputCompression ?? null,
      moderation: item.request.moderation,
      model: item.request.model,
      imageModel: result.imageModel,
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

  private async preparePrompt(item: ClaimedJobItem, signal: AbortSignal): Promise<string> {
    if (item.request.mode === 'direct') return item.request.prompt
    const prepared = item.preparedPrompt ?? this.repository.getPreparedPrompt(item.jobId)
    if (prepared) return prepared

    const existing = this.promptPreparations.get(item.jobId)
    if (existing) return existing

    const preparation = enhanceImagePrompt(item.request, signal).then((prompt) => {
      this.repository.setPreparedPrompt(item.jobId, prompt)
      return prompt
    })
    this.promptPreparations.set(item.jobId, preparation)

    try {
      return await preparation
    } finally {
      if (this.promptPreparations.get(item.jobId) === preparation) {
        this.promptPreparations.delete(item.jobId)
      }
    }
  }
}
