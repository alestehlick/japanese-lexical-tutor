import type { CollectionReviewRecord, CollectionSnapshot, MediaAssetRecord } from '../collection/types'
import { getCollectionSnapshot, replaceCanonicalCollectionSnapshot, saveCard } from '../persistence/collectionDb'
import {
  addOutbox,
  getSyncState,
  listOutbox,
  listSyncConflicts,
  removeOutbox,
  removeSyncConflicts,
  clearStagedMedia,
  listStagedMedia,
  saveStagedMediaBatch,
  saveSyncConflicts,
  saveSyncState,
} from '../persistence/syncDb'
import {
  cloudEntitiesToSnapshot,
  cloudEntityMap,
  cloudReviews,
  entityHash,
  entityKey,
  snapshotToCloudEntities,
  verifiedMediaBlob,
} from './codec'
import type {
  CloudBootstrap,
  CloudChange,
  CloudEntity,
  CloudEntityType,
  CloudMutation,
  CloudMutationResult,
  CloudSyncTransport,
  EntityMutation,
  HistoryMutation,
  JsonObject,
  ReviewBatchMutation,
  SyncConflictRecord,
  SyncOutboxRecord,
  SyncProgress,
  SyncStateRecord,
} from './types'
import { applyCardReview } from '../fsrs/cardScheduler'

const MUTATION_BATCH_SIZE = 100
const HISTORY_BATCH_SIZE = 200

export interface SyncSummary {
  state: SyncStateRecord
  uploaded: number
  downloaded: number
  conflicts: number
}

export type SyncProgressListener = (progress: SyncProgress) => void

export class CloudBootstrapDeferredError extends Error {
  constructor() {
    super('Import an exactly validated Anki package before creating the shared Cloudflare collection.')
    this.name = 'CloudBootstrapDeferredError'
  }
}

function progress(listener: SyncProgressListener | undefined, value: SyncProgress): void {
  listener?.(value)
}

function eventId(event: CollectionReviewRecord): string {
  return event.eventId
}

function chunks<T>(values: T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(values.length / size) }, (_, index) => values.slice(index * size, (index + 1) * size))
}

function mutationEntityKey(mutation: CloudMutation): string | undefined {
  if (mutation.kind === 'entity') return entityKey(mutation.entityType, mutation.entityId)
  if (mutation.kind === 'review_batch') return entityKey('card', mutation.cardId)
  return undefined
}

function mutationPayloadHash(mutation: EntityMutation | ReviewBatchMutation): Promise<string> {
  return entityHash(mutation.kind === 'entity' ? mutation.payload : mutation.finalCard, mutation.kind === 'entity' && mutation.deleted)
}

async function stateFromBootstrap(
  userId: string,
  collectionId: string,
  bootstrap: CloudBootstrap,
  deviceId: string = crypto.randomUUID(),
): Promise<SyncStateRecord> {
  const entityRevisions: Record<string, number> = {}
  const entityHashes: Record<string, string> = {}
  for (const entity of bootstrap.entities) {
    const key = entityKey(entity.entityType, entity.entityId)
    entityRevisions[key] = entity.revision
    entityHashes[key] = await entityHash(entity.payload, entity.deleted)
  }
  return {
    id: 'cloud',
    userId,
    collectionId,
    deviceId,
    cursor: bootstrap.cursor,
    entityRevisions,
    entityHashes,
    syncedReviewEventIds: bootstrap.reviews.map(eventId),
    bootstrapComplete: bootstrap.collection?.bootstrapComplete ?? false,
  }
}

