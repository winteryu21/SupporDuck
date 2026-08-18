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

const runningJob = {
  id: 'job_e2e_running',
  seq: 1,
  workspaceId: null,
  prompt: 'A precise studio photograph',
  request: {
    prompt: 'A precise studio photograph',
    quality: 'high',
    size: '1024x1232',
    format: 'png',
    moderation: 'auto',
    model: 'gpt-5.6-terra',
    imageModel: 'gpt-image-2',
    mode: 'auto',
    background: 'auto',
    n: 3,
    workspaceId: null,
    useQualityGuide: false,
    useStyleGuide: false,
    referenceCount: 0,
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

async function mockRuntime(page: Page): Promise<void> {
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
      textModels: ['gpt-5.6-terra', 'gpt-5.6-sol', 'gpt-5.6-luna'],
      imageModels: ['gpt-image-2'],
      defaults: { textModel: 'gpt-5.6-terra', imageModel: 'gpt-image-2' },
      image: {
        formats: ['png', 'jpeg', 'webp'],
        qualities: ['auto', 'low', 'medium', 'high'],
        backgrounds: ['auto', 'opaque'],
        maxImages: 8,
        size: { maxEdge: 3840, minPixels: 655360, maxPixels: 8294400, maxAspectRatio: 3, multiple: 16 },
      },
    }),
  }))
  await page.route('**/api/jobs*', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ jobs: [runningJob], byId: { [runningJob.id]: runningJob } }),
  }))
  await page.route('**/api/history*', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ entries: [] }),
  }))
  await page.route('**/images/**', (route) => route.fulfill({
    contentType: 'image/png',
    body: transparentPng,
  }))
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
