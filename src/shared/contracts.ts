import { z } from 'zod'

export const JOB_STATUSES = [
  'queued',
  'running',
  'retry_wait',
  'completed',
  'failed',
  'cancelled',
  'interrupted',
] as const

export const jobStatusSchema = z.enum(JOB_STATUSES)
export type JobStatus = z.infer<typeof jobStatusSchema>

export const IMAGE_FORMATS = ['png', 'jpeg', 'webp'] as const
export type ImageFormat = (typeof IMAGE_FORMATS)[number]

export type WebSearchSource = {
  url: string
  title: string | null
}

export const PROMPT_MODES = ['direct', 'preserve', 'adaptive'] as const
export type PromptMode = (typeof PROMPT_MODES)[number]

export const MODERATION_LEVELS = ['provider_default', 'low', 'auto'] as const
export type ModerationLevel = (typeof MODERATION_LEVELS)[number]

export const BATCH_DISPATCH_POLICIES = ['global', 'run_by_run'] as const
export type BatchDispatchPolicy = (typeof BATCH_DISPATCH_POLICIES)[number]

export const DEFAULT_ORCHESTRATOR_MODEL = 'gpt-5.6-terra'
export const DEFAULT_TEXT_MODEL = DEFAULT_ORCHESTRATOR_MODEL
export const PIPELINE_VERSION = 'oauth-prompt-modes-v1'
export const MAX_AUTO_RETRIES = 4
export const MAX_IMAGES_PER_JOB = 8
export const MAX_ORCHESTRATOR_INSTRUCTIONS_LENGTH = 8_000
export const MAX_LIBRARY_LABEL_LENGTH = 80
export const MAX_IMAGE_NOTE_LENGTH = 4_000
export const MAX_IMAGE_ORGANIZATION_ASSIGNMENTS = 50
export const MAX_IMAGE_ORGANIZATION_BATCH = 1_000
export const MIN_BATCH_RUNS = 2
export const MAX_BATCH_RUNS = 50
export const MIN_IMAGE_CONCURRENCY = 1
export const MAX_IMAGE_CONCURRENCY = 128
export const DEFAULT_IMAGE_CONCURRENCY = 48

export type SizeValidation = {
  width: number
  height: number
  error: string | null
}

/** Validate the flexible GPT Image size contract documented by OpenAI. */
export function validateImageSize(size: string): SizeValidation {
  if (size === 'auto') return { width: 0, height: 0, error: null }

  const match = /^(\d+)x(\d+)$/.exec(size)
  if (!match) return { width: 0, height: 0, error: 'Size must use the WxH format' }

  const width = Number(match[1])
  const height = Number(match[2])
  const shortEdge = Math.min(width, height)
  const longEdge = Math.max(width, height)
  const pixels = width * height

  if (width % 16 !== 0 || height % 16 !== 0) {
    return { width, height, error: 'Width and height must be multiples of 16' }
  }
  if (longEdge > 3840) {
    return { width, height, error: 'Maximum edge length is 3840px' }
  }
  if (shortEdge === 0 || longEdge / shortEdge > 3) {
    return { width, height, error: 'Aspect ratio must not exceed 3:1' }
  }
  if (pixels < 655_360) {
    return { width, height, error: 'Total pixels must be at least 655,360' }
  }
  if (pixels > 8_294_400) {
    return { width, height, error: 'Total pixels must not exceed 8,294,400' }
  }

  return { width, height, error: null }
}

const safeIdSchema = z.string().max(128).regex(/^[A-Za-z0-9_-]+$/)
const libraryFilenameSchema = z.string()
  .min(1)
  .max(255)
  .refine((value) => !value.includes('/') && !value.includes('\\') && value !== '.' && value !== '..', {
    message: 'Filename must not contain a path',
  })
const sizeSchema = z.string().refine((value) => validateImageSize(value).error === null, {
  message: 'Invalid image size',
})
const preservedPromptSchema = z.string().max(30_000).refine((value) => value.trim().length > 0, {
  message: 'Prompt cannot be blank',
})
const additionalOrchestratorInstructionsSchema = z.string()
  .max(MAX_ORCHESTRATOR_INSTRUCTIONS_LENGTH)
  .refine((value) => value.trim().length > 0, {
    message: 'Additional orchestrator instructions cannot be blank',
  })