async function mediaForEntities(
  transport: CloudSyncTransport,
  collectionId: string,
  entities: CloudEntity[],
  localMedia: MediaAssetRecord[],
  listener?: SyncProgressListener,
): Promise<Map<string, Blob>> {
  const staged = await listStagedMedia(transport.userId, collectionId)
  const local = new Map([...localMedia, ...staged].map((asset) => [asset.id, asset]))
  const mediaEntities = entities.filter((entity) => entity.entityType === 'media' && !entity.deleted)
  const blobs = new Map<string, Blob>()
  let completed = 0
  for (const batch of chunks(mediaEntities, 6)) {
    const downloaded = (await Promise.all(batch.map(async (entity) => {
      const payload = entity.payload
      const id = String(payload.id ?? '')
      const sha256 = String(payload.sha256 ?? '')
      const storagePath = String(payload.storagePath ?? '')
      const byteSize = Number(payload.byteSize)
      const cached = local.get(id)
      let downloadedAsset: { id: string; sha256: string; byteSize: number; mimeType: string; blob: Blob } | undefined
      if (cached && cached.sha256 === sha256 && cached.byteSize === byteSize) {
        blobs.set(id, cached.blob)
      } else {
        if (!storagePath) throw new Error(`Private media metadata is missing a storage path for ${String(payload.filename ?? id)}.`)
        const blob = await transport.downloadMedia(storagePath)
        const verified = await verifiedMediaBlob(blob, sha256, byteSize)
        blobs.set(id, verified)
        downloadedAsset = { id, sha256, byteSize, mimeType: String(payload.mimeType ?? verified.type ?? 'application/octet-stream'), blob: verified }
      }
      completed += 1
      progress(listener, {
        phase: 'downloading', completed, total: mediaEntities.length,
        message: `Caching Cloudflare media ${completed} of ${mediaEntities.length}`,
      })
      return downloadedAsset
    }))).filter((asset) => asset !== undefined)
    await saveStagedMediaBatch(transport.userId, collectionId, downloaded)
  }
  return blobs
}

async function installBootstrap(
  transport: CloudSyncTransport,
  bootstrap: CloudBootstrap,
  local: CollectionSnapshot,
  priorDeviceId: string | undefined,
  listener?: SyncProgressListener,
): Promise<SyncStateRecord> {
  if (!bootstrap.collection?.bootstrapComplete) throw new Error('The canonical cloud collection has not finished its first-device upload.')
  const mediaBlobs = await mediaForEntities(transport, bootstrap.collection.id, bootstrap.entities, local.media, listener)
  const snapshot = cloudEntitiesToSnapshot(bootstrap.entities, bootstrap.reviews, mediaBlobs)
  if (snapshot.metadata.collectionId !== bootstrap.collection.id) throw new Error('Cloud collection identity does not match its metadata.')
  progress(listener, { phase: 'applying', completed: 0, total: 1, message: 'Installing the canonical collection on this device' })
  await replaceCanonicalCollectionSnapshot(snapshot)
  await clearStagedMedia(transport.userId, bootstrap.collection.id)
  const state = await stateFromBootstrap(transport.userId, bootstrap.collection.id, bootstrap, priorDeviceId)
  state.bootstrapComplete = true
  state.lastSyncAt = new Date().toISOString()
  await saveSyncState(state)
  return state
}

async function reconcileImmutableHistory(
  local: CollectionSnapshot,
  bootstrap: CloudBootstrap,
  state: SyncStateRecord,
): Promise<CollectionSnapshot> {
  if (!bootstrap.collection?.bootstrapComplete) return local
  const remoteIds = new Set(bootstrap.reviews.map(eventId))
  state.syncedReviewEventIds = [...remoteIds]
  const localIds = new Set(local.reviewEvents.map(eventId))
  const missing = bootstrap.reviews.filter((event) => !localIds.has(eventId(event)))
  if (!missing.length) return local
  const restored = { ...local, reviewEvents: [...local.reviewEvents, ...missing] }
  await replaceCanonicalCollectionSnapshot(restored)
  return restored
}

