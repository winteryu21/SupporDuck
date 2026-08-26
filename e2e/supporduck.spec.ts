import { expect, test, type Page } from '@playwright/test'
import type { GenerationJob, LibraryImageSummary } from '../src/shared/contracts.ts'
import { aggregateJobProgress, groupGenerationJobs } from '../src/shared/job-groups.ts'
import { summarizePromptIntegrity } from '../src/shared/prompt-integrity.ts'

const transparentPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)

const image = {
  image: '',
  filename: 'e2e-preview.png',
  revisedPrompt: 'A precise studio photograph with neutral lighting',
  usage: null,
  width: 1024,
  height: 1536,
  format: 'png',
  requestedSize: '1024x1232',
  warningCodes: ['OUTPUT_SIZE_MISMATCH'],
}

const imageMetadata = {
  schemaVersion: 5,
  filename: image.filename,
  userPrompt: 'Original prompt from sidecar',
  prompt: 'Approved prompt sent verbatim',
  revisedPrompt: image.revisedPrompt,
  mode: 'adaptive',
  quality: 'high',
  size: '1024x1232',
  format: 'webp',
  background: 'auto',
  outputCompression: 82,
  moderation: 'low',
  model: 'gpt-5.6-terra',
  imageModel: null,
  createdAt: Date.now(),
  warningCodes: ['OUTPUT_SIZE_MISMATCH'],
  promptProvenance: {
    original: 'Original prompt from sidecar',
    enhanced: null,
    approved: 'Original prompt from sidecar',
    sent: 'Original prompt from sidecar',
    revised: image.revisedPrompt,
    mode: 'adaptive',
  },
  developerInstruction: {
    text: 'Invoke image generation adaptively.',
    version: 'adaptive-orchestrator-v2',
    stage: 'orchestration',
  },
  request: {
    orchestratorModel: 'gpt-5.6-terra',
    imageModel: 'managed',
    quality: 'high',
    size: '1024x1232',
    format: 'webp',
    encodingQuality: 82,
    background: 'auto',
    moderation: 'low',
    referenceCount: 0,
    useWebSearch: true,
  },
  providerOutput: {
    transport: 'oauth_responses_image_generation',
    responseId: 'resp_e2e_provenance',
    imageModel: null,
    width: 1024,
    height: 1536,
    format: 'png',
    usage: { input_tokens: 10, output_tokens: 20, total_tokens: 30 },
    moderationDetails: { filtered: false },
    webSearchCalls: 1,
    webSearchSources: [{ url: 'https://example.com/reference', title: 'Reference' }],
  },
  storedOutput: {
    filename: image.filename,
    width: 1024,
    height: 1536,
    format: 'webp',
    encodingQuality: 82,
  },
}

function toLibrarySummary(entry: Record<string, unknown>): LibraryImageSummary {
  const provenance = entry.promptProvenance as Record<string, unknown> | undefined
  const request = entry.request as Record<string, unknown> | undefined
  const providerOutput = entry.providerOutput as Record<string, unknown> | undefined
  const storedOutput = entry.storedOutput as Record<string, unknown> | undefined
  const mode = provenance?.mode === 'direct' || provenance?.mode === 'preserve'
    ? provenance.mode
    : provenance?.mode === 'faithful' ? 'direct' : 'adaptive'
  return {
    filename: String(entry.filename),
    workspaceId: typeof entry.workspaceId === 'string' ? entry.workspaceId : null,
    createdAt: typeof entry.createdAt === 'number' ? entry.createdAt : 0,
    prompt: String(provenance?.original ?? entry.userPrompt ?? entry.prompt ?? ''),
    revisedPrompt: typeof provenance?.revised === 'string'
      ? provenance.revised
      : typeof entry.revisedPrompt === 'string' ? entry.revisedPrompt : null,
    promptMode: mode,
    orchestratorModel: mode === 'direct'
      ? null
      : typeof request?.orchestratorModel === 'string' ? request.orchestratorModel : 'gpt-5.6-terra',
    quality: request?.quality === 'low' || request?.quality === 'medium' || request?.quality === 'high'
      ? request.quality
      : 'auto',
    requestedSize: typeof request?.size === 'string' ? request.size : String(entry.size ?? 'auto'),
    format: storedOutput?.format === 'jpeg' || storedOutput?.format === 'webp'
      ? storedOutput.format
      : 'png',
    moderation: mode === 'direct'
      ? 'provider_default'
      : request?.moderation === 'auto' ? 'auto' : 'low',
    background: request?.background === 'opaque' ? 'opaque' : 'auto',
    encodingQuality: typeof request?.encodingQuality === 'number' ? request.encodingQuality : null,
    actualWidth: typeof providerOutput?.width === 'number' ? providerOutput.width : null,
    actualHeight: typeof providerOutput?.height === 'number' ? providerOutput.height : null,
    warningCodes: Array.isArray(entry.warningCodes) ? entry.warningCodes as string[] : [],
    referenceCount: typeof request?.referenceCount === 'number' ? request.referenceCount : 0,
    useWebSearch: mode !== 'direct' && request?.useWebSearch === true,
    additionalOrchestratorInstructions: typeof request?.additionalOrchestratorInstructions === 'string'
      ? request.additionalOrchestratorInstructions
      : null,
    tagIds: [],
    collectionIds: [],
    note: null,
  }
}

const runningPrompt = [
  'A precise studio photograph with neutral lighting and carefully staged materials.',
  'Keep the subject centered while preserving generous negative space around the composition.',
  'Use restrained colors, realistic textures, and clean editorial art direction.',
].join('\n')

const runningJob = {
  id: 'job_e2e_running',
  seq: 1,
  workspaceId: null,
  prompt: runningPrompt,
  request: {
    prompt: runningPrompt,
    approvedPrompt: runningPrompt,
    enhancedPrompt: null,
    promptMode: 'adaptive',
    quality: 'high',
    size: '1024x1232',
    format: 'png',
    moderation: 'low',
    orchestratorModel: 'gpt-5.6-terra',
    background: 'auto',
    n: 8,
    workspaceId: null,
    useQualityGuide: false,
    useStyleGuide: false,
    useWebSearch: false,
    referenceCount: 0,
    pipelineVersion: 'oauth-prompt-modes-v1',
  },
  status: 'running',
  outcome: null,
  progress: {
    total: 8,
    succeeded: 1,
    failed: 0,
    running: 3,
    queued: 4,
    retryWaiting: 0,
    cancelled: 0,
    interrupted: 0,
  },
  items: [
    {
      id: 'job_e2e_running_item_0',
      index: 0,
      status: 'completed',
      attempt: 1,
      maxRetries: 4,
      nextRetryAt: null,
      error: null,
      errorCode: null,
      retryable: false,
      image,
      imageDeletedAt: null as number | null,
      startedAt: Date.now() - 5_000,
      completedAt: Date.now() - 1_000,
    },
    ...Array.from({ length: 3 }, (_, offset) => {
      const index = offset + 1
      return {
        id: `job_e2e_running_item_${index}`,
        index,
        status: 'running',
        attempt: 1,
        maxRetries: 4,
        nextRetryAt: null,
        error: null,
        errorCode: null,
        retryable: false,
        image: null,
        imageDeletedAt: null as number | null,
        startedAt: Date.now() - 2_000,
        completedAt: null,
      }
    }),
    ...Array.from({ length: 4 }, (_, offset) => {
      const index = offset + 4
      return {
        id: `job_e2e_running_item_${index}`,
        index,
        status: 'queued',
        attempt: 0,
        maxRetries: 4,
        nextRetryAt: null,
        error: null,
        errorCode: null,
        retryable: false,
        image: null,
        imageDeletedAt: null as number | null,
        startedAt: null,
        completedAt: null,
      }
    }),
  ],
  images: [image],
  attempt: 1,
  maxRetries: 4,
  nextRetryAt: null,
  error: null,
  errorCode: null,
  cancelRequested: false,
  sourceJobId: null,
  createdAt: Date.now() - 10_000,
  updatedAt: Date.now(),
}

