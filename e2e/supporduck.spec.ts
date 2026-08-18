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
  schemaVersion: 3,
  filename: image.filename,
  userPrompt: 'Original prompt from sidecar',
  prompt: 'Approved prompt sent verbatim',
  revisedPrompt: image.revisedPrompt,
  mode: 'assisted',
  quality: 'high',
  size: '1024x1232',
  format: 'webp',
  background: 'auto',
  outputCompression: 82,
  moderation: 'provider_default',
  model: 'gpt-5.6-terra',
  imageModel: null,
  createdAt: Date.now(),
  warningCodes: ['OUTPUT_SIZE_MISMATCH'],
  promptProvenance: {
    original: 'Original prompt from sidecar',
    enhanced: 'Enhanced prompt preview',
    approved: 'Approved prompt sent verbatim',
    sent: 'Approved prompt sent verbatim',
    revised: image.revisedPrompt,
    mode: 'assisted',
  },
  developerInstruction: {
    text: 'Enhance the prompt for image generation.',
    version: 'prompt-enhancer-v1',
    stage: 'enhancement',
  },
  request: {
    orchestratorModel: 'gpt-5.6-terra',
    imageModel: 'gpt-image-2',
    quality: 'high',
    size: '1024x1232',
    format: 'webp',
    encodingQuality: 82,
    background: 'auto',
    moderation: 'provider_default',
    referenceCount: 0,
  },
  providerOutput: {
    transport: 'oauth_images_generation',
    responseId: 'resp_e2e_provenance',
    imageModel: null,
    width: 1024,
    height: 1536,
    format: 'png',
    usage: { input_tokens: 10, output_tokens: 20, total_tokens: 30 },
    moderationDetails: { filtered: false },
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
    enhancedPrompt: 'A precise studio photograph',
    promptMode: 'assisted',
    quality: 'high',
    size: '1024x1232',
    format: 'png',
    moderation: 'provider_default',
    orchestratorModel: 'gpt-5.6-terra',
    background: 'auto',
    n: 3,
    workspaceId: null,
    useQualityGuide: false,
    useStyleGuide: false,
    referenceCount: 0,
    pipelineVersion: 'oauth-images-v2',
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
  enhance?: { status: number; body: Record<string, unknown> }
  onGenerate?: (body: Record<string, unknown>) => void
}

async function mockRuntime(page: Page, options: MockRuntimeOptions = {}): Promise<void> {
  await page.route('**/api/health', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({
      ok: true,
      server: 'ready',
      database: 'ready',
      queue: { active: 1, maxConcurrent: 3 },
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
        label: 'gpt-image-2',
        model: 'gpt-image-2',
        transport: 'oauth_images',
      },
      image: {
        formats: ['png', 'jpeg', 'webp'],
        qualities: ['auto', 'low', 'medium', 'high'],
        backgrounds: ['auto', 'opaque'],
        moderation: { configurable: false, control: 'provider' },
        maxImages: 8,
        size: { maxEdge: 3840, minPixels: 655360, maxPixels: 8294400, maxAspectRatio: 3, multiple: 16 },
      },
    }),
  }))
  await page.route('**/api/jobs*', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ jobs: [runningJob], byId: { [runningJob.id]: runningJob } }),
  }))
  await page.route('**/api/prompts/enhance', (route) => route.fulfill({
    status: options.enhance?.status ?? 200,
    contentType: 'application/json',
    body: JSON.stringify(options.enhance?.body ?? {
      enhancedPrompt: 'Enhanced studio prompt',
      orchestratorModel: 'gpt-5.6-terra',
    }),
  }))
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
  await expect(page.getByText('Enhanced', { exact: true })).toBeVisible()
  await expect(page.getByText('Approved', { exact: true })).toBeVisible()
  await expect(page.getByText('Sent to OpenAI', { exact: true })).toBeVisible()
  await expect(page.getByText('Revised by OpenAI', { exact: true })).toBeVisible()
  await expect(page.getByText('Provider Image Model').locator('..')).toContainText('Not reported')
  await expect(page.getByText('Provider Actual Size').locator('..')).toContainText('1024×1536')
  await expect(page.getByText('Requested Size').locator('..')).toContainText('1024×1232')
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

