import type { MediaAssetRecord } from '../collection/types'
import { mediaStoragePath } from './codec'
import type {
  CloudBootstrap,
  CloudChange,
  CloudCollectionInfo,
  CloudMutation,
  CloudMutationResult,
  CloudSyncTransport,
} from './types'

const SHARED_COLLECTION_OWNER = 'shared-cloudflare'
// The Worker combines ten entity mutations into one guarded transaction that
// stays below D1's 50-query free-plan invocation limit.
const MUTATIONS_PER_REQUEST = 10
const PARALLEL_MUTATION_REQUESTS = 6

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: {
      ...(init?.body && !(init.body instanceof Blob) ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  })
  if (!response.ok) {
    const payload = await response.json().catch(() => null) as { error?: unknown } | null
    throw new Error(typeof payload?.error === 'string' ? payload.error : `Cloudflare request failed (${response.status}).`)
  }
  return response.json() as Promise<T>
}

export class CloudflareSyncTransport implements CloudSyncTransport {
  readonly userId = SHARED_COLLECTION_OWNER

  getCollectionInfo(): Promise<CloudCollectionInfo | null> {
    return api('/api/sync/collection')
  }

  getBootstrap(): Promise<CloudBootstrap> {
    return api('/api/sync/bootstrap')
  }

  ensureCollection(collectionId: string): Promise<CloudCollectionInfo> {
    return api('/api/sync/collection', { method: 'POST', body: JSON.stringify({ collectionId }) })
  }

  async applyMutations(collectionId: string, deviceId: string, mutations: CloudMutation[]): Promise<CloudMutationResult[]> {
    const results: CloudMutationResult[] = []
    const requests: CloudMutation[][] = []
    let entityBatch: CloudMutation[] = []
    const flushEntities = () => {
      if (entityBatch.length) requests.push(entityBatch)
      entityBatch = []
    }
    for (const mutation of mutations) {
      if (mutation.kind !== 'entity') {
        flushEntities()
        requests.push([mutation])
        continue
      }
      entityBatch.push(mutation)
      if (entityBatch.length === MUTATIONS_PER_REQUEST) flushEntities()
    }
    flushEntities()
    let index = 0
    while (index < requests.length) {
      const waveRequests: CloudMutation[][] = []
      const entityKeys = new Set<string>()
      while (index < requests.length && waveRequests.length < PARALLEL_MUTATION_REQUESTS) {
        const batch = requests[index]!
        const batchKeys = batch.flatMap((mutation) => mutation.kind === 'entity'
          ? [`${mutation.entityType}:${mutation.entityId}`]
          : mutation.kind === 'review_batch' ? [`card:${mutation.cardId}`] : [])
        if (waveRequests.length && batchKeys.some((key) => entityKeys.has(key))) break
        batchKeys.forEach((key) => entityKeys.add(key))
        waveRequests.push(batch)
        index += 1
      }
      const wave = await Promise.all(waveRequests.map((batch) =>
        api<CloudMutationResult[]>('/api/sync/mutations', {
          method: 'POST',
          body: JSON.stringify({ collectionId, deviceId, mutations: batch }),
        })))
      results.push(...wave.flat())
    }
    return results
  }

  async pullChanges(collectionId: string, afterSequence: number): Promise<CloudChange[]> {
    const changes: CloudChange[] = []
    let cursor = afterSequence
    for (;;) {
      const page = await api<CloudChange[]>(`/api/sync/changes?collectionId=${encodeURIComponent(collectionId)}&after=${cursor}`)
      changes.push(...page)
      if (page.length < 1_000) return changes
      cursor = page.at(-1)!.sequence
    }
  }

  async finalizeBootstrap(collectionId: string): Promise<void> {
    await api('/api/sync/finalize', { method: 'POST', body: JSON.stringify({ collectionId }) })
  }

  async uploadMedia(collectionId: string, asset: MediaAssetRecord): Promise<string> {
    const storagePath = mediaStoragePath(this.userId, collectionId, asset)
    await api<{ storagePath: string }>(`/api/media/${storagePath.split('/').map(encodeURIComponent).join('/')}`, {
      method: 'PUT',
      body: asset.blob,
      headers: {
        'Content-Type': asset.mimeType,
        'X-Content-SHA256': asset.sha256,
      },
    })
    return storagePath
  }

  async downloadMedia(storagePath: string): Promise<Blob> {
    const response = await fetch(`/api/media/${storagePath.split('/').map(encodeURIComponent).join('/')}`)
    if (!response.ok) throw new Error(response.status === 404 ? 'Cloud media is missing.' : `Cloud media download failed (${response.status}).`)
    return response.blob()
  }
}