function requestOverview(rawJobs: Array<{ id: string } & Record<string, unknown>>) {
  const jobs = rawJobs as GenerationJob[]
  const groups = groupGenerationJobs(jobs).map((group) => {
    const first = group.jobs[0]
    return {
      key: group.key,
      kind: group.kind,
      id: group.batch?.id ?? first.id,
      seq: group.batch?.seq ?? first.seq,
      runCount: group.batch?.runCount ?? 1,
      dispatchPolicy: group.batch?.dispatchPolicy ?? null,
      prompt: group.prompt,
      progress: group.progress,
      filter: group.filter,
      attempt: Math.max(...group.jobs.map((job) => job.attempt)),
      maxRetries: Math.max(...group.jobs.map((job) => job.maxRetries)),
      nextRetryAt: group.jobs.flatMap((job) => job.nextRetryAt === null ? [] : [job.nextRetryAt])
        .sort((left, right) => left - right)[0] ?? null,
      error: group.jobs.find((job) => job.error)?.error ?? null,
      errorCode: group.jobs.find((job) => job.errorCode)?.errorCode ?? null,
      cancelRequested: group.jobs
        .filter((job) => ['queued', 'running', 'retry_wait'].includes(job.status))
        .every((job) => job.cancelRequested),
      integrity: summarizePromptIntegrity(group.jobs),
      createdAt: group.createdAt,
      updatedAt: Math.max(...group.jobs.map((job) => job.updatedAt)),
    }
  })
  return {
    groups,
    counts: {
      active: groups.filter((group) => group.filter === 'active').length,
      completed: groups.filter((group) => group.filter === 'completed').length,
      failed: groups.filter((group) => group.filter === 'failed').length,
    },
    progress: aggregateJobProgress(jobs),
    nextCursor: { completed: null, failed: null },
  }
}

type MockRuntimeOptions = {
  onGenerate?: (body: Record<string, unknown>) => void
  onBatchGenerate?: (body: Record<string, unknown>) => void
  onDeleteImage?: (
    workspaceId: string | null,
    filename: string,
    deletedAt: number,
  ) => void
  onSettings?: (body: Record<string, unknown>) => void
  jobs?: () => Array<{ id: string } & Record<string, unknown>>
  history?: Array<Record<string, unknown>>
}