async function createOutbox(
  snapshot: CollectionSnapshot,
  transport: CloudSyncTransport,
  state: SyncStateRecord,
  existing: SyncOutboxRecord[],
): Promise<SyncOutboxRecord[]> {
  const now = Date.now()
  const records: SyncOutboxRecord[] = []
  const entities = snapshotToCloudEntities(snapshot, transport.userId)
  const localEntityKeys = new Set(entities.map((entity) => entityKey(entity.entityType, entity.entityId)))
  const pendingByKey = new Map<string, SyncOutboxRecord[]>()
  const pendingEventIds = new Set<string>()
  for (const record of existing) {
    const key = mutationEntityKey(record.mutation)
    if (key) pendingByKey.set(key, [...(pendingByKey.get(key) ?? []), record])
    if (record.mutation.kind === 'review_batch' || record.mutation.kind === 'history') {
      record.mutation.events.forEach((event) => pendingEventIds.add(event.eventId))
    }
  }

  const syncedEvents = new Set(state.syncedReviewEventIds)
  const newEvents = cloudReviews(snapshot.reviewEvents).filter((event) => !syncedEvents.has(event.eventId) && !pendingEventIds.has(event.eventId))
  const liveEventsByCard = new Map<string, CollectionReviewRecord[]>()
  const historyEvents: CollectionReviewRecord[] = []
  for (const event of newEvents) {
    const key = entityKey('card', event.cardId)
    const predictedRevision = (state.entityRevisions[key] ?? 0) + (pendingByKey.get(key)?.length ?? 0)
    if (event.source === 'web_live' && predictedRevision > 0) {
      liveEventsByCard.set(event.cardId, [...(liveEventsByCard.get(event.cardId) ?? []), event])
    } else {
      historyEvents.push(event)
    }
  }

  const reviewedCardIds = new Set(liveEventsByCard.keys())
  for (const entity of entities) {
    const key = entityKey(entity.entityType, entity.entityId)
    if (entity.entityType === 'card' && reviewedCardIds.has(entity.entityId)) continue
    const pending = pendingByKey.get(key) ?? []
    const baselineHash = pending.length
      ? await mutationPayloadHash(pending.at(-1)!.mutation as EntityMutation | ReviewBatchMutation)
      : state.entityHashes[key]
    const localHash = await entityHash(entity.payload, entity.deleted)
    if (baselineHash === localHash) continue
    const mutation: EntityMutation = {
      kind: 'entity',
      mutationId: crypto.randomUUID(),
      entityType: entity.entityType,
      entityId: entity.entityId,
      baseRevision: (state.entityRevisions[key] ?? 0) + pending.length,
      payload: entity.payload,
      deleted: entity.deleted,
    }
    const record: SyncOutboxRecord = {
      mutationId: mutation.mutationId,
      collectionId: state.collectionId,
      createdAt: new Date(now + records.length).toISOString(),
      mutation,
    }
    records.push(record)
    pendingByKey.set(key, [...pending, record])
  }

  for (const key of Object.keys(state.entityRevisions)) {
    if (localEntityKeys.has(key)) continue
    const separator = key.indexOf(':')
    if (separator < 1) throw new Error(`Invalid synchronized entity key ${key}.`)
    const entityType = key.slice(0, separator) as CloudEntityType
    const entityId = key.slice(separator + 1)
    const pending = pendingByKey.get(key) ?? []
    const baselineHash = pending.length
      ? await mutationPayloadHash(pending.at(-1)!.mutation as EntityMutation | ReviewBatchMutation)
      : state.entityHashes[key]
    const deletedHash = await entityHash({}, true)
    if (baselineHash === deletedHash) continue
    const mutation: EntityMutation = {
      kind: 'entity', mutationId: crypto.randomUUID(), entityType, entityId,
      baseRevision: (state.entityRevisions[key] ?? 0) + pending.length,
      payload: {}, deleted: true,
    }
    const record: SyncOutboxRecord = {
      mutationId: mutation.mutationId,
      collectionId: state.collectionId,
      createdAt: new Date(now + records.length).toISOString(),
      mutation,
    }
    records.push(record)
    pendingByKey.set(key, [...pending, record])
  }

  const cardPayloads = new Map(entities.filter((entity) => entity.entityType === 'card').map((entity) => [entity.entityId, entity.payload]))
  for (const [cardId, events] of liveEventsByCard) {
    const finalCard = cardPayloads.get(cardId)
    if (!finalCard) throw new Error(`A local review references missing card ${cardId}.`)
    const key = entityKey('card', cardId)
    const pending = pendingByKey.get(key) ?? []
    const mutation: ReviewBatchMutation = {
      kind: 'review_batch',
      mutationId: crypto.randomUUID(),
      cardId,
      baseRevision: (state.entityRevisions[key] ?? 0) + pending.length,
      events,
      finalCard,
    }
    const record: SyncOutboxRecord = {
      mutationId: mutation.mutationId,
      collectionId: state.collectionId,
      createdAt: new Date(now + records.length).toISOString(),
      mutation,
    }
    records.push(record)
    pendingByKey.set(key, [...pending, record])
  }

  for (const events of chunks(historyEvents, HISTORY_BATCH_SIZE)) {
    const mutation: HistoryMutation = { kind: 'history', mutationId: crypto.randomUUID(), events }
    records.push({
      mutationId: mutation.mutationId,
      collectionId: state.collectionId,
      createdAt: new Date(now + records.length).toISOString(),
      mutation,
    })
  }
  return records
}

