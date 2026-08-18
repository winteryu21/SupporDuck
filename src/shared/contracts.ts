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

export const DEFAULT_TEXT_MODEL = 'gpt-5.6-terra'
export const DEFAULT_IMAGE_MODEL = 'gpt-image-2'
export const MAX_AUTO_RETRIES = 4
export const MAX_IMAGES_PER_JOB = 8

export type SizeValidation = {
  width: number
  height: number
  error: string | null
}

/** Validate the flexible gpt-image-2 size contract documented by OpenAI. */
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
const sizeSchema = z.string().refine((value) => validateImageSize(value).error === null, {
  message: 'Invalid image size',
})

export const generateRequestSchema = z.object({
  prompt: z.string().trim().min(1).max(30_000),
  quality: z.enum(['auto', 'low', 'medium', 'high']).default('auto'),
  size: sizeSchema.default('auto'),
  format: z.enum(IMAGE_FORMATS).default('png'),
  moderation: z.enum(['auto', 'low']).default('auto'),
  model: z.string().trim().min(1).max(128).default(DEFAULT_TEXT_MODEL),
  imageModel: z.string().trim().min(1).max(128).default(DEFAULT_IMAGE_MODEL),
  mode: z.enum(['auto', 'direct']).default('auto'),
  references: z.array(z.string().min(1).max(30_000_000)).max(5).default([]),
  background: z.enum(['auto', 'opaque', 'transparent']).default('auto'),
  outputCompression: z.number().int().min(0).max(100).optional(),
  n: z.number().int().min(1).max(MAX_IMAGES_PER_JOB).default(1),
  workspaceId: safeIdSchema.nullable().default(null),
  requestId: safeIdSchema.optional(),
  useQualityGuide: z.boolean().default(false),
  useStyleGuide: z.boolean().default(false),
}).superRefine((request, ctx) => {
  if (request.imageModel === DEFAULT_IMAGE_MODEL && request.background === 'transparent') {
    ctx.addIssue({
      code: 'custom',
      path: ['background'],
      message: 'gpt-image-2 does not support transparent backgrounds',
    })
  }
  if (request.format === 'png' && request.outputCompression !== undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['outputCompression'],
      message: 'Output compression is only supported for JPEG and WebP',
    })
  }
})

export type GenerateRequest = z.input<typeof generateRequestSchema>
export type NormalizedGenerateRequest = z.output<typeof generateRequestSchema>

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
  createdAt: number
  updatedAt: number
}

export type JobsResponse = {
  jobs: GenerationJob[]
  byId: Record<string, GenerationJob | null>
}

export type CapabilitiesResponse = {
  textModels: string[]
  imageModels: string[]
  defaults: {
    textModel: string
    imageModel: string
  }
  image: {
    formats: ImageFormat[]
    qualities: Array<'auto' | 'low' | 'medium' | 'high'>
    backgrounds: Array<'auto' | 'opaque'>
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
}