async function mockRuntime(page: Page, options: MockRuntimeOptions = {}): Promise<void> {
  let history = [...(options.history ?? [])]
  let favorites: Array<Record<string, unknown>> = []
  let recipes: Array<Record<string, unknown>> = []
  let tags: Array<{ id: string; name: string; imageCount: number; createdAt: number; updatedAt: number }> = []
  let collections: Array<{ id: string; name: string; imageCount: number; createdAt: number; updatedAt: number }> = []
  const imageOrganization = new Map<string, { tagIds: string[]; collectionIds: string[]; note: string | null }>()
  await page.route('**/api/health', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({
      ok: true,
      server: 'ready',
      database: 'ready',
      queue: { active: 1, maxConcurrent: 48 },
      oauth: { ready: true, ownership: 'external', version: '2.0.0', error: null },
    }),
  }))
  await page.route('**/api/capabilities', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({
      orchestratorModels: ['gpt-5.6-terra', 'gpt-5.6-sol', 'gpt-5.6-luna'],
      defaults: { orchestratorModel: 'gpt-5.6-terra' },
      imageBackend: {
        type: 'managed',
        label: 'Managed by OpenAI',
        directModel: 'gpt-image-2',
        transports: { direct: 'oauth_images', orchestrated: 'oauth_responses' },
      },
      tools: {
        webSearch: { supportedModes: ['preserve', 'adaptive'] },
      },
      image: {
        formats: ['png', 'jpeg', 'webp'],
        qualities: ['auto', 'low', 'medium', 'high'],
        backgrounds: ['auto', 'opaque'],
        moderation: {
          direct: { configurable: false, control: 'provider' },
          orchestrated: { configurable: true, values: ['low', 'auto'] },
        },
        maxImages: 8,
        size: { maxEdge: 3840, minPixels: 655360, maxPixels: 8294400, maxAspectRatio: 3, multiple: 16 },
      },
    }),
  }))
  await page.route('**/api/jobs**', (route) => {
    const jobs = options.jobs?.() ?? [runningJob]
    const url = new URL(route.request().url())
    const jobId = /^\/api\/jobs\/([^/]+)$/.exec(url.pathname)?.[1]
    if (jobId) {
      return route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ job: jobs.find((job) => job.id === jobId) ?? jobs[0] }),
      })
    }
    return route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ jobs, byId: Object.fromEntries(jobs.map((job) => [job.id, job])) }),
    })
  })
  await page.route('**/api/request-groups*', (route) => {
    const jobs = options.jobs?.() ?? [runningJob]
    const url = new URL(route.request().url())
    if (url.pathname.endsWith('/page')) {
      return route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ groups: [], nextCursor: null }),
      })
    }
    return route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(requestOverview(jobs)),
    })
  })
  await page.route('**/api/batches/*', (route) => {
    const jobs = options.jobs?.() ?? [runningJob]
    const batchId = new URL(route.request().url()).pathname.split('/').pop()
    return route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ jobs: jobs.filter((job) => (
        (job.batch as { id?: string } | undefined)?.id === batchId
      )) }),
    })
  })
  let maxConcurrent = 48
  await page.route('**/api/settings', async (route) => {
    if (route.request().method() === 'PATCH') {
      const body = route.request().postDataJSON() as Record<string, unknown>
      options.onSettings?.(body)
      if (typeof body.maxConcurrent === 'number') maxConcurrent = body.maxConcurrent
    }
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ maxConcurrent }),
    })
  })
  await page.route('**/api/generate', async (route) => {
    options.onGenerate?.(route.request().postDataJSON() as Record<string, unknown>)
    await route.fulfill({
      status: 202,
      contentType: 'application/json',
      body: JSON.stringify({ jobId: 'job_e2e_new' }),
    })
  })
  await page.route('**/api/generate-batch', async (route) => {
    options.onBatchGenerate?.(route.request().postDataJSON() as Record<string, unknown>)
    await route.fulfill({
      status: 202,
      contentType: 'application/json',
      body: JSON.stringify({
        batchId: 'batch_e2e',
        jobIds: ['batch_e2e_run_1', 'batch_e2e_run_2', 'batch_e2e_run_3'],
      }),
    })
  })
  await page.route('**/api/favorites', async (route) => {
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON() as {
        workspaceId: string | null
        filename: string
        favorite: boolean
      }
      const key = `${body.workspaceId ?? ''}:${body.filename}`
      favorites = favorites.filter((favorite) => (
        `${favorite.workspaceId ?? ''}:${favorite.filename}` !== key
      ))
      if (body.favorite) {
        const entry = history.find((candidate) => candidate.filename === body.filename)
        if (entry) {
          favorites.unshift({
            workspaceId: body.workspaceId,
            filename: body.filename,
            favoritedAt: Date.now(),
            entry: { ...entry, workspaceId: body.workspaceId },
          })
        }
      }
      return route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          favorite: body.favorite
            ? { workspaceId: body.workspaceId, filename: body.filename, favoritedAt: Date.now() }
            : null,
        }),
      })
    }
    return route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ favorites }),
    })
  })
  await page.route('**/api/recipes*', async (route) => {
    const url = new URL(route.request().url())
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON() as Record<string, unknown>
      const recipe = {
        ...body,
        id: `recipe_e2e_${recipes.length + 1}`,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }
      recipes.unshift(recipe)
      return route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({ recipe }),
      })
    }
    if (route.request().method() === 'DELETE') {
      const id = url.pathname.split('/').pop()
      recipes = recipes.filter((recipe) => recipe.id !== id)
      return route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ ok: true }),
      })
    }
    return route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ recipes }),
    })
  })
  await page.route('**/api/library/tags', async (route) => {
    const body = route.request().postDataJSON() as { name: string }
    const existing = tags.find((tag) => tag.name.toLowerCase() === body.name.trim().toLowerCase())
    const tag = existing ?? {
      id: `tag_e2e_${tags.length + 1}`,
      name: body.name.trim(),
      imageCount: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }
    if (!existing) tags = [...tags, tag]
    await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ tag }) })
  })
  await page.route('**/api/library/collections', async (route) => {
    const body = route.request().postDataJSON() as { name: string }
    const existing = collections.find((collection) => (
      collection.name.toLowerCase() === body.name.trim().toLowerCase()
    ))
    const collection = existing ?? {
      id: `collection_e2e_${collections.length + 1}`,
      name: body.name.trim(),
      imageCount: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }
    if (!existing) collections = [...collections, collection]
    await route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({ collection }),
    })
  })
  await page.route('**/api/library/organization**', async (route) => {
    const url = new URL(route.request().url())
    const method = route.request().method()
    if (url.pathname.endsWith('/image')) {
      const key = `${url.searchParams.get('workspaceId') ?? ''}:${url.searchParams.get('filename') ?? ''}`
      return route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify(imageOrganization.get(key) ?? {
          tagIds: [],
          collectionIds: [],
          note: null,
        }),
      })
    }
    if (method === 'PATCH') {
      const body = route.request().postDataJSON() as {
        images: Array<{ workspaceId: string | null; filename: string }>
        addTagIds?: string[]
        removeTagIds?: string[]
        addCollectionIds?: string[]
        removeCollectionIds?: string[]
        note?: string | null
      }
      for (const image of body.images) {
        const key = `${image.workspaceId ?? ''}:${image.filename}`
        const current = imageOrganization.get(key) ?? { tagIds: [], collectionIds: [], note: null }
        imageOrganization.set(key, {
          tagIds: [...new Set([
            ...current.tagIds.filter((id) => !(body.removeTagIds ?? []).includes(id)),
            ...(body.addTagIds ?? []),
          ])],
          collectionIds: [...new Set([
            ...current.collectionIds.filter((id) => !(body.removeCollectionIds ?? []).includes(id)),
            ...(body.addCollectionIds ?? []),
          ])],
          note: body.note === undefined ? current.note : body.note,
        })
      }
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true }) })
    }
    return route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ tags, collections }),
    })
  })
  await page.route('**/api/library/images*', async (route) => {
    if (route.request().method() === 'DELETE') {
      const body = route.request().postDataJSON() as {
        workspaceId: string | null
        filename: string
      }
      const deletedAt = Date.now()
      history = history.filter((entry) => !(
        entry.workspaceId === body.workspaceId && entry.filename === body.filename
      ))
      favorites = favorites.filter((favorite) => !(
        favorite.workspaceId === body.workspaceId && favorite.filename === body.filename
      ))
      const jobs = options.jobs?.() ?? [runningJob]
      const affectedJobIds = jobs.filter((job) => (
        job.workspaceId === body.workspaceId &&
        Array.isArray(job.items) &&
        job.items.some((item) => (
          typeof item === 'object' && item !== null &&
          'image' in item && typeof item.image === 'object' && item.image !== null &&
          'filename' in item.image && item.image.filename === body.filename
        ))
      )).map((job) => job.id)
      options.onDeleteImage?.(body.workspaceId, body.filename, deletedAt)
      return route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          workspaceId: body.workspaceId,
          filename: body.filename,
          deletedAt,
          affectedJobIds,
          cleanupPending: false,
        }),
      })
    }
    const url = new URL(route.request().url())
    const workspaceId = url.searchParams.get('workspaceId')
    const allWorkspaces = url.searchParams.get('scope') === 'all'
    const tagIds = url.searchParams.getAll('tagId')
    const collectionIds = url.searchParams.getAll('collectionId')
    const untagged = url.searchParams.get('untagged') === 'true'
    const query = (url.searchParams.get('query') ?? '').trim().toLowerCase()
    const sort = url.searchParams.get('sort') === 'oldest' ? 'oldest' : 'newest'
    const limit = Number(url.searchParams.get('limit') ?? 100)
    const offset = Number(url.searchParams.get('cursor')?.split(':', 1)[0] ?? 0)
    const matching = history.map(toLibrarySummary).map((entry) => {
      const organization = imageOrganization.get(`${entry.workspaceId ?? ''}:${entry.filename}`)
      return organization ? { ...entry, ...organization } : entry
    }).filter((entry) => (
      (allWorkspaces || entry.workspaceId === workspaceId) &&
      (tagIds.length === 0 || tagIds.some((id) => entry.tagIds.includes(id))) &&
      (collectionIds.length === 0 || collectionIds.some((id) => entry.collectionIds.includes(id))) &&
      (!untagged || (entry.tagIds.length === 0 && entry.collectionIds.length === 0)) && (
        !query || entry.prompt.toLowerCase().includes(query) ||
        (entry.revisedPrompt?.toLowerCase().includes(query) ?? false) ||
        (entry.note?.toLowerCase().includes(query) ?? false)
      )
    )).sort((left, right) => {
      const difference = left.createdAt - right.createdAt || left.filename.localeCompare(right.filename)
      return sort === 'oldest' ? difference : -difference
    })
    const entries = matching.slice(offset, offset + limit)
    const nextOffset = offset + entries.length
    return route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        entries,
        total: matching.length,
        nextCursor: nextOffset < matching.length ? `${nextOffset}:0` : null,
        index: { status: 'ready', indexed: history.length, total: history.length },
      }),
    })
  })
  await page.route('**/api/history*', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ entries: history }),
  }))
  await page.route('**/images/**', (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.has('meta')) {
      return route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify(imageMetadata),
      })
    }
    return route.fulfill({ contentType: 'image/png', body: transparentPng })
  })
}