async function uploadPendingMedia(
  transport: CloudSyncTransport,
  snapshot: CollectionSnapshot,
  outbox: SyncOutboxRecord[],
  listener?: SyncProgressListener,
): Promise<void> {
  const media = new Map(snapshot.media.map((asset) => [asset.id, asset]))
  const pendingIds = [...new Set(outbox.flatMap((record) => {
    const mutation = record.mutation
    return mutation.kind === 'entity' && mutation.entityType === 'media' && !mutation.deleted ? [mutation.entityId] : []
  }))]
  let completed = 0
  for (const batch of chunks(pendingIds, 6)) {
    await Promise.all(batch.map(async (id) => {
      const asset = media.get(id)
      if (!asset) throw new Error(`Pending Cloudflare media ${id} is missing from the offline cache.`)
      await transport.uploadMedia(snapshot.metadata.collectionId, asset)
      completed += 1
      progress(listener, {
        phase: 'uploading', completed, total: pendingIds.length,
        message: `Uploading Cloudflare media ${completed} of ${pendingIds.length}`,
      })
    }))
  }
}

function conflictFor(record: SyncOutboxRecord, result: CloudMutationResult): SyncConflictRecord {
  const key = mutationEntityKey(record.mutation)
  const localPayload = record.mutation.kind === 'entity'
    ? record.mutation.payload
    : record.mutation.kind === 'review_batch' ? record.mutation.finalCard : undefined
  return {
    id: `conflict:${record.mutationId}`,
    mutationId: record.mutationId,
    collectionId: record.collectionId,
    createdAt: new Date().toISOString(),
    kind: record.mutation.kind,
    ...(key ? { entityKey: key } : {}),
    message: result.message ?? 'The canonical collection changed on another device.',
    ...(localPayload ? { localPayload } : {}),
    ...(record.mutation.kind === 'entity' ? { localDeleted: record.mutation.deleted } : {}),
    ...(record.mutation.kind === 'review_batch' ? { localEvents: record.mutation.events } : {}),
    ...(result.serverEntity ? { serverEntity: result.serverEntity } : {}),
  }
}

async function rebaseEntityConflicts(state: SyncStateRecord): Promise<number> {
  const conflicts = (await listSyncConflicts()).filter((conflict) =>
    conflict.kind === 'entity' && conflict.entityKey && conflict.localPayload && conflict.serverEntity,
  )
  if (!conflicts.length) return 0
  const outbox: SyncOutboxRecord[] = []
  const resolvedIds: string[] = []
  const now = Date.now()
  for (const conflict of conflicts) {
    const server = conflict.serverEntity!
    const mutation: EntityMutation = {
      kind: 'entity',
      mutationId: crypto.randomUUID(),
      entityType: server.entityType,
      entityId: server.entityId,
      baseRevision: server.revision,
      payload: conflict.localPayload!,
      deleted: conflict.localDeleted ?? false,
    }
    outbox.push({
      mutationId: mutation.mutationId,
      collectionId: state.collectionId,
      createdAt: new Date(now + outbox.length).toISOString(),
      mutation,
    })
    resolvedIds.push(conflict.id)
  }
  await addOutbox(outbox)
  await removeSyncConflicts(resolvedIds)
  return resolvedIds.length
}