const libraryLabelSchema = z.string().trim().min(1).max(MAX_LIBRARY_LABEL_LENGTH)

export const generateRequestSchema = z.object({
  prompt: preservedPromptSchema,
  approvedPrompt: preservedPromptSchema,
  enhancedPrompt: preservedPromptSchema.nullable().optional().default(null),
  promptMode: z.enum(PROMPT_MODES).default('preserve'),
  orchestratorModel: z.string().trim().min(1).max(128).default(DEFAULT_ORCHESTRATOR_MODEL),
  quality: z.enum(['auto', 'low', 'medium', 'high']).default('auto'),
  size: sizeSchema.default('auto'),
  format: z.enum(IMAGE_FORMATS).default('png'),
  moderation: z.enum(MODERATION_LEVELS).optional(),
  references: z.array(z.string().min(1).max(30_000_000)).max(5).default([]),
  background: z.enum(['auto', 'opaque']).default('auto'),
  encodingQuality: z.number().int().min(1).max(100).optional(),
  n: z.number().int().min(1).max(MAX_IMAGES_PER_JOB).default(1),
  workspaceId: safeIdSchema.nullable().default(null),
  requestId: safeIdSchema.optional(),
  useQualityGuide: z.boolean().default(false),
  useStyleGuide: z.boolean().default(false),
  useWebSearch: z.boolean().default(false),
  additionalOrchestratorInstructions: additionalOrchestratorInstructionsSchema.nullable().optional(),
  tagIds: z.array(safeIdSchema).max(MAX_IMAGE_ORGANIZATION_ASSIGNMENTS).default([]),
  collectionIds: z.array(safeIdSchema).max(MAX_IMAGE_ORGANIZATION_ASSIGNMENTS).default([]),
  pipelineVersion: z.literal(PIPELINE_VERSION).default(PIPELINE_VERSION),
}).transform((request) => ({
  ...request,
  moderation: request.moderation ?? (
    request.promptMode === 'direct' ? 'provider_default' as const : 'low' as const
  ),
})).superRefine((request, ctx) => {
  if (request.approvedPrompt !== request.prompt) {
    ctx.addIssue({
      code: 'custom',
      path: ['approvedPrompt'],
      message: 'Generation modes require the original prompt unchanged before orchestration',
    })
  }
  if (request.enhancedPrompt !== null) {
    ctx.addIssue({
      code: 'custom',
      path: ['enhancedPrompt'],
      message: 'Pre-generation prompt enhancement is no longer supported',
    })
  }
  if (request.promptMode === 'direct' && request.moderation !== 'provider_default') {
    ctx.addIssue({
      code: 'custom',
      path: ['moderation'],
      message: 'Direct mode uses provider-controlled moderation',
    })
  }
  if (request.promptMode !== 'direct' && request.moderation === 'provider_default') {
    ctx.addIssue({
      code: 'custom',
      path: ['moderation'],
      message: 'Preserve and Adaptive modes require low or auto moderation',
    })
  }
  if (request.promptMode !== 'adaptive' && (request.useQualityGuide || request.useStyleGuide)) {
    ctx.addIssue({
      code: 'custom',
      path: ['useQualityGuide'],
      message: 'Enhancement guides are only supported in Adaptive mode',
    })
  }
  if (request.promptMode === 'direct' && request.useWebSearch) {
    ctx.addIssue({
      code: 'custom',
      path: ['useWebSearch'],
      message: 'Web Search is only supported in Preserve and Adaptive modes',
    })
  }
  if (request.promptMode !== 'preserve' && request.additionalOrchestratorInstructions) {
    ctx.addIssue({
      code: 'custom',
      path: ['additionalOrchestratorInstructions'],
      message: 'Additional orchestrator instructions are only supported in Preserve mode',
    })
  }
  if (request.format === 'png' && request.encodingQuality !== undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['encodingQuality'],
      message: 'Encoding quality is only supported for JPEG and WebP',
    })
  }
})

export type GenerateRequest = z.input<typeof generateRequestSchema>
export type NormalizedGenerateRequest = z.output<typeof generateRequestSchema>