test('shows server-owned item progress without viewport overflow', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await mockRuntime(page)
  await page.goto('/')

  await expect(page.getByText('3 generating · 1 done · 4 waiting', { exact: true })).toBeVisible()
  await page.getByText('A precise studio photograph with neutr...', { exact: true }).click()
  await expect(page.getByText('Request #1', { exact: true })).toBeVisible()
  await expect(page.getByText('3 running · 1 complete · 4 queued', { exact: true })).toBeVisible()
  await expect(page.getByText('Size mismatch', { exact: true })).toBeVisible()

  const progressItems = page.getByRole('list', { name: 'Image progress' }).getByRole('listitem')
  await expect(progressItems).toHaveCount(8)
  await expect(page.getByRole('listitem', { name: 'Image 1: Completed' })).toBeVisible()
  await expect(page.getByRole('listitem', { name: 'Image 2: Generating' })).toBeVisible()
  await expect(page.getByRole('listitem', { name: 'Image 5: Queued' })).toBeVisible()

  const promptPreview = page.getByTitle('View full prompt and request details')
  const promptBox = await promptPreview.boundingBox()
  expect(promptBox?.height ?? Infinity).toBeLessThan(44)

  const completedItem = page.getByRole('button', { name: 'Image 1, completed' })
  await expect(completedItem.locator('img[src$="?thumb"]')).toHaveCount(1)
  const itemBox = await completedItem.boundingBox()
  expect(itemBox).not.toBeNull()
  expect(Math.abs((itemBox?.width ?? 0) / (itemBox?.height ?? 1) - (1024 / 1232))).toBeLessThan(0.02)

  const layout = await page.evaluate(() => {
    const root = document.documentElement
    const sidebar = document.querySelector('aside')?.getBoundingClientRect()
    const main = document.querySelector('main')?.getBoundingClientRect()
    return {
      horizontalOverflow: root.scrollWidth - root.clientWidth,
      sidebarRight: sidebar?.right ?? 0,
      mainLeft: main?.left ?? 0,
      mainRight: main?.right ?? 0,
      viewportWidth: window.innerWidth,
    }
  })
  expect(layout.horizontalOverflow).toBeLessThanOrEqual(1)
  expect(layout.sidebarRight).toBeLessThanOrEqual(layout.mainLeft)
  expect(layout.mainRight).toBeLessThanOrEqual(layout.viewportWidth + 1)
  expect(pageErrors).toEqual([])

  await page.screenshot({ path: testInfo.outputPath('job-progress.png'), fullPage: true })

  await page.getByRole('button', { name: 'Request information' }).click()
  const requestInfo = page.getByRole('dialog', { name: 'Request information' })
  await expect(requestInfo).toBeVisible()
  await expect(requestInfo.getByText(runningPrompt, { exact: true })).toBeVisible()
  await expect(requestInfo.getByText('Requested size').locator('..')).toContainText('1024×1232')
  await expect(requestInfo.getByText('Progress').locator('..')).toContainText('3 running · 1 complete · 4 queued')
  await page.screenshot({ path: testInfo.outputPath('request-info.png'), fullPage: true })
  await requestInfo.getByRole('button', { name: 'Close' }).click()
  await expect(requestInfo).toHaveCount(0)

  await completedItem.click()
  await page.getByRole('button', { name: 'Image information' }).click()
  await expect(page.getByText('Original', { exact: true })).toBeVisible()
  await expect(page.getByText('Approved', { exact: true })).toBeVisible()
  await expect(page.getByText('Sent to OpenAI', { exact: true })).toBeVisible()
  await expect(page.getByText('Revised by OpenAI', { exact: true })).toBeVisible()
  await expect(page.getByText('Provider Image Model').locator('..')).toContainText('Not reported')
  await expect(page.getByText('Provider Actual Size').locator('..')).toContainText('1024×1536')
  await expect(page.getByText('Requested Size').locator('..')).toContainText('1024×1232')
  await expect(page.getByText('Web Search', { exact: true }).locator('..')).toContainText('Allowed')
  await expect(page.getByText('Search Calls', { exact: true }).locator('..')).toContainText('1')
  await expect(page.getByRole('link', { name: 'Reference' })).toHaveAttribute(
    'href',
    'https://example.com/reference',
  )
  await page.screenshot({ path: testInfo.outputPath('image-provenance.png'), fullPage: true })
})

test('deletes a stored image while retaining its completed Queue slot', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-1280x720', 'One viewport covers deletion state')
  let currentJob = structuredClone(runningJob)
  let deletedFilename: string | null = null
  await mockRuntime(page, {
    jobs: () => [currentJob],
    onDeleteImage: (_workspaceId, filename, deletedAt) => {
      deletedFilename = filename
      currentJob = {
        ...currentJob,
        items: currentJob.items.map((item) => (
          item.image?.filename === filename ? { ...item, imageDeletedAt: deletedAt } : item
        )),
        images: currentJob.images.filter((entry) => entry.filename !== filename),
      }
    },
  })
  await page.goto('/')

  await page.getByText('A precise studio photograph with neutr...', { exact: true }).click()
  await page.getByRole('button', { name: 'Image 1, completed' }).click()
  await expect(page.getByRole('main').getByText('Library', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Delete image' }).click()

  const dialog = page.getByRole('alertdialog', { name: 'Permanently delete image?' })
  await expect(dialog).toContainText('The full-resolution image, metadata, and thumbnail will be deleted.')
  await dialog.getByRole('button', { name: 'Delete image' }).click()

  await expect(page.getByText('Request #1', { exact: true })).toBeVisible()
  await expect(page.getByText('3 running · 1 complete · 4 queued', { exact: true })).toBeVisible()
  const deletedSlot = page.locator('[aria-label="Image 1, deleted"]')
  await expect(deletedSlot).toBeVisible()
  await expect(deletedSlot.getByText('Deleted', { exact: true })).toBeVisible()
  await expect(deletedSlot.locator('img')).toHaveCount(0)
  await expect(page.getByText('Image permanently deleted', { exact: true })).toBeVisible()
  expect(deletedFilename).toBe(image.filename)
})

test('returns from an image to the previous Queue scroll position', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-1280x720', 'One viewport covers Queue restoration')
  const images = Array.from({ length: 32 }, (_, index) => ({
    ...image,
    filename: `queue-result-${index + 1}.png`,
    revisedPrompt: null,
    warningCodes: [],
  }))
  const completedJob = {
    ...runningJob,
    status: 'completed',
    outcome: 'full',
    request: { ...runningJob.request, n: images.length },
    progress: {
      total: images.length,
      succeeded: images.length,
      failed: 0,
      running: 0,
      queued: 0,
      retryWaiting: 0,
      cancelled: 0,
      interrupted: 0,
    },
    items: images.map((entry, index) => ({
      id: `job_e2e_completed_item_${index}`,
      index,
      status: 'completed',
      attempt: 1,
      maxRetries: 4,
      nextRetryAt: null,
      error: null,
      errorCode: null,
      retryable: false,
      image: entry,
      imageDeletedAt: null as number | null,
      startedAt: Date.now() - 5_000,
      completedAt: Date.now() - (images.length - index) * 10,
    })),
    images,
  }
  await mockRuntime(page, { jobs: () => [completedJob] })
  await page.goto('/')

  await page.getByRole('tab', { name: 'Completed, 1 request' }).click()
  await page.getByText('A precise studio photograph with neutr...', { exact: true }).click()
  const queueViewport = page.locator('[data-queue-scroll="job"]')
  await queueViewport.evaluate((element) => { element.scrollTop = element.scrollHeight })
  const previousScrollTop = await queueViewport.evaluate((element) => element.scrollTop)
  expect(previousScrollTop).toBeGreaterThan(200)

  await page.getByRole('button', { name: 'Image 32, completed' }).click()
  await expect(page.getByRole('button', { name: 'Back to request' })).toBeVisible()
  await page.getByRole('button', { name: 'Back to request' }).click()

  await expect(page.getByText('Request #1', { exact: true })).toBeVisible()
  await expect.poll(async () => (
    page.locator('[data-queue-scroll="job"]').evaluate((element) => element.scrollTop)
  )).toBe(previousScrollTop)
  await expect(page.getByRole('button', { name: 'Image 32, completed' })).toBeInViewport()
})

