import { createClient } from '@supabase/supabase-js'
import type { MediaAssetRecord } from '../collection/types'
import { mediaStoragePath } from './codec'
import { cloudConfiguration } from './config'
import type {
  CloudBootstrap,
  CloudChange,
  CloudCollectionInfo,
  CloudEntity,
  CloudEntityType,
  CloudMutation,
  CloudMutationResult,
  CloudSyncTransport,
  JsonObject,
} from './types'

const MEDIA_BUCKET = 'jlt-media'
const PAGE_SIZE = 1_000

let client: ReturnType<typeof createClient> | null = null

export function getSupabaseClient(): ReturnType<typeof createClient> {
  const configuration = cloudConfiguration()
  if (!configuration) throw new Error('Private cloud sync is not configured for this deployment.')
  client ??= createClient(configuration.url, configuration.publishableKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
      storageKey: 'jlt-auth',
    },
  })
  return client
}

function record(value: unknown): Record<string, unknown> {
  if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error('The cloud returned an invalid record.')
  return value as Record<string, unknown>
}

function stringValue(value: unknown, name: string): string {
  if (typeof value !== 'string') throw new Error(`The cloud returned an invalid ${name}.`)
  return value
}

function numberValue(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`The cloud returned an invalid ${name}.`)
  return value
}

function booleanValue(value: unknown, name: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`The cloud returned an invalid ${name}.`)
  return value
}

function jsonObject(value: unknown): JsonObject {
  return record(value) as JsonObject
}

function collectionInfo(value: unknown): CloudCollectionInfo {
  const row = record(value)
  return {
    id: stringValue(row.id, 'collection id'),
    bootstrapComplete: booleanValue(row.bootstrap_complete, 'bootstrap status'),
    generation: numberValue(row.generation, 'collection generation'),
    updatedAt: stringValue(row.updated_at, 'collection update time'),
  }
}

function cloudEntity(value: unknown): CloudEntity {
  const row = record(value)
  return {
    entityType: stringValue(row.entity_type, 'entity type') as CloudEntityType,
    entityId: stringValue(row.entity_id, 'entity id'),
    revision: numberValue(row.revision, 'entity revision'),
    payload: jsonObject(row.payload),
    deleted: booleanValue(row.deleted, 'entity deletion state'),
    updatedAt: stringValue(row.updated_at, 'entity update time'),
  }
}

function cloudChange(value: unknown): CloudChange {
  const row = record(value)
  const entityType = row.entity_type
  const entityId = row.entity_id
  const revision = row.revision
  return {
    sequence: numberValue(row.sequence, 'change sequence'),
    changeType: stringValue(row.change_type, 'change type') as CloudChange['changeType'],
    ...(typeof entityType === 'string' ? { entityType: entityType as CloudEntityType } : {}),
    ...(typeof entityId === 'string' ? { entityId } : {}),
    ...(typeof revision === 'number' ? { revision } : {}),
    payload: jsonObject(row.payload),
    deleted: booleanValue(row.deleted, 'change deletion state'),
    createdAt: stringValue(row.created_at, 'change time'),
  }
}

function mutationResult(value: unknown): CloudMutationResult {
  const row = record(value)
  const serverEntity = row.serverEntity ?? row.server_entity
  const sequence = row.sequence
  const revision = row.revision
  const message = row.message
  return {
    mutationId: stringValue(row.mutationId ?? row.mutation_id, 'mutation id'),
    status: stringValue(row.status, 'mutation status') as CloudMutationResult['status'],
    ...(typeof sequence === 'number' ? { sequence } : {}),
    ...(typeof revision === 'number' ? { revision } : {}),
    ...(typeof message === 'string' ? { message } : {}),
    ...(serverEntity ? { serverEntity: cloudEntity(serverEntity) } : {}),
  }
}

async function rpc(
  supabase: ReturnType<typeof createClient>,
  name: string,
  args: Record<string, unknown>,
): Promise<{ data: unknown; error: { message: string } | null }> {
  const invoke = supabase.rpc as unknown as (
    functionName: string,
    functionArgs: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: { message: string } | null }>
  return invoke(name, args)
}

async function pagedRows(load: (from: number, to: number) => Promise<{ data: unknown[] | null; error: { message: string } | null }>): Promise<unknown[]> {
  const rows: unknown[] = []
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await load(from, from + PAGE_SIZE - 1)
    if (error) throw new Error(error.message)
    const page = data ?? []
    rows.push(...page)
    if (page.length < PAGE_SIZE) return rows
  }
}