export const batchGenerateRequestSchema = z.object({
  request: generateRequestSchema,
  runs: z.number().int().min(MIN_BATCH_RUNS).max(MAX_BATCH_RUNS),
  dispatchPolicy: z.enum(BATCH_DISPATCH_POLICIES).default('global'),
})

export type BatchGenerateRequest = z.input<typeof batchGenerateRequestSchema>
export type NormalizedBatchGenerateRequest = z.output<typeof batchGenerateRequestSchema>

export type PublicGenerateRequest = Omit<NormalizedGenerateRequest, 'references'> & {
  referenceCount: number
}

export type GeneratedImage = {
  image: string
  filename: string
  revisedPrompt: string | null
  usage: Record<string, unknown> | null
  width: number | null
  height: number | null
  format: ImageFormat | null
  requestedSize: string
  warningCodes: string[]
}

export type LibrarySort = 'newest' | 'oldest'

/** Compact, queryable image data used by Library lists and navigation. */
export type LibraryImageSummary = {
  filename: string
  workspaceId: string | null
  createdAt: number
  prompt: string
  revisedPrompt: string | null
  promptMode: PromptMode
  orchestratorModel: string | null
  quality: 'auto' | 'low' | 'medium' | 'high'
  requestedSize: string
  format: ImageFormat
  moderation: ModerationLevel
  background: 'auto' | 'opaque'
  encodingQuality: number | null
  actualWidth: number | null
  actualHeight: number | null
  warningCodes: string[]
  referenceCount: number
  useWebSearch: boolean
  additionalOrchestratorInstructions: string | null
  tagIds: string[]
  collectionIds: string[]
  note: string | null
}

export type LibraryIndexState = {
  status: 'indexing' | 'ready'
  indexed: number
  total: number
}

export type LibraryImagesResponse = {
  entries: LibraryImageSummary[]
  nextCursor: string | null
  total: number
  index: LibraryIndexState
}

export type DeleteStoredImageResponse = {
  ok: true
  workspaceId: string | null
  filename: string
  deletedAt: number
  affectedJobIds: string[]
  cleanupPending: boolean
}

export type LibraryTag = {
  id: string
  name: string
  imageCount: number
  createdAt: number
  updatedAt: number
}

export type LibraryCollection = {
  id: string
  name: string
  imageCount: number
  createdAt: number
  updatedAt: number
}

export type LibraryOrganizationCatalog = {
  tags: LibraryTag[]
  collections: LibraryCollection[]
}

export type LibraryImageOrganization = {
  tagIds: string[]
  collectionIds: string[]
  note: string | null
}

export const createLibraryTagSchema = z.object({ name: libraryLabelSchema })
export const createLibraryCollectionSchema = z.object({ name: libraryLabelSchema })

export type CreateLibraryTag = z.infer<typeof createLibraryTagSchema>
export type CreateLibraryCollection = z.infer<typeof createLibraryCollectionSchema>

export const libraryImageRefSchema = z.object({
  workspaceId: safeIdSchema.nullable().default(null),
  filename: libraryFilenameSchema,
})

export type LibraryImageRef = z.infer<typeof libraryImageRefSchema>

export const imageOrganizationUpdateSchema = z.object({
  images: z.array(libraryImageRefSchema).min(1).max(MAX_IMAGE_ORGANIZATION_BATCH),
  addTagIds: z.array(safeIdSchema).max(MAX_IMAGE_ORGANIZATION_ASSIGNMENTS).default([]),
  removeTagIds: z.array(safeIdSchema).max(MAX_IMAGE_ORGANIZATION_ASSIGNMENTS).default([]),
  addCollectionIds: z.array(safeIdSchema).max(MAX_IMAGE_ORGANIZATION_ASSIGNMENTS).default([]),
  removeCollectionIds: z.array(safeIdSchema).max(MAX_IMAGE_ORGANIZATION_ASSIGNMENTS).default([]),
  note: z.string().max(MAX_IMAGE_NOTE_LENGTH).nullable().optional(),
}).superRefine((value, ctx) => {
  if (value.note !== undefined && value.images.length !== 1) {
    ctx.addIssue({
      code: 'custom',
      path: ['note'],
      message: 'Notes can only be updated for one image at a time',
    })
  }
})

