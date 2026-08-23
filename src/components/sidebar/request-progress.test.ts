import { describe, expect, it } from 'vitest'
import type { JobProgress } from '../../shared/contracts.ts'
import { formatActiveProgress, formatSuccessRate } from './request-progress.ts'

function progress(overrides: Partial<JobProgress> = {}): JobProgress {
  return {
    total: 8,
    succeeded: 0,
    failed: 0,
    running: 0,
    queued: 0,
    retryWaiting: 0,
    cancelled: 0,
    interrupted: 0,
    ...overrides,
  }
}

describe('formatActiveProgress', () => {
  it('shows running and waiting work before any image finishes', () => {
    expect(formatActiveProgress(progress({ running: 3, queued: 5 })))
      .toBe('3 generating · 5 waiting')
  })

  it('keeps successful and failed outcomes visible while work continues', () => {
    expect(formatActiveProgress(progress({ running: 3, succeeded: 1, failed: 1, queued: 3 })))
      .toBe('3 generating · 1 done · 1 failed · 3 waiting')
  })

  it('distinguishes retrying and stopped items', () => {
    expect(formatActiveProgress(progress({ retryWaiting: 2, cancelled: 1, interrupted: 1, queued: 4 })))
      .toBe('2 retrying · 2 stopped · 4 waiting')
  })

  it('uses a stable label before item state is available', () => {
    expect(formatActiveProgress(progress())).toBe('Starting')
  })
})

describe('formatSuccessRate', () => {
  it('omits a redundant decimal for exact percentages', () => {
    expect(formatSuccessRate(progress({ total: 20, succeeded: 14 }))).toBe('70%')
  })

  it('keeps one decimal when it adds useful precision', () => {
    expect(formatSuccessRate(progress({ total: 400, succeeded: 281 }))).toBe('70.3%')
  })

  it('handles an empty total without producing NaN', () => {
    expect(formatSuccessRate(progress({ total: 0, succeeded: 0 }))).toBe('0%')
  })
})