test('marks request activity in tabs that are not being viewed', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-1280x720', 'One viewport covers tab activity')

  const secondRunningJob = {
    ...runningJob,
    id: 'job_e2e_second',
    seq: 2,
    prompt: 'A second request that will fail',
    items: runningJob.items.map((item) => ({
      ...item,
      id: item.id.replace('job_e2e_running', 'job_e2e_second'),
    })),
  }
  const completedJob = {
    ...runningJob,
    status: 'completed',
    outcome: 'full',
    progress: {
      total: 8,
      succeeded: 8,
      failed: 0,
      running: 0,
      queued: 0,
      retryWaiting: 0,
      cancelled: 0,
      interrupted: 0,
    },
  }
  const failedJob = {
    ...secondRunningJob,
    status: 'failed',
    progress: {
      total: 8,
      succeeded: 0,
      failed: 8,
      running: 0,
      queued: 0,
      retryWaiting: 0,
      cancelled: 0,
      interrupted: 0,
    },
    error: 'OpenAI returned no generated image.',
    errorCode: 'EMPTY_IMAGE_RESULT',
  }
  let jobs: Array<{ id: string } & Record<string, unknown>> = [runningJob, secondRunningJob]

  await mockRuntime(page, { jobs: () => jobs })
  await page.goto('/')

  const completedTab = page.getByRole('tab').filter({ hasText: 'Completed' })
  const failedTab = page.getByRole('tab').filter({ hasText: 'Failed' })
  await expect(completedTab).toHaveAttribute('data-has-new', 'false')
  await expect(failedTab).toHaveAttribute('data-has-new', 'false')

  jobs = [completedJob, secondRunningJob]
  await expect(completedTab).toHaveAttribute('data-has-new', 'true')
  await expect(completedTab).toHaveAttribute('aria-label', 'Completed, 1 request, new activity')
  await page.screenshot({ path: testInfo.outputPath('completed-tab-activity.png'), fullPage: true })

  await completedTab.click()
  await expect(completedTab).toHaveAttribute('data-has-new', 'false')

  jobs = [completedJob, failedJob]
  await expect(failedTab).toHaveAttribute('data-has-new', 'true')
  await expect(failedTab).toHaveAttribute('aria-label', 'Failed, 1 request, new activity')
  await page.screenshot({ path: testInfo.outputPath('failed-tab-activity.png'), fullPage: true })
})

test('shows partial batch success rate under Completed', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-1280x720', 'One viewport covers terminal metrics')
  const batch = { id: 'batch_partial', seq: 8, runCount: 2, dispatchPolicy: 'global' as const }
  const partialJobs = [0, 1].map((index) => ({
    ...runningJob,
    id: `batch_partial_run_${index}`,
    seq: 10 + index,
    batch: { ...batch, index },
    status: 'completed',
    outcome: 'partial',
    progress: {
      total: 10,
      succeeded: 7,
      failed: 3,
      running: 0,
      queued: 0,
      retryWaiting: 0,
      cancelled: 0,
      interrupted: 0,
    },
    error: 'Some images were not generated.',
    errorCode: 'EMPTY_IMAGE_RESULT',
  }))
  await mockRuntime(page, { jobs: () => partialJobs })
  await page.goto('/')

  const completedTab = page.getByRole('tab', { name: 'Completed, 1 request' })
  await expect(completedTab).toBeVisible()
  await completedTab.click()
  await expect(page.getByText('Partial 14/20 · 70%', { exact: true })).toBeVisible()
})

test('persists the functional theme toggle', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-1280x720', 'One viewport is sufficient for persistence')
  await mockRuntime(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'Switch to light theme' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
})

test('queues an exact Preserve prompt', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-1280x720', 'One viewport covers the payload contract')
  let submitted: Record<string, unknown> | null = null
  await mockRuntime(page, { onGenerate: (body) => { submitted = body } })
  await page.goto('/')

  const original = '  Preserve this prompt exactly.  '
  await page.getByPlaceholder('Describe the image you want to generate...').fill(original)
  await page.getByRole('button', { name: 'Generate', exact: true }).click()

  await expect.poll(() => submitted).not.toBeNull()
  expect(submitted).toMatchObject({
    prompt: original,
    approvedPrompt: original,
    enhancedPrompt: null,
    promptMode: 'preserve',
    moderation: 'low',
    useWebSearch: false,
  })
})

