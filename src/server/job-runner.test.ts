import { describe, expect, it } from 'vitest'
import { generateRequestSchema, type GeneratedImage } from '../shared/contracts.ts'
import { JobRepository } from './job-repository.ts'
import { JobRunner } from './job-runner.ts'

function request(n: number) {
  return generateRequestSchema.parse({
    prompt: 'Runner test',
    approvedPrompt: 'Runner test',
    promptMode: 'preserve',
    moderation: 'low',
    n,
    background: 'opaque',
  })
}

function image(index: number): GeneratedImage {
  return {
    image: '',
    filename: `${index}.png`,
    revisedPrompt: null,
    usage: null,
    width: 1024,
    height: 1024,
    format: 'png',
    requestedSize: '1024x1024',
    warningCodes: [],
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for condition')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

describe('JobRunner', () => {
  it('never exceeds global image concurrency', async () => {
    const repository = new JobRepository(':memory:')
    const first = repository.createJob(request(4), { id: 'job_concurrency_a' })
    const second = repository.createJob(request(4), { id: 'job_concurrency_b' })
    let active = 0
    let maxActive = 0

    const runner = new JobRunner(repository, async (item) => {
      active++
      maxActive = Math.max(maxActive, active)
      await new Promise((resolve) => setTimeout(resolve, 15))
      active--
      return image(item.index)
    }, { maxConcurrent: 3 })
    runner.start()

    await waitFor(() => {
      const a = repository.getJob(first.id)
      const b = repository.getJob(second.id)
      return a?.status === 'completed' && b?.status === 'completed'
    })
    expect(maxActive).toBe(3)

    await runner.stop()
    repository.close()
  })

  it('does not retry safety refusals', async () => {
    const repository = new JobRepository(':memory:')
    const job = repository.createJob(request(1), { id: 'job_safety' })
    const runner = new JobRunner(repository, async () => {
      throw new Error('Blocked by safety filter')
    }, { retryBaseMs: 5, random: () => 0 })
    runner.start()

    await waitFor(() => repository.getJob(job.id)?.status === 'failed')
    expect(repository.getJob(job.id)?.items[0]).toMatchObject({ attempt: 1, retryable: false })

    await runner.stop()
    repository.close()
  })

  it('retries transient failures and preserves the attempt count', async () => {
    const repository = new JobRepository(':memory:')
    const job = repository.createJob(request(1), { id: 'job_retry' })
    let calls = 0
    const runner = new JobRunner(repository, async () => {
      calls++
      if (calls === 1) throw Object.assign(new Error('server error'), { status: 503 })
      return image(0)
    }, { retryBaseMs: 5, random: () => 0 })
    runner.start()

    await waitFor(() => repository.getJob(job.id)?.status === 'completed')
    expect(repository.getJob(job.id)?.items[0].attempt).toBe(2)

    await runner.stop()
    repository.close()
  })

  it('stops after four automatic retries', async () => {
    const repository = new JobRepository(':memory:')
    const job = repository.createJob(request(1), { id: 'job_retry_limit' })
    let calls = 0
    const runner = new JobRunner(repository, async () => {
      calls++
      throw Object.assign(new Error('server error'), { status: 503 })
    }, { retryBaseMs: 1, random: () => 0 })
    runner.start()

    await waitFor(() => repository.getJob(job.id)?.status === 'failed')
    expect(calls).toBe(5)
    expect(repository.getJob(job.id)?.items[0].attempt).toBe(5)

    await runner.stop()
    repository.close()
  })

  it('applies a new concurrency limit without aborting active items', async () => {
    const repository = new JobRepository(':memory:')
    const job = repository.createJob(request(8), { id: 'job_dynamic_concurrency' })
    let active = 0
    let maxAfterIncrease = 0
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const runner = new JobRunner(repository, async (item) => {
      active++
      maxAfterIncrease = Math.max(maxAfterIncrease, active)
      await gate
      active--
      return image(item.index)
    }, { maxConcurrent: 2 })
    runner.start()

    await waitFor(() => active === 2)
    runner.setMaxConcurrent(5)
    await waitFor(() => active === 5)
    expect(runner.getMaxConcurrent()).toBe(5)
    release()
    await waitFor(() => repository.getJob(job.id)?.status === 'completed')
    expect(maxAfterIncrease).toBe(5)

    await runner.stop()
    repository.close()
  })
})