export type ImageOrganizationUpdate = z.infer<typeof imageOrganizationUpdateSchema>

export type GenerationJobItem = {
  id: string
  index: number
  status: JobStatus
  attempt: number
  maxRetries: number
  nextRetryAt: number | null
  error: string | null
  errorCode: string | null
  retryable: boolean
  image: GeneratedImage | null
  imageDeletedAt: number | null
  startedAt: number | null
  completedAt: number | null
}

export type JobProgress = {
  total: number
  succeeded: number
  failed: number
  running: number
  queued: number
  retryWaiting: number
  cancelled: number
  interrupted: number
}

export type RequestGroupFilter = 'active' | 'completed' | 'failed'

export type RequestGroupCounts = Record<RequestGroupFilter, number>

export type RequestPromptIntegrity = {
  applicable: boolean
  completed: number
  unchanged: number
  revised: number
  notReported: number
}

export type RequestGroupSummary = {
  key: string
  kind: 'job' | 'batch'
  id: string
  seq: number
  runCount: number
  dispatchPolicy: BatchDispatchPolicy | null
  prompt: string
  progress: JobProgress
  filter: RequestGroupFilter
  attempt: number
  maxRetries: number
  nextRetryAt: number | null
  error: string | null
  errorCode: string | null
  cancelRequested: boolean
  integrity: RequestPromptIntegrity
  createdAt: number
  updatedAt: number
}

export type GenerationBatchRef = {
  id: string
  seq: number
  index: number
  runCount: number
  dispatchPolicy: BatchDispatchPolicy
}

export type GenerationJob = {
  id: string
  seq: number
  workspaceId: string | null
  prompt: string
  request: PublicGenerateRequest
  status: JobStatus
  outcome: 'full' | 'partial' | null
  progress: JobProgress
  items: GenerationJobItem[]
  images: GeneratedImage[]
  attempt: number
  maxRetries: number
  nextRetryAt: number | null
  error: string | null
  errorCode: string | null
  cancelRequested: boolean
  sourceJobId: string | null
  batch: GenerationBatchRef | null
  createdAt: number
  updatedAt: number
}

export type JobsResponse = {
  jobs: GenerationJob[]
  byId: Record<string, GenerationJob | null>
}

export type RequestGroupsResponse = {
  groups: RequestGroupSummary[]
  counts: RequestGroupCounts
  progress: JobProgress
  nextCursor: {
    completed: number | null
    failed: number | null
  }
}

export type RequestGroupPageResponse = {
  groups: RequestGroupSummary[]
  nextCursor: number | null
}

export type CapabilitiesResponse = {
  orchestratorModels: string[]
  defaults: {
    orchestratorModel: string | null
  }
  imageBackend: {
    type: 'managed'
    label: string
    directModel: string | null
    transports: {
      direct: 'oauth_images'
      orchestrated: 'oauth_responses'
    }
  }
  tools: {
    webSearch: {
      supportedModes: Array<Exclude<PromptMode, 'direct'>>
    }
  }
  image: {
    formats: ImageFormat[]
    qualities: Array<'auto' | 'low' | 'medium' | 'high'>
    backgrounds: Array<'auto' | 'opaque'>
    moderation: {
      direct: {
        configurable: false
        control: 'provider'
      }
      orchestrated: {
        configurable: true
        values: Array<'low' | 'auto'>
      }
    }
    maxImages: number
    size: {
      maxEdge: number
      minPixels: number
      maxPixels: number
      maxAspectRatio: number
      multiple: number
    }
  }
}

export const serverSettingsSchema = z.object({
  maxConcurrent: z.number().int().min(MIN_IMAGE_CONCURRENCY).max(MAX_IMAGE_CONCURRENCY),
})

export type ServerSettings = z.infer<typeof serverSettingsSchema>

export const imageFavoriteInputSchema = z.object({
  workspaceId: safeIdSchema.nullable().default(null),
  filename: libraryFilenameSchema,
  favorite: z.boolean(),
})

export type ImageFavoriteInput = z.infer<typeof imageFavoriteInputSchema>

export type ImageFavorite = {
  workspaceId: string | null
  filename: string
  favoritedAt: number
}

