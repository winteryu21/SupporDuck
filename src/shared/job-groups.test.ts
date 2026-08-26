import { describe, expect, it } from 'vitest'
import type { GeneratedImage, GenerationJob, GenerationJobItem } from './contracts.ts'
import { groupGenerationJobs } from './job-groups.ts'
import { diffPrompts } from './prompt-diff.ts'
import { summarizePromptIntegrity } from './prompt-integrity.ts'

function image(revisedPrompt: string | null): GeneratedImage {
  return {
    image: '',
    filename: 'image.png',
    revisedPrompt,
    usage: null,
    width: 1024,
    height: 1024,
    format: 'png',
    requestedSize: '1024x1024',
    warningCodes: [],
  }
}

function item(id: string, revisedPrompt: string | null): GenerationJobItem {
  return {
    id,
    index: 0,
    status: 'completed',
    attempt: 1,
    maxRetries: 4,
    nextRetryAt: null,
    error: null,
    errorCode: null,
    retryable: false,
    image: image(revisedPrompt),
    imageDeletedAt: null,
    startedAt: 1,
    completedAt: 2,
  }
}

function job(id: string, overrides: Partial<GenerationJob> = {}): GenerationJob {
  const items = overrides.items ?? [item(`${id}_item`, null)]
  return {
    id,
    seq: 1,
    workspaceId: null,
    prompt: 'Original prompt',
    request: {
      prompt: 'Original prompt',
      approvedPrompt: 'Original prompt',
      enhancedPrompt: null,
      promptMode: 'preserve',
      orchestratorModel: 'gpt-5.6-terra',
      quality: 'auto',
      size: 'auto',
      format: 'png',
      moderation: 'low',
      referenceCount: 0,
      background: 'auto',
      n: items.length,
      workspaceId: null,
      useQualityGuide: false,
      useStyleGuide: false,
      tagIds: [],
      collectionIds: [],
      useWebSearch: false,
      pipelineVersion: 'oauth-prompt-modes-v1',
    },
    status: 'completed',
    outcome: 'full',
    progress: {
      total: items.length,
      succeeded: items.length,
      failed: 0,
      running: 0,
      queued: 0,
      retryWaiting: 0,
      cancelled: 0,
      interrupted: 0,
    },
    items,
    images: items.flatMap((entry) => entry.image ? [entry.image] : []),
    attempt: 1,
    maxRetries: 4,
    nextRetryAt: null,
    error: null,
    errorCode: null,
    cancelRequested: false,
    sourceJobId: null,
    batch: null,
    createdAt: 1,
    updatedAt: 2,
    ...overrides,
  }
}

describe('request grouping and prompt integrity', () => {
  it('groups child jobs under one batch while retaining standalone jobs', () => {
    const batch = { id: 'batch_1', seq: 4, runCount: 2, dispatchPolicy: 'global' as const }
    const groups = groupGenerationJobs([
      job('run_1', { seq: 10, batch: { ...batch, index: 0 } }),
      job('run_2', { seq: 11, batch: { ...batch, index: 1 } }),
      job('single', { seq: 12, createdAt: 3 }),
    ])

    expect(groups).toHaveLength(2)
    expect(groups.find((group) => group.kind === 'batch')).toMatchObject({
      batch: { id: 'batch_1', runCount: 2 },
      progress: { total: 2, succeeded: 2 },
    })
  })

  it('keeps partial batches under completed when they contain a result', () => {
    const batch = { id: 'batch_partial', seq: 5, runCount: 2, dispatchPolicy: 'global' as const }
    const groups = groupGenerationJobs([
      job('run_full', { batch: { ...batch, index: 0 } }),
      job('run_partial', {
        batch: { ...batch, index: 1 },
        outcome: 'partial',
        progress: {
          total: 2,
          succeeded: 1,
          failed: 1,
          running: 0,
          queued: 0,
          retryWaiting: 0,
          cancelled: 0,
          interrupted: 0,
        },
      }),
    ])

    expect(groups[0].filter).toBe('completed')
  })

  it('counts exact, revised, and unreported Preserve prompts independently', () => {
    const result = summarizePromptIntegrity([job('integrity', {
      items: [
        item('exact', 'Original prompt'),
        item('revised', 'Revised prompt'),
        item('unknown', null),
      ],
    })])

    expect(result).toEqual({
      applicable: true,
      completed: 3,
      unchanged: 1,
      revised: 1,
      notReported: 1,
    })
  })

  it('produces lossless deterministic prompt diff parts', () => {
    const diff = diffPrompts('A red coat', 'A bright red coat')
    expect(diff.sent.map((part) => part.text).join('')).toBe('A red coat')
    expect(diff.revised.map((part) => part.text).join('')).toBe('A bright red coat')
    expect(diff.revised.some((part) => part.changed && part.text.includes('bright'))).toBe(true)
  })
})
