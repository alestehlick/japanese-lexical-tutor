import { sha256 } from '../collection/ids'
import type {
  CardRecord,
  CollectionMetadata,
  CollectionReviewRecord,
  CollectionSettings,
  CollectionSnapshot,
  DeckRecord,
  ListeningActivation,
  MediaAssetRecord,
  NoteRecord,
  NoteTypeRecord,
} from '../collection/types'
import type { MigrationRecord } from '../types'
import type { CloudEntity, CloudEntityType, CloudMediaPayload, JsonObject, JsonValue } from './types'

const encoder = new TextEncoder()

function jsonValue(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue
}

export function jsonObject(value: unknown): JsonObject {
  const parsed = jsonValue(value)
  if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') throw new Error('Cloud entity payload must be an object.')
  return parsed
}

function canonical(value: JsonValue): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  return `{${Object.keys(value).sort().filter((key) => value[key] !== undefined).map((key) => `${JSON.stringify(key)}:${canonical(value[key]!)}`).join(',')}}`
}

export function canonicalJson(value: JsonObject): string {
  return canonical(value)
}

export async function entityHash(payload: JsonObject, deleted = false): Promise<string> {
  return sha256(encoder.encode(`${deleted ? '1' : '0'}:${canonicalJson(payload)}`))
}

export function entityKey(entityType: CloudEntityType, entityId: string): string {
  return `${entityType}:${entityId}`
}

export function mediaStoragePath(userId: string, collectionId: string, asset: Pick<MediaAssetRecord, 'id' | 'sha256'>): string {
  const safeId = asset.id.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120)
  return `${userId}/${collectionId}/${asset.sha256}/${safeId}`
}

function persistentSettings(settings: CollectionSettings): CollectionSettings {
  if (settings.installationMode !== 'test') return settings
  const { preTestInstallationMode, preTestInstallationReason, ...rest } = settings
  return {
    ...rest,
    installationMode: preTestInstallationMode ?? 'unmigrated',
    installationReason: preTestInstallationReason ?? 'Disposable test mode was not synchronized.',
  }
}

export interface LocalCloudEntity {
  entityType: CloudEntityType
  entityId: string
  payload: JsonObject
  deleted: boolean
  media?: MediaAssetRecord
}

export function snapshotToCloudEntities(snapshot: CollectionSnapshot, userId: string): LocalCloudEntity[] {
  const values: LocalCloudEntity[] = [
    { entityType: 'metadata', entityId: snapshot.metadata.id, payload: jsonObject(snapshot.metadata), deleted: false },
    { entityType: 'settings', entityId: snapshot.settings.id, payload: jsonObject(persistentSettings(snapshot.settings)), deleted: false },
    ...snapshot.decks.map((value) => ({ entityType: 'deck' as const, entityId: value.id, payload: jsonObject(value), deleted: false })),
    ...snapshot.noteTypes.map((value) => ({ entityType: 'note_type' as const, entityId: value.id, payload: jsonObject(value), deleted: false })),
    ...snapshot.notes.map((value) => ({ entityType: 'note' as const, entityId: value.id, payload: jsonObject(value), deleted: false })),
    ...snapshot.cards.map((value) => ({ entityType: 'card' as const, entityId: value.id, payload: jsonObject(value), deleted: false })),
    ...snapshot.activations.map((value) => ({ entityType: 'activation' as const, entityId: value.id, payload: jsonObject(value), deleted: false })),
    ...snapshot.migrations.map((value) => ({ entityType: 'migration' as const, entityId: value.id, payload: jsonObject(value), deleted: false })),
  ]
  for (const asset of snapshot.media) {
    const metadata = jsonObject(asset)
    delete metadata.blob
    const payload: CloudMediaPayload = {
      ...jsonObject(metadata),
      id: asset.id,
      filename: asset.filename,
      mimeType: asset.mimeType,
      byteSize: asset.byteSize,
      sha256: asset.sha256,
      importedAt: asset.importedAt,
      provenance: asset.provenance,
      bindings: jsonValue(asset.bindings) as JsonValue[],
      storagePath: mediaStoragePath(userId, snapshot.metadata.collectionId, asset),
    }
    values.push({ entityType: 'media', entityId: asset.id, payload, deleted: false, media: asset })
  }
  return values
}

export function cloudEntityMap(entities: CloudEntity[]): Map<string, CloudEntity> {
  return new Map(entities.map((entity) => [entityKey(entity.entityType, entity.entityId), entity]))
}

export function cloudReviews(reviews: CollectionReviewRecord[]): CollectionReviewRecord[] {
  return reviews.filter((review) => review.source !== 'web_test')
}

function payloads<T>(entities: CloudEntity[], entityType: CloudEntityType): T[] {
  return entities
    .filter((entity) => entity.entityType === entityType && !entity.deleted)
    .map((entity) => entity.payload as unknown as T)
}

function singleton<T>(entities: CloudEntity[], entityType: CloudEntityType, entityId: string): T {
  const entity = entities.find((candidate) => candidate.entityType === entityType && candidate.entityId === entityId && !candidate.deleted)
  if (!entity) throw new Error(`The canonical cloud collection is missing ${entityType}:${entityId}.`)
  return entity.payload as unknown as T
}

export async function verifiedMediaBlob(blob: Blob, expectedSha256: string, expectedSize: number): Promise<Blob> {
  if (blob.size !== expectedSize) throw new Error('Downloaded Cloudflare media has an unexpected byte size.')
  const actual = await sha256(new Uint8Array(await blob.arrayBuffer()))
  if (actual !== expectedSha256) throw new Error('Downloaded Cloudflare media failed SHA-256 verification.')
  return blob
}

export function cloudEntitiesToSnapshot(
  entities: CloudEntity[],
  reviews: CollectionReviewRecord[],
  mediaBlobs: Map<string, Blob>,
): CollectionSnapshot {
  const media = payloads<CloudMediaPayload>(entities, 'media').map((payload) => {
    const blob = mediaBlobs.get(payload.id)
    if (!blob) throw new Error(`Cloudflare media ${payload.filename} is not available offline.`)
    return {
      id: payload.id,
      filename: payload.filename,
      mimeType: payload.mimeType,
      byteSize: payload.byteSize,
      sha256: payload.sha256,
      blob,
      importedAt: payload.importedAt,
      provenance: payload.provenance,
      bindings: payload.bindings as unknown as MediaAssetRecord['bindings'],
    }
  })
  return {
    metadata: singleton<CollectionMetadata>(entities, 'metadata', 'collection'),
    settings: singleton<CollectionSettings>(entities, 'settings', 'settings'),
    decks: payloads<DeckRecord>(entities, 'deck'),
    noteTypes: payloads<NoteTypeRecord>(entities, 'note_type'),
    notes: payloads<NoteRecord>(entities, 'note'),
    cards: payloads<CardRecord>(entities, 'card'),
    reviewEvents: cloudReviews(reviews),
    activations: payloads<ListeningActivation>(entities, 'activation'),
    migrations: payloads<MigrationRecord>(entities, 'migration'),
    media,
  }
}