test('queues repeated runs as one grouped batch', async ({ page }, testInfo) => {
  let submitted: Record<string, unknown> | null = null
  let jobs: Array<{ id: string } & Record<string, unknown>> = []
  const prompt = 'A consistent product study for a grouped batch'

  await mockRuntime(page, {
    jobs: () => jobs,
    onBatchGenerate: (body) => {
      submitted = body
      const batch = {
        id: 'batch_e2e',
        seq: 7,
        runCount: 3,
        dispatchPolicy: 'run_by_run',
      }
      const request = {
        ...runningJob.request,
        prompt,
        approvedPrompt: prompt,
        promptMode: 'preserve',
        n: 8,
      }
      const batchNow = Date.now()
      const completedItems = Array.from({ length: 8 }, (_, index) => ({
        ...runningJob.items[0],
        id: `batch_e2e_run_1_item_${index}`,
        index,
        image: {
          ...image,
          filename: `batch-complete-${index + 1}.png`,
          revisedPrompt: `Batch revision ${index + 1}`,
        },
        completedAt: batchNow - (index === 4 ? 5_000 : 1_000),
      }))
      const runningItems = runningJob.items.map((item, index) => ({
        ...item,
        id: item.id.replace('job_e2e_running', 'batch_e2e_run_2'),
        completedAt: index === 0 ? batchNow - 500 : item.completedAt,
      }))
      const failedItems = Array.from({ length: 8 }, (_, index) => ({
        ...runningJob.items[7],
        id: `batch_e2e_run_3_item_${index}`,
        index,
        status: 'failed',
        attempt: 1,
        error: 'OpenAI returned no generated image.',
        errorCode: 'EMPTY_IMAGE_RESULT',
        completedAt: Date.now(),
      }))
      jobs = [{
        ...runningJob,
        id: 'batch_e2e_run_1',
        seq: 20,
        prompt,
        request,
        batch: { ...batch, index: 0 },
        status: 'completed',
        outcome: 'full',
        progress: {
          total: 8,
          succeeded: 8,
          failed: 0,
          running: 0,
          queued: 0,
          retryWaiting: 0,
          cancelled: 0,
          interrupted: 0,
        },
        items: completedItems,
        images: completedItems.map((item) => item.image),
      }, {
        ...runningJob,
        id: 'batch_e2e_run_2',
        seq: 21,
        prompt,
        request,
        batch: { ...batch, index: 1 },
        items: runningItems,
      }, {
        ...runningJob,
        id: 'batch_e2e_run_3',
        seq: 22,
        prompt,
        request,
        batch: { ...batch, index: 2 },
        status: 'failed',
        progress: {
          total: 8,
          succeeded: 0,
          failed: 8,
          running: 0,
          queued: 0,
          retryWaiting: 0,
          cancelled: 0,
          interrupted: 0,
        },
        items: failedItems,
        images: [],
        error: 'OpenAI returned no generated image.',
        errorCode: 'EMPTY_IMAGE_RESULT',
      }]
    },
  })
  await page.goto('/')

  await page.getByRole('button', { name: /Parameters/ }).click()
  const increaseCount = page.getByRole('button', { name: 'Increase image count' })
  for (let count = 1; count < 8; count++) await increaseCount.click()
  await page.getByPlaceholder('Describe the image you want to generate...').fill(prompt)
  await page.getByRole('button', { name: 'Batch…', exact: true }).click()
  const batchDialog = page.getByRole('dialog', { name: 'Batch generation' })
  await expect(batchDialog).toBeVisible()
  await page.getByRole('button', { name: 'Batch…', exact: true }).click()
  await expect(batchDialog).toBeHidden()
  await page.getByRole('button', { name: 'Batch…', exact: true }).click()
  await expect(batchDialog).toBeVisible()
  await batchDialog.getByRole('spinbutton', { name: 'Runs' }).fill('3')
  await batchDialog.getByRole('button', { name: 'Run by run' }).click()
  await batchDialog.getByRole('button', { name: 'Queue 3 runs' }).click()

  await expect.poll(() => submitted).not.toBeNull()
  expect(submitted).toMatchObject({
    runs: 3,
    dispatchPolicy: 'run_by_run',
    request: {
      prompt,
      approvedPrompt: prompt,
      n: 8,
    },
  })
  await expect(page.getByText('B#7', { exact: true })).toBeVisible()
  await expect(page.getByText(/3 runs · 3 generating · 9 done · 8 failed · 4 waiting/)).toBeVisible()
  await page.getByText('B#7', { exact: true }).click()
  await expect(page.getByText('Batch #7', { exact: true })).toBeVisible()
  await expect(page.getByText('All runs', { exact: true })).toBeVisible()
  const runs = page.getByRole('list', { name: 'Batch runs' }).getByRole('listitem')
  await expect(runs).toHaveCount(3)
  await expect(page.getByRole('listitem', { name: 'Run 1, Completed, 8 of 8 complete' })).toBeVisible()
  await expect(page.getByRole('listitem', { name: 'Run 2, Generating, 1 of 8 complete' })).toBeVisible()
  await expect(page.getByRole('listitem', { name: 'Run 3, Failed, 0 of 8 complete' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Cancel run 2' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Retry failed images in run 3' })).toBeVisible()
  await expect(page.getByText('OpenAI revised 9/9', { exact: true })).toBeVisible()
  await expect(page.locator('img[src*="batch-complete-"][src$="?thumb"]')).toHaveCount(8)

  await page.getByRole('button', {
    name: 'Compare revised prompt for run 1 image 1',
    exact: true,
  }).click()
  const comparison = page.getByRole('dialog')
  await expect(comparison).toBeVisible()
  await expect(comparison).toHaveAccessibleName('Prompt comparison · Run 1 · Image 1')
  await expect(comparison.getByText('1 of 9', { exact: true })).toBeVisible()
  await expect(comparison.getByRole('button', { name: 'Previous revised prompt' })).toBeDisabled()
  await expect(comparison.locator('section').nth(1).getByText('Batch revision 1', { exact: true })).toBeVisible()
  await comparison.getByRole('button', { name: 'Next revised prompt' }).click()
  await expect(comparison).toHaveAccessibleName('Prompt comparison · Run 1 · Image 2')
  await expect(comparison.locator('section').nth(1).getByText('Batch revision 2', { exact: true })).toBeVisible()
  for (let index = 0; index < 7; index++) await page.keyboard.press('ArrowRight')
  await expect(comparison).toHaveAccessibleName('Prompt comparison · Run 2 · Image 1')
  await expect(comparison.getByText('9 of 9', { exact: true })).toBeVisible()
  await expect(comparison.getByRole('button', { name: 'Next revised prompt' })).toBeDisabled()
  await comparison.getByRole('button', { name: 'Close', exact: true }).click()

  await page.getByRole('button', { name: 'Open run 2', exact: true }).click()
  const runSelect = page.getByLabel('Run', { exact: true })
  await expect(runSelect).toHaveValue('batch_e2e_run_2')
  await runSelect.selectOption('__all__')
  await expect(page.getByText('All runs', { exact: true })).toBeVisible()
  const horizontalOverflow = await page.evaluate(() => (
    document.documentElement.scrollWidth - document.documentElement.clientWidth
  ))
  expect(horizontalOverflow).toBeLessThanOrEqual(1)
  await page.screenshot({ path: testInfo.outputPath('batch-request.png'), fullPage: true })

  await page.getByRole('button', { name: 'Open first completed image in Library' }).click()
  await expect(page.locator('main img')).toHaveAttribute('src', /batch-complete-5\.png/)
})

test('makes Preserve prompt revisions visible and comparable', async ({ page }, testInfo) => {
  const secondImage = {
    ...image,
    filename: 'e2e-preview-2.png',
    revisedPrompt: 'A precise studio photograph with warmer directional lighting',
  }
  const preserveItems = [
    runningJob.items[0],
    {
      ...runningJob.items[0],
      id: 'job_e2e_running_item_1',
      index: 1,
      image: secondImage,
    },
    ...runningJob.items.slice(2),
  ]
  const preserveJob = {
    ...runningJob,
    request: {
      ...runningJob.request,
      promptMode: 'preserve',
    },
    progress: {
      ...runningJob.progress,
      succeeded: 2,
      running: 2,
    },
    items: preserveItems,
    images: [image, secondImage],
  }
  await mockRuntime(page, { jobs: () => [preserveJob] })
  await page.goto('/')

  await page.getByText('A precise studio photograph with neutr...', { exact: true }).click()
  const revisionSummary = page.getByText('OpenAI revised 2/2', { exact: true })
  await expect(revisionSummary).toBeVisible()
  await revisionSummary.click()

  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await expect(dialog).toHaveAccessibleName('Prompt comparison · Image 1')
  await expect(dialog.getByText(runningPrompt, { exact: true })).toBeVisible()
  await expect(dialog.locator('section').nth(1).getByText(image.revisedPrompt, { exact: true }).first()).toBeVisible()
  await expect(dialog.getByText('1 of 2', { exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: 'Next revised prompt' }).click()
  await expect(dialog).toHaveAccessibleName('Prompt comparison · Image 2')
  await expect(dialog.locator('section').nth(1).getByText(secondImage.revisedPrompt, { exact: true })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('prompt-comparison.png'), fullPage: true })
})

test('announces a newly revised Preserve request only once', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-1280x720', 'One viewport covers live announcement timing')
  const preserveJob = {
    ...runningJob,
    request: {
      ...runningJob.request,
      promptMode: 'preserve',
    },
  }
  const pendingJob = {
    ...preserveJob,
    progress: {
      ...preserveJob.progress,
      succeeded: 0,
      running: 4,
    },
    items: preserveJob.items.map((item, index) => index === 0
      ? { ...item, status: 'running', image: null, completedAt: null }
      : item),
    images: [],
  }
  let jobs: Array<{ id: string } & Record<string, unknown>> = [pendingJob]
  await mockRuntime(page, { jobs: () => jobs })
  await page.goto('/')

  const announcement = page.getByText('OpenAI revised a Preserve prompt in Request #1', { exact: true })
  await expect(page.getByText('4 generating · 4 waiting', { exact: true })).toBeVisible()
  await expect(announcement).toHaveCount(0)
  jobs = [preserveJob]
  await expect(announcement).toBeVisible()
  await expect(page.getByText('Revised by OpenAI · 1', { exact: true })).toBeVisible()
  await expect(announcement).toBeHidden({ timeout: 6_000 })
})