async function rebaseReviewConflicts(
  transport: CloudSyncTransport,
  state: SyncStateRecord,
): Promise<number> {
  const conflicts = (await listSyncConflicts()).filter((conflict) => conflict.kind === 'review_batch' && conflict.localEvents?.length)
  if (!conflicts.length) return 0
  const bootstrap = await transport.getBootstrap()
  if (!bootstrap.collection?.bootstrapComplete) return 0
  const remoteEntities = cloudEntityMap(bootstrap.entities)
  const snapshot = await getCollectionSnapshot({ includeMedia: false, testOverlay: false })
  const resolvedIds: string[] = []
  const outbox: SyncOutboxRecord[] = []
  const now = Date.now()
  for (const conflict of conflicts) {
    if (!conflict.entityKey || !conflict.localEvents?.length) continue
    const server = remoteEntities.get(conflict.entityKey)
    if (!server || server.entityType !== 'card' || server.deleted) continue
    let card = server.payload as unknown as CollectionSnapshot['cards'][number]
    const deck = snapshot.decks.find((candidate) => candidate.id === card.deckId)
    const retention = card.importedScheduling?.desiredRetention ?? deck?.importedConfig?.desiredRetention ?? snapshot.settings.requestedRetention
    let schedulerFloor = card.fsrsState?.last_review ? Date.parse(card.fsrsState.last_review) : 0
    const events = [...conflict.localEvents].sort((left, right) => {
      const leftAt = left.source === 'anki_import' ? left.reviewedAt : left.gradedAt
      const rightAt = right.source === 'anki_import' ? right.reviewedAt : right.gradedAt
      return leftAt.localeCompare(rightAt)
    })
    if (events.some((event) => event.source === 'anki_import' || event.source === 'web_test')) continue
    for (const event of events) {
      if (event.source === 'anki_import') continue
      const reviewedAt = Math.max(Date.parse(event.gradedAt), schedulerFloor + 1)
      card = applyCardReview(card, event.rating, new Date(reviewedAt), retention, { weights: deck?.importedConfig?.fsrsParameters })
      schedulerFloor = reviewedAt
    }
    await saveCard(card)
    const mutation: ReviewBatchMutation = {
      kind: 'review_batch', mutationId: crypto.randomUUID(), cardId: card.id,
      baseRevision: server.revision, events, finalCard: card as unknown as JsonObject,
    }
    outbox.push({
      mutationId: mutation.mutationId, collectionId: state.collectionId,
      createdAt: new Date(now + outbox.length).toISOString(), mutation,
    })
    resolvedIds.push(conflict.id)
  }
  await addOutbox(outbox)
  await removeSyncConflicts(resolvedIds)
  return resolvedIds.length
}

async function flushOutbox(
  transport: CloudSyncTransport,
  state: SyncStateRecord,
  listener?: SyncProgressListener,
): Promise<{ uploaded: number; conflicts: number }> {
  const outbox = await listOutbox()
  let uploaded = 0
  let conflictCount = 0
  for (const batch of chunks(outbox, MUTATION_BATCH_SIZE)) {
    progress(listener, {
      phase: 'uploading', completed: uploaded, total: outbox.length,
      message: `Synchronizing durable changes ${uploaded} of ${outbox.length}`,
    })
    const results = await transport.applyMutations(state.collectionId, state.deviceId, batch.map((record) => record.mutation))
    const resultById = new Map(results.map((result) => [result.mutationId, result]))
    const completedIds: string[] = []
    const conflicts: SyncConflictRecord[] = []
    for (const record of batch) {
      const result = resultById.get(record.mutationId)
      if (!result) throw new Error(`The cloud omitted mutation receipt ${record.mutationId}.`)
      if (result.status === 'applied' || result.status === 'duplicate') {
        completedIds.push(record.mutationId)
        uploaded += 1
        if (record.mutation.kind === 'entity' && result.revision) {
          const key = entityKey(record.mutation.entityType, record.mutation.entityId)
          state.entityRevisions[key] = result.revision
          state.entityHashes[key] = await entityHash(record.mutation.payload, record.mutation.deleted)
        } else if (record.mutation.kind === 'review_batch' && result.revision) {
          const key = entityKey('card', record.mutation.cardId)
          state.entityRevisions[key] = result.revision
          state.entityHashes[key] = await entityHash(record.mutation.finalCard)
          record.mutation.events.forEach((event) => state.syncedReviewEventIds.push(event.eventId))
        } else if (record.mutation.kind === 'history') {
          record.mutation.events.forEach((event) => state.syncedReviewEventIds.push(event.eventId))
        }
      } else {
        completedIds.push(record.mutationId)
        conflicts.push(conflictFor(record, result))
        conflictCount += 1
      }
    }
    await saveSyncConflicts(conflicts)
    await removeOutbox(completedIds)
    await saveSyncState(state)
  }
  return { uploaded, conflicts: conflictCount }
}

function localEntitiesWithRevisions(snapshot: CollectionSnapshot, state: SyncStateRecord, userId: string): CloudEntity[] {
  const now = new Date().toISOString()
  return snapshotToCloudEntities(snapshot, userId).map((entity) => ({
    entityType: entity.entityType,
    entityId: entity.entityId,
    revision: state.entityRevisions[entityKey(entity.entityType, entity.entityId)] ?? 0,
    payload: entity.payload,
    deleted: entity.deleted,
    updatedAt: now,
  }))
}

