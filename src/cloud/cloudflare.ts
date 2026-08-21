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
// Five worst-case entity transactions stay below D1's 50-query free-plan
// invocation limit while keeping first-device uploads reasonably fast.
const MUTATIONS_PER_REQUEST = 5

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
    for (let index = 0; index < mutations.length; index += MUTATIONS_PER_REQUEST) {
      results.push(...await api<CloudMutationResult[]>('/api/sync/mutations', {
        method: 'POST',
        body: JSON.stringify({ collectionId, deviceId, mutations: mutations.slice(index, index + MUTATIONS_PER_REQUEST) }),
      }))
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