test('offers Web Search only in Responses modes and queues the choice', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-1280x720', 'One viewport covers tool compatibility')
  let submitted: Record<string, unknown> | null = null
  await mockRuntime(page, { onGenerate: (body) => { submitted = body } })
  await page.goto('/')

  await page.getByRole('button', { name: /Parameters/ }).click()
  const webSearch = page.getByLabel('Web Search')
  await expect(webSearch).toBeEnabled()
  await webSearch.check()

  await page.getByRole('button', { name: 'Direct', exact: true }).click()
  await expect(webSearch).toBeDisabled()
  await expect(webSearch).not.toBeChecked()

  await page.getByRole('button', { name: 'Adaptive', exact: true }).click()
  await expect(webSearch).toBeEnabled()
  await expect(webSearch).toBeChecked()

  await page.reload()
  await page.getByRole('button', { name: /Parameters/ }).click()
  await expect(page.getByLabel('Web Search')).toBeChecked()
  await page.getByPlaceholder('Describe the image you want to generate...').fill('A current city skyline')
  await page.getByRole('button', { name: 'Generate', exact: true }).click()

  await expect.poll(() => submitted).not.toBeNull()
  expect(submitted).toMatchObject({
    promptMode: 'adaptive',
    useWebSearch: true,
  })
})

test('queues Adaptive generation without a separate enhancement request', async ({ page }, testInfo) => {
  let submitted: Record<string, unknown> | null = null
  await mockRuntime(page, { onGenerate: (body) => { submitted = body } })
  await page.goto('/')

  await page.getByRole('button', { name: /Parameters/ }).click()
  await page.getByRole('button', { name: 'Adaptive', exact: true }).click()
  await page.getByLabel('Orchestrator model').selectOption('gpt-5.6-sol')
  await page.getByText('Quality Guide', { exact: true }).click()
  const original = 'An editorial product photograph'
  await page.getByPlaceholder('Describe the image you want to generate...').fill(original)
  await page.getByRole('button', { name: 'Generate', exact: true }).click()

  await expect.poll(() => submitted).not.toBeNull()
  expect(submitted).toMatchObject({
    prompt: original,
    enhancedPrompt: null,
    approvedPrompt: original,
    promptMode: 'adaptive',
    orchestratorModel: 'gpt-5.6-sol',
    moderation: 'low',
    useQualityGuide: true,
    useWebSearch: false,
  })
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('adaptive-mode.png'), fullPage: true })
})

test('queues Direct with provider-controlled moderation and no orchestrator', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-1280x720', 'One viewport covers the Direct contract')
  let submitted: Record<string, unknown> | null = null
  await mockRuntime(page, { onGenerate: (body) => { submitted = body } })
  await page.goto('/')

  await page.getByRole('button', { name: /Parameters/ }).click()
  await page.getByRole('button', { name: 'Direct', exact: true }).click()
  await expect(page.getByLabel('Orchestrator model')).toBeDisabled()
  await expect(page.getByText('Provider controlled', { exact: true })).toBeVisible()
  await page.getByPlaceholder('Describe the image you want to generate...').fill('Direct image prompt')
  await page.getByRole('button', { name: 'Generate', exact: true }).click()

  await expect.poll(() => submitted).not.toBeNull()
  expect(submitted).toMatchObject({
    promptMode: 'direct',
    prompt: 'Direct image prompt',
    approvedPrompt: 'Direct image prompt',
    enhancedPrompt: null,
    moderation: 'provider_default',
    useWebSearch: false,
  })
})

test('updates the server-owned parallel image limit', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-1280x720', 'One viewport covers runtime settings')
  let updated: Record<string, unknown> | null = null
  await mockRuntime(page, { onSettings: (body) => { updated = body } })
  await page.goto('/')

  await page.getByRole('button', { name: /Parameters/ }).click()
  const input = page.getByLabel('Parallel images')
  await expect(input).toHaveValue('48')
  await input.fill('12')
  await input.blur()

  await expect.poll(() => updated).toEqual({ maxConcurrent: 12 })
  await expect(input).toHaveValue('12')
})

test('favorites images and restores saved prompt recipes', async ({ page }, testInfo) => {
  await mockRuntime(page, {
    jobs: () => [],
    history: [{ ...imageMetadata, workspaceId: null }],
  })
  await page.goto('/')

  const composer = page.getByPlaceholder('Describe the image you want to generate...')
  await composer.fill('Reusable exact prompt')
  await page.getByRole('button', { name: 'Save prompt and settings as recipe' }).click()
  const saveDialog = page.getByRole('dialog', { name: 'Save as recipe' })
  await saveDialog.getByLabel('Name').fill('Reusable studio setup')
  await saveDialog.getByRole('button', { name: 'Save recipe', exact: true }).click()
  await expect(page.getByText('Saved “Reusable studio setup” to Recipes')).toBeVisible()

  await page.getByRole('button', { name: 'Open Library' }).click()
  const library = page.getByRole('dialog', { name: 'Library' })
  await expect(library).toBeVisible()
  await library.getByRole('button', { name: 'Add to Favorites' }).click()
  await library.getByRole('tab', { name: /Favorites/ }).click()
  await expect(library.getByRole('button', { name: 'Remove from Favorites' })).toBeVisible()

  await library.getByRole('tab', { name: /All/ }).click()
  await page.screenshot({ path: testInfo.outputPath('library-images.png'), fullPage: true })
  await library.getByRole('button', { name: /View Original prompt from sidecar/ }).click()
  await page.getByRole('button', { name: 'Save as recipe', exact: true }).click()
  const imageRecipeDialog = page.getByRole('dialog', { name: 'Save as recipe' })
  await expect(imageRecipeDialog.getByRole('button', { name: 'Revised by OpenAI' })).toBeVisible()
  await imageRecipeDialog.getByRole('button', { name: 'Cancel' }).click()

  await composer.fill('Unsaved replacement draft')
  await page.getByRole('button', { name: 'Open Library' }).click()
  await page.getByRole('dialog', { name: 'Library' }).getByRole('tab', { name: /Recipes/ }).click()
  await page.getByRole('button', { name: 'Load setup' }).click()
  const replaceDialog = page.getByRole('alertdialog', { name: 'Replace current draft?' })
  await expect(replaceDialog).toBeVisible()
  await replaceDialog.getByRole('button', { name: 'Replace and load' }).click()
  await expect(composer).toHaveValue('Reusable exact prompt')

  await page.getByRole('button', { name: 'Open Library' }).click()
  await page.getByRole('dialog', { name: 'Library' }).getByRole('tab', { name: /Recipes/ }).click()
  await expect(page.getByText('Reusable studio setup', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('library-recipes.png'), fullPage: true })
})

test('organizes generated output and bulk assigns Library images', async ({ page }, testInfo) => {
  let submitted: Record<string, unknown> | null = null
  let generatedQueued = false
  await mockRuntime(page, {
    jobs: () => generatedQueued ? [{ ...runningJob, id: 'job_e2e_new' }] : [],
    history: [
      { ...imageMetadata, filename: 'organized-one.png', workspaceId: null, createdAt: 2 },
      { ...imageMetadata, filename: 'organized-two.png', workspaceId: null, createdAt: 1 },
    ],
    onGenerate: (body) => {
      submitted = body
      generatedQueued = true
    },
  })
  await page.goto('/')

  await page.getByRole('button', { name: 'Organize output' }).click()
  const generationDialog = page.getByRole('dialog', { name: 'Organize generated images' })
  const organizationSearch = generationDialog.getByRole('searchbox', {
    name: 'Find tags and collections',
  })
  await organizationSearch.fill('Campaign')
  await generationDialog.getByRole('button', { name: 'Create collection "Campaign"' }).click()
  await expect(generationDialog.getByRole('button', { name: 'Save', exact: true })).toBeEnabled()
  await organizationSearch.fill('Portrait')
  await generationDialog.getByRole('button', { name: 'Create tag "Portrait"' }).click()
  await expect(generationDialog.getByRole('button', { name: 'Save', exact: true })).toBeEnabled()
  await generationDialog.getByRole('button', { name: 'Save', exact: true }).click()

  await page.getByRole('button', { name: 'Open Library' }).click()
  const library = page.getByRole('dialog', { name: 'Library' })
  await library.getByRole('button', { name: 'Select', exact: true }).click()
  await library.getByRole('button', { name: 'Select loaded' }).click()
  await library.getByRole('button', { name: 'Organize', exact: true }).click()
  const bulkDialog = page.getByRole('dialog', { name: 'Organize 2 images' })
  await bulkDialog.getByRole('button', { name: /Campaign/ }).click()
  await bulkDialog.getByRole('button', { name: 'Add selected' }).click()
  await library.getByRole('button', { name: 'Campaign', exact: true }).click()
  await expect(library.getByRole('img')).toHaveCount(2)
  await page.screenshot({ path: testInfo.outputPath('library-organization.png'), fullPage: true })
  await library.getByRole('button', { name: 'Close' }).click()

  await page.getByPlaceholder('Describe the image you want to generate...').fill('A product portrait')
  await page.getByRole('button', { name: 'Generate', exact: true }).click()
  await expect.poll(() => submitted).toMatchObject({
    collectionIds: ['collection_e2e_1'],
    tagIds: ['tag_e2e_1'],
  })
})