export const recipeSettingsSchema = z.object({
  promptMode: z.enum(PROMPT_MODES),
  orchestratorModel: z.string().trim().min(1).max(128),
  quality: z.enum(['auto', 'low', 'medium', 'high']),
  size: sizeSchema,
  format: z.enum(IMAGE_FORMATS),
  moderation: z.enum(MODERATION_LEVELS),
  background: z.enum(['auto', 'opaque']),
  encodingQuality: z.number().int().min(1).max(100).nullable(),
  n: z.number().int().min(1).max(MAX_IMAGES_PER_JOB),
  useQualityGuide: z.boolean(),
  useStyleGuide: z.boolean(),
  useWebSearch: z.boolean(),
  additionalOrchestratorInstructions: additionalOrchestratorInstructionsSchema.nullable().optional(),
  referenceCount: z.number().int().min(0).max(5),
}).superRefine((settings, ctx) => {
  if (settings.promptMode === 'direct' && settings.moderation !== 'provider_default') {
    ctx.addIssue({
      code: 'custom',
      path: ['moderation'],
      message: 'Direct mode uses provider-controlled moderation',
    })
  }
  if (settings.promptMode !== 'direct' && settings.moderation === 'provider_default') {
    ctx.addIssue({
      code: 'custom',
      path: ['moderation'],
      message: 'Preserve and Adaptive modes require low or auto moderation',
    })
  }
  if (settings.promptMode !== 'adaptive' && (settings.useQualityGuide || settings.useStyleGuide)) {
    ctx.addIssue({
      code: 'custom',
      path: ['useQualityGuide'],
      message: 'Enhancement guides are only supported in Adaptive mode',
    })
  }
  if (settings.promptMode === 'direct' && settings.useWebSearch) {
    ctx.addIssue({
      code: 'custom',
      path: ['useWebSearch'],
      message: 'Web Search is only supported in Preserve and Adaptive modes',
    })
  }
  if (settings.promptMode !== 'preserve' && settings.additionalOrchestratorInstructions) {
    ctx.addIssue({
      code: 'custom',
      path: ['additionalOrchestratorInstructions'],
      message: 'Additional orchestrator instructions are only supported in Preserve mode',
    })
  }
  if (settings.format === 'png' && settings.encodingQuality !== null) {
    ctx.addIssue({
      code: 'custom',
      path: ['encodingQuality'],
      message: 'Encoding quality is only supported for JPEG and WebP',
    })
  }
})

export type RecipeSettings = z.infer<typeof recipeSettingsSchema>

export const recipeSourceSchema = z.object({
  workspaceId: safeIdSchema.nullable(),
  filename: libraryFilenameSchema,
  promptSource: z.enum(['original', 'revised']),
})

export type RecipeSource = z.infer<typeof recipeSourceSchema>

export const createPromptRecipeSchema = z.object({
  name: z.string().trim().min(1).max(120),
  prompt: preservedPromptSchema,
  settings: recipeSettingsSchema,
  source: recipeSourceSchema.nullable().default(null),
})

export type CreatePromptRecipe = z.input<typeof createPromptRecipeSchema>
export type NormalizedCreatePromptRecipe = z.output<typeof createPromptRecipeSchema>

export type PromptRecipe = {
  id: string
  name: string
  prompt: string
  settings: RecipeSettings
  source: RecipeSource | null
  createdAt: number
  updatedAt: number
}

export type HealthResponse = {
  ok: boolean
  server: 'ready'
  database: 'ready' | 'unavailable'
  queue: {
    active: number
    maxConcurrent: number
  }
  oauth: {
    ready: boolean
    ownership: 'owned' | 'external' | 'none'
    version: string
    error: string | null
  }
}

export type ErrorResponse = {
  error: string
  code?: string
  retryable?: boolean
  details?: Array<{ path: string; message: string }>
  restore?: {
    prompt: string
    promptMode: PromptMode
    orchestratorModel: string
    quality: NormalizedGenerateRequest['quality']
    size: string
    format: ImageFormat
    moderation: NormalizedGenerateRequest['moderation']
    background: NormalizedGenerateRequest['background']
    encodingQuality?: number
    n: number
    useQualityGuide: boolean
    useStyleGuide: boolean
    useWebSearch: boolean
    additionalOrchestratorInstructions?: string | null
  }
}
