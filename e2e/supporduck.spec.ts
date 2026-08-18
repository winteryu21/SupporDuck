import { expect, test, type Page } from '@playwright/test'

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

const runningJob = {
  id: 'job_e2e_running',
  seq: 1,
  workspaceId: null,
  prompt: 'A precise studio photograph',
  request: {
    prompt: 'A precise studio photograph',
    approvedPrompt: 'A precise studio photograph',
    enhancedPrompt: null,
    promptMode: 'adaptive',
    quality: 'high',
    size: '1024x1232',
    format: 'png',
    moderation: 'low',
    orchestratorModel: 'gpt-5.6-terra',
    background: 'auto',
    n: 3,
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
    total: 3,
    succeeded: 1,
    failed: 0,
    running: 1,
    queued: 1,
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
      startedAt: Date.now() - 5_000,
      completedAt: Date.now() - 1_000,
    },
    {
      id: 'job_e2e_running_item_1',
      index: 1,
      status: 'running',
      attempt: 1,
      maxRetries: 4,
      nextRetryAt: null,
      error: null,
      errorCode: null,
      retryable: false,
      image: null,
      startedAt: Date.now() - 2_000,
      completedAt: null,
    },
    {
      id: 'job_e2e_running_item_2',
      index: 2,
      status: 'queued',
      attempt: 0,
      maxRetries: 4,
      nextRetryAt: null,
      error: null,
      errorCode: null,
      retryable: false,
      image: null,
      startedAt: null,
      completedAt: null,
    },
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

type MockRuntimeOptions = {
  onGenerate?: (body: Record<string, unknown>) => void
  onSettings?: (body: Record<string, unknown>) => void
}

async function mockRuntime(page: Page, options: MockRuntimeOptions = {}): Promise<void> {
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
  await page.route('**/api/jobs*', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ jobs: [runningJob], byId: { [runningJob.id]: runningJob } }),
  }))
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
  await page.route('**/api/history*', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ entries: [] }),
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

  await expect(page.getByText('Generating 1/3', { exact: true })).toBeVisible()
  await page.getByText('A precise studio photograph', { exact: true }).click()
  await expect(page.getByText('Request #1', { exact: true })).toBeVisible()
  await expect(page.getByText('Size mismatch', { exact: true })).toBeVisible()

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

  await page.getByRole('button', { name: 'Image 1, completed' }).click()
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