async function applyChanges(
  transport: CloudSyncTransport,
  snapshot: CollectionSnapshot,
  state: SyncStateRecord,
  changes: CloudChange[],
  listener?: SyncProgressListener,
): Promise<{ downloaded: number; conflicts: number }> {
  if (!changes.length) return { downloaded: 0, conflicts: 0 }
  const pending = await listOutbox()
  const existingConflicts = await listSyncConflicts()
  const protectedKeys = new Set([
    ...pending.map((record) => mutationEntityKey(record.mutation)).filter((key): key is string => Boolean(key)),
    ...existingConflicts.map((conflict) => conflict.entityKey).filter((key): key is string => Boolean(key)),
  ])
  const entities = cloudEntityMap(localEntitiesWithRevisions(snapshot, state, transport.userId))
  const reviews = new Map(cloudReviews(snapshot.reviewEvents).map((review) => [eventId(review), review]))
  const conflicts: SyncConflictRecord[] = []
  let downloaded = 0

  for (const change of changes) {
    state.cursor = Math.max(state.cursor, change.sequence)
    if (change.changeType === 'review') {
      const review = change.payload as unknown as CollectionReviewRecord
      if (review.source === 'web_test') throw new Error('The cloud attempted to deliver a disposable Test-mode review.')
      reviews.set(eventId(review), review)
      state.syncedReviewEventIds.push(eventId(review))
      downloaded += 1
      continue
    }
    if (!change.entityType || !change.entityId || !change.revision) throw new Error('The cloud delivered an incomplete entity change.')
    const key = entityKey(change.entityType, change.entityId)
    const localRevision = state.entityRevisions[key] ?? 0
    if (change.revision <= localRevision) continue
    const incoming: CloudEntity = {
      entityType: change.entityType,
      entityId: change.entityId,
      revision: change.revision,
      payload: change.payload,
      deleted: change.deleted,
      updatedAt: change.createdAt,
    }
    if (protectedKeys.has(key)) {
      conflicts.push({
        id: `conflict:remote:${change.sequence}`,
        mutationId: `remote:${change.sequence}`,
        collectionId: state.collectionId,
        createdAt: new Date().toISOString(),
        kind: 'remote_entity',
        entityKey: key,
        message: 'A remote change arrived while this device had an unsynchronized local change.',
        serverEntity: incoming,
      })
      continue
    }
    entities.set(key, incoming)
    state.entityRevisions[key] = change.revision
    state.entityHashes[key] = await entityHash(change.payload, change.deleted)
    downloaded += 1
  }

  await saveSyncConflicts(conflicts)
  const localMedia = snapshot.media
  const mediaBlobs = await mediaForEntities(transport, state.collectionId, [...entities.values()], localMedia, listener)
  const next = cloudEntitiesToSnapshot([...entities.values()], [...reviews.values()], mediaBlobs)
  progress(listener, { phase: 'applying', completed: 0, total: 1, message: 'Updating the offline collection safely' })
  await replaceCanonicalCollectionSnapshot(next)
  await clearStagedMedia(transport.userId, state.collectionId)
  state.syncedReviewEventIds = [...new Set(state.syncedReviewEventIds)]
  return { downloaded, conflicts: conflicts.length }
}

function online(): boolean {
  return typeof navigator === 'undefined' || navigator.onLine !== false
}

