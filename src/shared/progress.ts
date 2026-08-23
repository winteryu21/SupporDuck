import type { JobProgress } from './contracts.ts'

/** Format successful images as a compact percentage without false trailing precision. */
export function formatSuccessRate(progress: JobProgress): string {
  if (progress.total <= 0) return '0%'
  const rounded = Math.round((progress.succeeded / progress.total) * 1_000) / 10
  return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)}%`
}
