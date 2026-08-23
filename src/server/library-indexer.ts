import { listStoredImageMetadataKeys, loadImageMetadata } from './file-storage.ts'
import { imageMetaToLibrarySummary } from './library-index.ts'
import type { JobRepository } from './job-repository.ts'
import type { LibraryIndexState } from '../shared/contracts.ts'

const INDEX_BATCH_SIZE = 64

function yieldToServer(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

/** Incrementally backfills the rebuildable SQLite Library index from sidecars. */
export class LibraryIndexer {
  private readonly repository: JobRepository
  private state: LibraryIndexState = { status: 'indexing', indexed: 0, total: 0 }
  private running: Promise<void> | null = null
  private stopping = false

  constructor(repository: JobRepository) {
    this.repository = repository
  }

  getState(): LibraryIndexState {
    return { ...this.state }
  }

  start(): Promise<void> {
    this.stopping = false
    this.running ??= this.run().finally(() => {
      this.running = null
    })
    return this.running
  }

  async stop(): Promise<void> {
    this.stopping = true
    await this.running
  }

  private async run(): Promise<void> {
    const keys = await listStoredImageMetadataKeys()
    const indexedKeys = this.repository.listLibraryImageKeys()
    const missing = keys.filter(({ workspaceId, filename }) => (
      !indexedKeys.has(`${workspaceId ?? ''}\u0000${filename}`)
    ))
    this.state = {
      status: missing.length > 0 ? 'indexing' : 'ready',
      indexed: keys.length - missing.length,
      total: keys.length,
    }

    for (let offset = 0; offset < missing.length; offset += INDEX_BATCH_SIZE) {
      if (this.stopping) return
      const batch = missing.slice(offset, offset + INDEX_BATCH_SIZE)
      const metadata = await Promise.all(batch.map(({ workspaceId, filename }) => (
        loadImageMetadata(workspaceId, filename)
      )))
      this.repository.upsertLibraryImages(metadata.flatMap((meta) => (
        meta ? [imageMetaToLibrarySummary(meta)] : []
      )))
      this.state = {
        ...this.state,
        indexed: Math.min(this.state.total, offset + batch.length + keys.length - missing.length),
      }
      await yieldToServer()
    }

    if (this.stopping) return
    this.state = { ...this.state, status: 'ready' }
    if (missing.length > 0) {
      console.log(`[library] Indexed ${missing.length} stored image(s)`)
    }
  }
}