export async function synchronizeCollection(
  transport: CloudSyncTransport,
  listener?: SyncProgressListener,
): Promise<SyncSummary> {
  if (!online()) {
    progress(listener, { phase: 'offline', completed: 0, total: 0, message: 'Offline — reviews remain safely on this device' })
    throw new Error('Offline')
  }
  progress(listener, { phase: 'preparing', completed: 0, total: 1, message: 'Checking the canonical collection' })
  let local = await getCollectionSnapshot({ includeMedia: true, testOverlay: false })
  if (local.settings.installationMode === 'test') {
    throw new Error('Cloud sync is paused while disposable Test mode is active.')
  }
  let state = await getSyncState()
  let collection = await transport.getCollectionInfo()
  let bootstrap: CloudBootstrap | undefined

  if (state && state.userId !== transport.userId) {
    throw new Error('This offline cache belongs to a different Cloudflare collection. Clear this device cache before switching collections.')
  }

  if (collection?.bootstrapComplete && (!state || state.collectionId !== collection.id)) {
    bootstrap = await transport.getBootstrap()
    state = await installBootstrap(transport, bootstrap, local, state?.deviceId, listener)
    progress(listener, { phase: 'complete', completed: 1, total: 1, message: 'This device now has the canonical collection' })
    return { state, uploaded: 0, downloaded: bootstrap.entities.length + bootstrap.reviews.length, conflicts: 0 }
  }

  if (collection && !collection.bootstrapComplete && !state && collection.id !== local.metadata.collectionId) {
    if (local.settings.installationMode !== 'live' || local.metadata.sourcePackage?.schedulingFidelity !== 'exact') {
      progress(listener, {
        phase: 'idle', completed: 0, total: 0,
        message: 'Import your exact Anki package to resume the unfinished Cloudflare collection',
      })
      throw new CloudBootstrapDeferredError()
    }
    // This owner-scoped collection was never finalized as canonical. A newly
    // validated device may therefore resume and, where necessary, replace the
    // partial upload left by a lost first device.
    local = {
      ...local,
      metadata: { ...local.metadata, collectionId: collection.id, updatedAt: new Date().toISOString() },
    }
    await replaceCanonicalCollectionSnapshot(local)
  }

  if (!collection) {
    if (local.settings.installationMode !== 'live' || local.metadata.sourcePackage?.schedulingFidelity !== 'exact') {
      progress(listener, {
        phase: 'idle', completed: 0, total: 0,
        message: 'Import your exact Anki package to create the shared Cloudflare collection',
      })
      throw new CloudBootstrapDeferredError()
    }
    collection = await transport.ensureCollection(local.metadata.collectionId)
    bootstrap = { collection, cursor: 0, entities: [], reviews: [] }
  }
  if (!collection) throw new Error('The cloud did not create a canonical collection.')
  if (collection.id !== local.metadata.collectionId) {
    throw new Error('The unfinished cloud collection and this device have different collection identities.')
  }
  if (!state) {
    bootstrap ??= await transport.getBootstrap()
    state = await stateFromBootstrap(transport.userId, collection.id, bootstrap)
  }
  if (state.collectionId !== collection.id) throw new Error('Local sync state points to a different canonical collection.')
  const localReviewIds = new Set(local.reviewEvents.map(eventId))
  if (state.syncedReviewEventIds.some((id) => !localReviewIds.has(id))) {
    bootstrap ??= await transport.getBootstrap()
  }
  if (bootstrap) local = await reconcileImmutableHistory(local, bootstrap, state)

  const existingOutbox = await listOutbox()
  const additions = await createOutbox(local, transport, state, existingOutbox)
  await addOutbox(additions)
  const allPending = await listOutbox()
  await uploadPendingMedia(transport, local, allPending, listener)
  const firstFlush = await flushOutbox(transport, state, listener)
  const rebasedReviews = await rebaseReviewConflicts(transport, state)
  const rebasedEntities = await rebaseEntityConflicts(state)
  const secondFlush = rebasedReviews || rebasedEntities ? await flushOutbox(transport, state, listener) : { uploaded: 0, conflicts: 0 }
  const flushed = {
    uploaded: firstFlush.uploaded + secondFlush.uploaded,
    conflicts: firstFlush.conflicts + secondFlush.conflicts,
  }

  const changes = await transport.pullChanges(state.collectionId, state.cursor)
  local = await getCollectionSnapshot({ includeMedia: true, testOverlay: false })
  const applied = await applyChanges(transport, local, state, changes, listener)
  const unresolved = await listSyncConflicts()
  const remaining = await listOutbox()
  if (!collection.bootstrapComplete && !unresolved.length && !remaining.length) {
    await transport.finalizeBootstrap(state.collectionId)
    state.bootstrapComplete = true
  } else {
    state.bootstrapComplete = collection.bootstrapComplete
  }
  state.lastSyncAt = new Date().toISOString()
  delete state.lastError
  await saveSyncState(state)
  const conflictCount = (await listSyncConflicts()).length
  progress(listener, {
    phase: conflictCount ? 'conflict' : 'complete', completed: 1, total: 1,
    message: conflictCount ? 'A cross-device conflict was preserved for safe resolution' : 'All changes are safely synchronized',
  })
  return { state, uploaded: flushed.uploaded, downloaded: applied.downloaded, conflicts: conflictCount }
}

export class SyncCoordinator {
  private active: Promise<SyncSummary> | null = null

  run(transport: CloudSyncTransport, listener?: SyncProgressListener): Promise<SyncSummary> {
    this.active ??= synchronizeCollection(transport, listener).finally(() => { this.active = null })
    return this.active
  }
}