export class SupabaseSyncTransport implements CloudSyncTransport {
  readonly userId: string
  private readonly supabase = getSupabaseClient()

  constructor(userId: string) {
    this.userId = userId
  }

  async getCollectionInfo(): Promise<CloudCollectionInfo | null> {
    const collectionQuery = await this.supabase
      .from('jlt_collections')
      .select('id,bootstrap_complete,generation,updated_at')
      .eq('owner_id', this.userId)
      .maybeSingle()
    if (collectionQuery.error) throw new Error(collectionQuery.error.message)
    return collectionQuery.data ? collectionInfo(collectionQuery.data) : null
  }

  async getBootstrap(): Promise<CloudBootstrap> {
    const collection = await this.getCollectionInfo()
    if (!collection) return { collection: null, cursor: 0, entities: [], reviews: [] }
    const [entityRows, reviewRows, cursorQuery] = await Promise.all([
      pagedRows(async (from, to) => this.supabase
        .from('jlt_entities')
        .select('entity_type,entity_id,revision,payload,deleted,updated_at')
        .eq('collection_id', collection.id)
        .order('entity_type')
        .order('entity_id')
        .range(from, to)),
      pagedRows(async (from, to) => this.supabase
        .from('jlt_review_events')
        .select('payload')
        .eq('collection_id', collection.id)
        .order('reviewed_at')
        .order('event_id')
        .range(from, to)),
      this.supabase
        .from('jlt_changes')
        .select('sequence')
        .eq('collection_id', collection.id)
        .order('sequence', { ascending: false })
        .limit(1)
        .maybeSingle(),
    ])
    if (cursorQuery.error) throw new Error(cursorQuery.error.message)
    const cursor = cursorQuery.data ? numberValue(record(cursorQuery.data).sequence, 'change cursor') : 0
    return {
      collection,
      cursor,
      entities: entityRows.map(cloudEntity),
      reviews: reviewRows.map((row) => jsonObject(record(row).payload)) as unknown as CloudBootstrap['reviews'],
    }
  }

  async ensureCollection(collectionId: string): Promise<CloudCollectionInfo> {
    const { data, error } = await rpc(this.supabase, 'jlt_ensure_collection', { p_collection_id: collectionId })
    if (error) throw new Error(error.message)
    return collectionInfo(data)
  }

  async applyMutations(collectionId: string, deviceId: string, mutations: CloudMutation[]): Promise<CloudMutationResult[]> {
    if (!mutations.length) return []
    const { data, error } = await rpc(this.supabase, 'jlt_apply_sync_batch', {
      p_collection_id: collectionId,
      p_device_id: deviceId,
      p_mutations: mutations,
    })
    if (error) throw new Error(error.message)
    if (!Array.isArray(data)) throw new Error('The cloud returned an invalid mutation response.')
    return data.map(mutationResult)
  }

  async pullChanges(collectionId: string, afterSequence: number): Promise<CloudChange[]> {
    const rows = await pagedRows(async (from, to) => this.supabase
      .from('jlt_changes')
      .select('sequence,change_type,entity_type,entity_id,revision,payload,deleted,created_at')
      .eq('collection_id', collectionId)
      .gt('sequence', afterSequence)
      .order('sequence')
      .range(from, to))
    return rows.map(cloudChange)
  }

  async finalizeBootstrap(collectionId: string): Promise<void> {
    const { error } = await rpc(this.supabase, 'jlt_finalize_bootstrap', { p_collection_id: collectionId })
    if (error) throw new Error(error.message)
  }

  async uploadMedia(collectionId: string, asset: MediaAssetRecord): Promise<string> {
    const path = mediaStoragePath(this.userId, collectionId, asset)
    const { error } = await this.supabase.storage.from(MEDIA_BUCKET).upload(path, asset.blob, {
      contentType: asset.mimeType,
      cacheControl: '31536000',
      upsert: false,
    })
    if (error && !/already exists|duplicate/i.test(error.message)) throw new Error(error.message)
    return path
  }

  async downloadMedia(storagePath: string): Promise<Blob> {
    const { data, error } = await this.supabase.storage.from(MEDIA_BUCKET).download(storagePath)
    if (error) throw new Error(error.message)
    return data
  }
}