test('pages and searches a large Library without loading every image', async ({ page }) => {
  const now = Date.now()
  const history = Array.from({ length: 250 }, (_, index) => {
    const prompt = `Library prompt ${index}`
    const filename = `library-${index}.webp`
    return {
      ...imageMetadata,
      filename,
      workspaceId: null,
      createdAt: now - index,
      userPrompt: prompt,
      prompt,
      promptProvenance: {
        ...imageMetadata.promptProvenance,
        original: prompt,
        approved: prompt,
        sent: prompt,
      },
      storedOutput: {
        ...imageMetadata.storedOutput,
        filename,
      },
    }
  })
  const libraryRequests: string[] = []
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/library/images') {
      libraryRequests.push(request.url())
    }
  })
  await mockRuntime(page, { jobs: () => [], history })
  await page.goto('/')

  await page.getByRole('button', { name: 'Open Library' }).click()
  const library = page.getByRole('dialog', { name: 'Library' })
  await expect(library.getByText(/250 images/)).toBeVisible()

  const region = library.getByRole('region', { name: 'Library images' })
  await region.evaluate((element) => {
    element.scrollTop = element.scrollHeight
    element.dispatchEvent(new Event('scroll'))
  })
  await expect.poll(() => libraryRequests.some((request) => (
    new URL(request).searchParams.has('cursor')
  ))).toBe(true)

  await library.getByRole('searchbox', { name: 'Search image prompts' }).fill('Library prompt 249')
  await expect(library.getByRole('button', { name: 'View Library prompt 249' })).toBeVisible()
})

test('continues sidebar Library navigation beyond its first page', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-1280x720', 'One viewport covers gallery pagination')
  const now = Date.now()
  const history = Array.from({ length: 230 }, (_, index) => {
    const prompt = `Sidebar image ${index}`
    const filename = `sidebar-${index}.webp`
    return {
      ...imageMetadata,
      filename,
      workspaceId: null,
      createdAt: now - index,
      userPrompt: prompt,
      prompt,
      promptProvenance: {
        ...imageMetadata.promptProvenance,
        original: prompt,
        approved: prompt,
        sent: prompt,
      },
      storedOutput: {
        ...imageMetadata.storedOutput,
        filename,
      },
    }
  })
  const libraryRequests: string[] = []
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/library/images') {
      libraryRequests.push(request.url())
    }
  })
  await mockRuntime(page, { jobs: () => [], history })
  await page.goto('/')

  await page.getByRole('button', { name: 'Sidebar image 0' }).click()
  const currentImage = page.getByRole('main').getByRole('img', { name: 'Sidebar image 0' })
  await expect(currentImage).toBeVisible()
  await currentImage.evaluate((element) => {
    for (let index = 0; index < 82; index += 1) {
      element.dispatchEvent(new WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        deltaY: 100,
      }))
    }
  })

  await expect.poll(() => libraryRequests.some((request) => (
    new URL(request).searchParams.has('cursor')
  ))).toBe(true)
  await expect(page.getByRole('button', { name: 'Sidebar image 100' })).toBeAttached()

  const prefetchedImage = page.getByRole('main').getByRole('img', { name: 'Sidebar image 82' })
  await expect(prefetchedImage).toBeVisible()
  await prefetchedImage.evaluate((element) => {
    for (let index = 0; index < 100; index += 1) {
      element.dispatchEvent(new WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        deltaY: 100,
      }))
    }
  })
  await expect.poll(() => libraryRequests.filter((request) => (
    new URL(request).searchParams.has('cursor')
  )).length).toBe(2)
  await expect(page.getByRole('button', { name: 'Sidebar image 200' })).toBeAttached()

  const secondPrefetchedImage = page.getByRole('main').getByRole('img', { name: 'Sidebar image 182' })
  await expect(secondPrefetchedImage).toBeVisible()
  await secondPrefetchedImage.evaluate((element) => {
    for (let index = 0; index < 24; index += 1) {
      element.dispatchEvent(new WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        deltaY: 100,
      }))
    }
  })
  await expect(page.getByRole('main').getByText('Sidebar image 206', { exact: true })).toBeVisible()
})

test('continues navigation within paginated Library search results', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-1280x720', 'One viewport covers search pagination')
  const now = Date.now()
  const history = Array.from({ length: 140 }, (_, index) => {
    const prompt = `Search sequence ${index}`
    const filename = `search-sequence-${index}.webp`
    return {
      ...imageMetadata,
      filename,
      workspaceId: null,
      createdAt: now - index,
      userPrompt: prompt,
      prompt,
      promptProvenance: {
        ...imageMetadata.promptProvenance,
        original: prompt,
        approved: prompt,
        sent: prompt,
      },
      storedOutput: {
        ...imageMetadata.storedOutput,
        filename,
      },
    }
  })
  await mockRuntime(page, { jobs: () => [], history })
  await page.goto('/')

  await page.getByRole('button', { name: 'Open Library' }).click()
  const library = page.getByRole('dialog', { name: 'Library' })
  const searchResponse = page.waitForResponse((response) => {
    const url = new URL(response.url())
    return url.pathname === '/api/library/images' &&
      url.searchParams.get('query') === 'Search sequence'
  })
  await library.getByRole('searchbox', { name: 'Search image prompts' }).fill('Search sequence')
  await searchResponse
  await library.getByRole('button', { name: 'View Search sequence 0' }).click()

  const currentImage = page.getByRole('main').getByRole('img', { name: 'Search sequence 0' })
  await expect(currentImage).toBeVisible()
  const continuationResponse = page.waitForResponse((response) => {
    const url = new URL(response.url())
    return url.pathname === '/api/library/images' &&
      url.searchParams.get('query') === 'Search sequence' &&
      url.searchParams.has('cursor')
  })
  await currentImage.evaluate((element) => {
    for (let index = 0; index < 102; index += 1) {
      element.dispatchEvent(new WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        deltaY: 100,
      }))
    }
  })
  await continuationResponse
  await page.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  }))

  const prefetchedImage = page.getByRole('main').getByRole('img', { name: 'Search sequence 102' })
  await expect(prefetchedImage).toBeVisible()
  await prefetchedImage.evaluate((element) => {
    for (let index = 0; index < 20; index += 1) {
      element.dispatchEvent(new WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        deltaY: 100,
      }))
    }
  })
  await expect(page.getByRole('main').getByText('Search sequence 122', { exact: true })).toBeVisible()
})
