import type { CollectionReviewRecord, MediaAssetRecord } from '../collection/types'

export type JsonPrimitive = string | number | boolean | null
export type JsonValue = JsonPrimitive | JsonObject | JsonValue[]
export interface JsonObject { [key: string]: JsonValue | undefined }

export type CloudEntityType =
  | 'metadata'
  | 'settings'
  | 'deck'
  | 'note_type'
  | 'note'
  | 'card'
  | 'activation'
  | 'migration'
  | 'media'

export interface CloudEntity {
  entityType: CloudEntityType
  entityId: string
  revision: number
  payload: JsonObject
  deleted: boolean
  updatedAt: string
}

export interface CloudMediaPayload extends JsonObject {
  id: string
  filename: string
  mimeType: string
  byteSize: number
  sha256: string
  importedAt: string
  provenance: MediaAssetRecord['provenance']
  bindings: JsonValue[]
  storagePath: string
}

export interface EntityMutation {
  kind: 'entity'
  mutationId: string
  entityType: CloudEntityType
  entityId: string
  baseRevision: number
  payload: JsonObject
  deleted: boolean
}

export interface ReviewBatchMutation {
  kind: 'review_batch'
  mutationId: string
  cardId: string
  baseRevision: number
  events: CollectionReviewRecord[]
  finalCard: JsonObject
}

export interface HistoryMutation {
  kind: 'history'
  mutationId: string
  events: CollectionReviewRecord[]
}

export type CloudMutation = EntityMutation | ReviewBatchMutation | HistoryMutation

export interface CloudMutationResult {
  mutationId: string
  status: 'applied' | 'duplicate' | 'conflict' | 'rejected'
  sequence?: number
  revision?: number
  message?: string
  serverEntity?: CloudEntity
}

export interface CloudChange {
  sequence: number
  changeType: 'entity' | 'review'
  entityType?: CloudEntityType
  entityId?: string
  revision?: number
  payload: JsonObject
  deleted: boolean
  createdAt: string
}

export interface CloudCollectionInfo {
  id: string
  bootstrapComplete: boolean
  generation: number
  updatedAt: string
}

export interface CloudBootstrap {
  collection: CloudCollectionInfo | null
  cursor: number
  entities: CloudEntity[]
  reviews: CollectionReviewRecord[]
}

export interface CloudSyncTransport {
  readonly userId: string
  getCollectionInfo(): Promise<CloudCollectionInfo | null>
  getBootstrap(): Promise<CloudBootstrap>
  ensureCollection(collectionId: string): Promise<CloudCollectionInfo>
  applyMutations(collectionId: string, deviceId: string, mutations: CloudMutation[]): Promise<CloudMutationResult[]>
  pullChanges(collectionId: string, afterSequence: number): Promise<CloudChange[]>
  finalizeBootstrap(collectionId: string): Promise<void>
  uploadMedia(collectionId: string, asset: MediaAssetRecord): Promise<string>
  downloadMedia(storagePath: string): Promise<Blob>
}

export interface SyncStateRecord {
  id: 'cloud'
  userId: string
  collectionId: string
  deviceId: string
  cursor: number
  entityRevisions: Record<string, number>
  entityHashes: Record<string, string>
  syncedReviewEventIds: string[]
  bootstrapComplete: boolean
  lastSyncAt?: string
  lastError?: string
}

export interface SyncOutboxRecord {
  mutationId: string
  collectionId: string
  createdAt: string
  mutation: CloudMutation
}

export interface SyncConflictRecord {
  id: string
  mutationId: string
  collectionId: string
  createdAt: string
  kind: CloudMutation['kind'] | 'remote_entity'
  entityKey?: string
  message: string
  localPayload?: JsonObject
  localDeleted?: boolean
  localEvents?: CollectionReviewRecord[]
  serverEntity?: CloudEntity
}

export interface SyncProgress {
  phase: 'idle' | 'preparing' | 'uploading' | 'downloading' | 'applying' | 'complete' | 'offline' | 'conflict' | 'error'
  completed: number
  total: number
  message: string
}
