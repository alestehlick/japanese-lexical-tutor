import type { SyncConflictRecord, SyncOutboxRecord, SyncStateRecord } from '../cloud/types'
import { openDatabase } from './db'
import { STORES } from './schema'

export interface StagedMediaAsset {
  id: string
  sha256: string
  byteSize: number
  mimeType: string
  blob: Blob
}

interface StoredStagedMediaAsset extends Omit<StagedMediaAsset, 'blob'> {
  blobBytes: ArrayBuffer
}

interface MediaStageBatch {
  id: string
  ownerId: string
  collectionId: string
  assets: StoredStagedMediaAsset[]
}

const OUTBOX_CACHE_KEY = '__durable_outbox__'
interface OutboxCacheRecord {
  mutationId: typeof OUTBOX_CACHE_KEY
  records: SyncOutboxRecord[]
}

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Sync database request failed.'))
  })
}

function complete(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onabort = () => reject(transaction.error ?? new Error('Sync database transaction was aborted.'))
    transaction.onerror = () => reject(transaction.error ?? new Error('Sync database transaction failed.'))
  })
}

export async function getSyncState(): Promise<SyncStateRecord | undefined> {
  const database = await openDatabase()
  return result(database.transaction(STORES.syncState, 'readonly').objectStore(STORES.syncState).get('cloud')) as Promise<SyncStateRecord | undefined>
}

export async function saveSyncState(state: SyncStateRecord): Promise<void> {
  const database = await openDatabase()
  const transaction = database.transaction(STORES.syncState, 'readwrite')
  transaction.objectStore(STORES.syncState).put(state)
  await complete(transaction)
}

export async function listOutbox(): Promise<SyncOutboxRecord[]> {
  const database = await openDatabase()
  const store = database.transaction(STORES.syncOutbox, 'readonly').objectStore(STORES.syncOutbox)
  const cached = await result(store.get(OUTBOX_CACHE_KEY)) as OutboxCacheRecord | undefined
  const values = cached?.records
    ?? (await result(store.getAll()) as Array<SyncOutboxRecord | OutboxCacheRecord>).filter((record): record is SyncOutboxRecord => record.mutationId !== OUTBOX_CACHE_KEY)
  return values.sort((left, right) => left.createdAt.localeCompare(right.createdAt))
}

export async function addOutbox(records: SyncOutboxRecord[]): Promise<void> {
  if (!records.length) return
  const database = await openDatabase()
  const transaction = database.transaction(STORES.syncOutbox, 'readwrite')
  const store = transaction.objectStore(STORES.syncOutbox)
  const cached = await result(store.get(OUTBOX_CACHE_KEY)) as OutboxCacheRecord | undefined
  const existing = cached?.records
    ?? (await result(store.getAll()) as Array<SyncOutboxRecord | OutboxCacheRecord>).filter((record): record is SyncOutboxRecord => record.mutationId !== OUTBOX_CACHE_KEY)
  const byId = new Map(existing.map((record) => [record.mutationId, record]))
  records.forEach((record) => byId.set(record.mutationId, record))
  if (!cached && existing.length) store.clear()
  store.put({ mutationId: OUTBOX_CACHE_KEY, records: [...byId.values()] } satisfies OutboxCacheRecord)
  await complete(transaction)
}

export async function removeOutbox(mutationIds: string[]): Promise<void> {
  if (!mutationIds.length) return
  const database = await openDatabase()
  const transaction = database.transaction(STORES.syncOutbox, 'readwrite')
  const store = transaction.objectStore(STORES.syncOutbox)
  const cached = await result(store.get(OUTBOX_CACHE_KEY)) as OutboxCacheRecord | undefined
  if (cached) {
    const removed = new Set(mutationIds)
    store.put({ ...cached, records: cached.records.filter((record) => !removed.has(record.mutationId)) })
  } else {
    mutationIds.forEach((id) => store.delete(id))
  }
  await complete(transaction)
}

export async function listSyncConflicts(): Promise<SyncConflictRecord[]> {
  const database = await openDatabase()
  const values = await result(database.transaction(STORES.syncConflicts, 'readonly').objectStore(STORES.syncConflicts).getAll()) as SyncConflictRecord[]
  return values.sort((left, right) => left.createdAt.localeCompare(right.createdAt))
}

export async function saveSyncConflicts(conflicts: SyncConflictRecord[]): Promise<void> {
  if (!conflicts.length) return
  const database = await openDatabase()
  const transaction = database.transaction(STORES.syncConflicts, 'readwrite')
  conflicts.forEach((conflict) => transaction.objectStore(STORES.syncConflicts).put(conflict))
  await complete(transaction)
}

export async function removeSyncConflicts(ids: string[]): Promise<void> {
  if (!ids.length) return
  const database = await openDatabase()
  const transaction = database.transaction(STORES.syncConflicts, 'readwrite')
  ids.forEach((id) => transaction.objectStore(STORES.syncConflicts).delete(id))
  await complete(transaction)
}

export async function clearCloudSyncState(): Promise<void> {
  const database = await openDatabase()
  const transaction = database.transaction([STORES.syncState, STORES.syncOutbox, STORES.syncConflicts, STORES.syncMediaStage], 'readwrite')
  transaction.objectStore(STORES.syncState).clear()
  transaction.objectStore(STORES.syncOutbox).clear()
  transaction.objectStore(STORES.syncConflicts).clear()
  transaction.objectStore(STORES.syncMediaStage).clear()
  await complete(transaction)
}

export async function saveStagedMediaBatch(userId: string, collectionId: string, assets: StagedMediaAsset[]): Promise<void> {
  if (!assets.length) return
  const stored = await Promise.all(assets.map(async ({ blob, ...asset }) => ({ ...asset, blobBytes: await blob.arrayBuffer() })))
  const database = await openDatabase()
  const transaction = database.transaction(STORES.syncMediaStage, 'readwrite')
  transaction.objectStore(STORES.syncMediaStage).put({
    id: `${userId}:${collectionId}:${assets[0]!.id}`,
    ownerId: userId,
    collectionId,
    assets: stored,
  } satisfies MediaStageBatch)
  await complete(transaction)
}

export async function listStagedMedia(userId: string, collectionId: string): Promise<StagedMediaAsset[]> {
  const database = await openDatabase()
  const batches = await result(
    database.transaction(STORES.syncMediaStage, 'readonly').objectStore(STORES.syncMediaStage).index('collectionId').getAll(collectionId),
  ) as MediaStageBatch[]
  return batches.filter((batch) => batch.ownerId === userId).flatMap((batch) => batch.assets.map(({ blobBytes, ...asset }) => ({
    ...asset,
    blob: new Blob([blobBytes], { type: asset.mimeType }),
  })))
}

export async function clearStagedMedia(userId: string, collectionId: string): Promise<void> {
  const database = await openDatabase()
  const transaction = database.transaction(STORES.syncMediaStage, 'readwrite')
  const store = transaction.objectStore(STORES.syncMediaStage)
  const batches = await result(store.index('collectionId').getAll(collectionId)) as MediaStageBatch[]
  batches.filter((batch) => batch.ownerId === userId).forEach((batch) => store.delete(batch.id))
  await complete(transaction)
}

export async function hasStagedMediaForAnotherAccount(userId: string): Promise<boolean> {
  const database = await openDatabase()
  const batches = await result(
    database.transaction(STORES.syncMediaStage, 'readonly').objectStore(STORES.syncMediaStage).getAll(),
  ) as MediaStageBatch[]
  return batches.some((batch) => batch.ownerId !== userId)
}