test('queues an exact Faithful prompt', async ({ page }, testInfo) => {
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
    promptMode: 'faithful',
    moderation: 'provider_default',
  })
})

test('reviews, edits, and approves an Assisted prompt', async ({ page }, testInfo) => {
  let submitted: Record<string, unknown> | null = null
  await mockRuntime(page, { onGenerate: (body) => { submitted = body } })
  await page.goto('/')

  await page.getByRole('button', { name: /Parameters/ }).click()
  await page.getByRole('button', { name: 'Assisted', exact: true }).click()
  await page.getByLabel('Enhancer model').selectOption('gpt-5.6-sol')
  const original = 'An editorial product photograph'
  await page.getByPlaceholder('Describe the image you want to generate...').fill(original)
  await page.getByRole('button', { name: 'Review & Generate' }).click()

  await expect(page.getByRole('dialog', { name: 'Review enhanced prompt' })).toBeVisible()
  await expect(page.getByLabel('Original')).toHaveValue(original)
  await expect(page.getByRole('textbox', { name: 'Enhanced', exact: true })).toHaveValue('Enhanced studio prompt')
  await page.screenshot({ path: testInfo.outputPath('assisted-review.png'), fullPage: true })
  await page.getByRole('textbox', { name: 'Enhanced', exact: true }).fill('User-approved studio prompt')
  await page.getByRole('button', { name: 'Approve & Generate' }).click()

  await expect.poll(() => submitted).not.toBeNull()
  expect(submitted).toMatchObject({
    prompt: original,
    enhancedPrompt: 'Enhanced studio prompt',
    approvedPrompt: 'User-approved studio prompt',
    promptMode: 'assisted',
    orchestratorModel: 'gpt-5.6-sol',
  })
  await expect(page.getByRole('dialog', { name: 'Review enhanced prompt' })).toHaveCount(0)
})

test('requires an explicit Faithful fallback after enhancement failure', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-1280x720', 'One viewport covers fallback behavior')
  let submitted: Record<string, unknown> | null = null
  await mockRuntime(page, {
    enhance: {
      status: 422,
      body: { error: 'Image generation blocked by safety controls.', code: 'SAFETY_REFUSAL' },
    },
    onGenerate: (body) => { submitted = body },
  })
  await page.goto('/')

  await page.getByRole('button', { name: /Parameters/ }).click()
  await page.getByRole('button', { name: 'Assisted', exact: true }).click()
  await page.getByPlaceholder('Describe the image you want to generate...').fill('Original fallback prompt')
  await page.getByRole('button', { name: 'Review & Generate' }).click()

  await expect(page.getByText('Enhancement stopped')).toBeVisible()
  expect(submitted).toBeNull()
  await page.getByRole('button', { name: 'Generate faithfully' }).click()
  await expect.poll(() => submitted).not.toBeNull()
  expect(submitted).toMatchObject({
    promptMode: 'faithful',
    prompt: 'Original fallback prompt',
    approvedPrompt: 'Original fallback prompt',
    enhancedPrompt: null,
  })
})

test('cancels Assisted review without creating a job', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-1280x720', 'One viewport covers cancellation')
  let generateCalls = 0
  await mockRuntime(page, { onGenerate: () => { generateCalls++ } })
  await page.goto('/')

  await page.getByRole('button', { name: /Parameters/ }).click()
  await page.getByRole('button', { name: 'Assisted', exact: true }).click()
  await page.getByPlaceholder('Describe the image you want to generate...').fill('Cancelled prompt')
  await page.getByRole('button', { name: 'Review & Generate' }).click()
  await expect(page.getByRole('textbox', { name: 'Enhanced', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()

  await expect(page.getByRole('dialog', { name: 'Review enhanced prompt' })).toHaveCount(0)
  expect(generateCalls).toBe(0)
})
