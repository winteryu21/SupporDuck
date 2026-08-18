import type { RequestItem } from '../../stores/useRequestStore.ts'

export type RequestFilter = 'active' | 'completed' | 'failed'

export function matchesRequestFilter(item: RequestItem, filter: RequestFilter): boolean {
  if (filter === 'active') {
    return item.status === 'queued' || item.status === 'running' || item.status === 'retry_wait'
  }
  if (filter === 'completed') return item.status === 'completed'
  return item.status === 'failed' || item.status === 'cancelled' || item.status === 'interrupted'
}
