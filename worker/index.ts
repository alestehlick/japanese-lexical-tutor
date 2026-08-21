import type { CloudChange, CloudCollectionInfo, CloudEntity, CloudEntityType, CloudMutation, CloudMutationResult, EntityMutation, JsonObject, ReviewBatchMutation } from '../src/cloud/types'

const ENTITY_TYPES = new Set<CloudEntityType>(['metadata', 'settings', 'deck', 'note_type', 'note', 'card', 'activation', 'migration', 'media'])
const MAX_JSON_BYTES = 4 * 1024 * 1024
const MAX_MEDIA_BYTES = 25 * 1024 * 1024
const MEDIA_TYPES = new Set(['audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/ogg', 'audio/wav', 'audio/webm', 'audio/flac', 'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/svg+xml', 'application/octet-stream'])

interface CollectionRow { id: string; bootstrap_complete: number; generation: number; updated_at: string }
interface EntityRow { entity_type: CloudEntityType; entity_id: string; revision: number; payload: string; deleted: number; updated_at: string }
interface ReceiptRow { result: string }

function json(value: unknown, status = 200, headers?: HeadersInit): Response {
  return Response.json(value, { status, headers: { 'Cache-Control': 'no-store', ...headers } })
}
function fail(message: string, status = 400): Response { return json({ error: message }, status) }
function isObject(value: unknown): value is Record<string, unknown> { return Boolean(value) && typeof value === 'object' && !Array.isArray(value) }
function bounded(value: unknown, maximum = 512): value is string { return typeof value === 'string' && value.length >= 1 && value.length <= maximum }
function integer(value: unknown, minimum = 0): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum }
function now(): string { return new Date().toISOString() }

function collectionInfo(row: CollectionRow): CloudCollectionInfo {
  return { id: row.id, bootstrapComplete: Boolean(row.bootstrap_complete), generation: row.generation, updatedAt: row.updated_at }
}
function entity(row: EntityRow): CloudEntity {
  return { entityType: row.entity_type, entityId: row.entity_id, revision: row.revision, payload: JSON.parse(row.payload) as JsonObject, deleted: Boolean(row.deleted), updatedAt: row.updated_at }
}
function reviewTime(event: Record<string, unknown>): string | null {
  const value = event.gradedAt ?? event.reviewedAt
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null
}
function validEvent(event: unknown, cardId?: string): event is Record<string, unknown> {
  return isObject(event) && bounded(event.eventId) && bounded(event.cardId) && (!cardId || event.cardId === cardId)
    && event.source !== 'web_test' && reviewTime(event) !== null
}
function uniqueEventIds(events: Record<string, unknown>[]): boolean { return new Set(events.map((event) => event.eventId)).size === events.length }

async function body(request: Request): Promise<Record<string, unknown>> {
  const length = Number(request.headers.get('content-length') ?? 0)
  if (length > MAX_JSON_BYTES) throw new Error('Request body is too large.')
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) throw new Error('JSON content type is required.')
  const value = await request.json()
  if (!isObject(value)) throw new Error('A JSON object is required.')
  return value
}
function sameOrigin(request: Request): boolean {
  const origin = request.headers.get('origin')
  return !origin || origin === new URL(request.url).origin
}

async function currentCollection(db: D1Database): Promise<CloudCollectionInfo | null> {
  const row = await db.prepare('SELECT id, bootstrap_complete, generation, updated_at FROM jlt_collections ORDER BY created_at LIMIT 1').first<CollectionRow>()
  return row ? collectionInfo(row) : null
}
async function currentEntity(db: D1Database, collectionId: string, entityType: CloudEntityType, entityId: string): Promise<CloudEntity | undefined> {
  const row = await db.prepare('SELECT entity_type, entity_id, revision, payload, deleted, updated_at FROM jlt_entities WHERE collection_id = ? AND entity_type = ? AND entity_id = ?')
    .bind(collectionId, entityType, entityId).first<EntityRow>()
  return row ? entity(row) : undefined
}
async function receipt(db: D1Database, collectionId: string, mutationId: string): Promise<CloudMutationResult | null> {
  const row = await db.prepare('SELECT result FROM jlt_mutation_receipts WHERE collection_id = ? AND mutation_id = ?').bind(collectionId, mutationId).first<ReceiptRow>()
  if (!row) return null
  const result = JSON.parse(row.result) as CloudMutationResult
  return result.status === 'applied' ? { ...result, status: 'duplicate' } : result
}
async function saveReceipt(db: D1Database, collectionId: string, deviceId: string, result: CloudMutationResult): Promise<void> {
  await db.prepare('INSERT OR IGNORE INTO jlt_mutation_receipts(collection_id, mutation_id, device_id, result, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(collectionId, result.mutationId, deviceId, JSON.stringify(result), now()).run()
}

function validEntityMutation(value: Record<string, unknown>): boolean {
  return value.kind === 'entity' && bounded(value.mutationId) && typeof value.entityType === 'string'
    && ENTITY_TYPES.has(value.entityType as CloudEntityType) && bounded(value.entityId) && integer(value.baseRevision)
    && isObject(value.payload) && typeof value.deleted === 'boolean'
}
function validReviewMutation(value: Record<string, unknown>): boolean {
  if (value.kind !== 'review_batch' || !bounded(value.mutationId) || !bounded(value.cardId) || !integer(value.baseRevision)
    || !Array.isArray(value.events) || value.events.length < 1 || value.events.length > 100
    || !isObject(value.finalCard) || value.finalCard.id !== value.cardId) return false
  return value.events.every((event) => validEvent(event, value.cardId as string)) && uniqueEventIds(value.events as Record<string, unknown>[])
}

async function applyEntity(env: Env, collectionId: string, deviceId: string, mutation: EntityMutation): Promise<CloudMutationResult> {
  const timestamp = now()
  const revision = mutation.baseRevision + 1
  const result: CloudMutationResult = { mutationId: mutation.mutationId, status: 'applied', revision }
  const guardId = `${collectionId}:${mutation.mutationId}`
  try {
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO jlt_mutation_guards(id, ok) SELECT ?, CASE WHEN COALESCE((SELECT revision FROM jlt_entities WHERE collection_id = ? AND entity_type = ? AND entity_id = ?), 0) = ? THEN 1 ELSE 0 END`)
        .bind(guardId, collectionId, mutation.entityType, mutation.entityId, mutation.baseRevision),
      env.DB.prepare(`INSERT INTO jlt_entities(collection_id, entity_type, entity_id, revision, payload, deleted, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(collection_id, entity_type, entity_id) DO UPDATE SET revision = excluded.revision, payload = excluded.payload, deleted = excluded.deleted, updated_at = excluded.updated_at`)
        .bind(collectionId, mutation.entityType, mutation.entityId, revision, JSON.stringify(mutation.payload), mutation.deleted ? 1 : 0, timestamp),
      env.DB.prepare(`INSERT INTO jlt_changes(collection_id, change_type, entity_type, entity_id, revision, payload, deleted, created_at) VALUES (?, 'entity', ?, ?, ?, ?, ?, ?)`)
        .bind(collectionId, mutation.entityType, mutation.entityId, revision, JSON.stringify(mutation.payload), mutation.deleted ? 1 : 0, timestamp),
      env.DB.prepare('INSERT INTO jlt_mutation_receipts(collection_id, mutation_id, device_id, result, created_at) VALUES (?, ?, ?, ?, ?)')
        .bind(collectionId, mutation.mutationId, deviceId, JSON.stringify(result), timestamp),
      env.DB.prepare('UPDATE jlt_collections SET updated_at = ? WHERE id = ?').bind(timestamp, collectionId),
      env.DB.prepare('DELETE FROM jlt_mutation_guards WHERE id = ?').bind(guardId),
    ])
    return result
  } catch {
    const duplicate = await receipt(env.DB, collectionId, mutation.mutationId)
    if (duplicate) return duplicate
    const serverEntity = await currentEntity(env.DB, collectionId, mutation.entityType, mutation.entityId)
    const conflict: CloudMutationResult = { mutationId: mutation.mutationId, status: 'conflict', message: 'Entity revision changed on another device.', ...(serverEntity ? { serverEntity } : {}) }
    await saveReceipt(env.DB, collectionId, deviceId, conflict)
    return conflict
  }
}

async function applyEntityGroup(env: Env, collectionId: string, deviceId: string, mutations: EntityMutation[]): Promise<CloudMutationResult[]> {
  const mutationIds = JSON.stringify(mutations.map((mutation) => mutation.mutationId))
  const entityKeys = JSON.stringify(mutations.map((mutation) => ({ entityType: mutation.entityType, entityId: mutation.entityId })))
  const [receiptRows, entityRows] = await Promise.all([
    env.DB.prepare(`SELECT mutation_id, result FROM jlt_mutation_receipts
      WHERE collection_id = ? AND mutation_id IN (SELECT value FROM json_each(?))`)
      .bind(collectionId, mutationIds).all<{ mutation_id: string; result: string }>(),
    env.DB.prepare(`SELECT entity_type, entity_id, revision, payload, deleted, updated_at FROM jlt_entities current
      JOIN json_each(?) incoming ON current.entity_type = json_extract(incoming.value, '$.entityType')
        AND current.entity_id = json_extract(incoming.value, '$.entityId') WHERE current.collection_id = ?`)
      .bind(entityKeys, collectionId).all<EntityRow>(),
  ])
  const existing = new Map(receiptRows.results.map((row) => [row.mutation_id, JSON.parse(row.result) as CloudMutationResult]))
  const serverEntities = new Map(entityRows.results.map((row) => [`${row.entity_type}:${row.entity_id}`, entity(row)]))
  const timestamp = now()
  const results: CloudMutationResult[] = []
  const statements: D1PreparedStatement[] = []
  const appliedMutationIds: string[] = []

  for (const mutation of mutations) {
    const prior = existing.get(mutation.mutationId)
    if (prior) {
      results.push(prior.status === 'applied' ? { ...prior, status: 'duplicate' } : prior)
      continue
    }
    const serverEntity = serverEntities.get(`${mutation.entityType}:${mutation.entityId}`)
    const currentRevision = serverEntity?.revision ?? 0
    if (currentRevision !== mutation.baseRevision) {
      const result: CloudMutationResult = { mutationId: mutation.mutationId, status: 'conflict', message: 'Entity revision changed on another device.', ...(serverEntity ? { serverEntity } : {}) }
      results.push(result)
      statements.push(env.DB.prepare('INSERT INTO jlt_mutation_receipts(collection_id, mutation_id, device_id, result, created_at) VALUES (?, ?, ?, ?, ?)')
        .bind(collectionId, mutation.mutationId, deviceId, JSON.stringify(result), timestamp))
      continue
    }
    const revision = currentRevision + 1
    const result: CloudMutationResult = { mutationId: mutation.mutationId, status: 'applied', revision }
    const guardId = `${collectionId}:${mutation.mutationId}`
    results.push(result)
    appliedMutationIds.push(mutation.mutationId)
    statements.push(
      env.DB.prepare(`INSERT INTO jlt_mutation_guards(id, ok) SELECT ?, CASE WHEN COALESCE((SELECT revision FROM jlt_entities
        WHERE collection_id = ? AND entity_type = ? AND entity_id = ?), 0) = ? THEN 1 ELSE 0 END`)
        .bind(guardId, collectionId, mutation.entityType, mutation.entityId, mutation.baseRevision),
      env.DB.prepare(`INSERT INTO jlt_entities(collection_id, entity_type, entity_id, revision, payload, deleted, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(collection_id, entity_type, entity_id) DO UPDATE SET revision = excluded.revision, payload = excluded.payload, deleted = excluded.deleted, updated_at = excluded.updated_at`)
        .bind(collectionId, mutation.entityType, mutation.entityId, revision, JSON.stringify(mutation.payload), mutation.deleted ? 1 : 0, timestamp),
      env.DB.prepare(`INSERT INTO jlt_changes(collection_id, change_type, entity_type, entity_id, revision, payload, deleted, created_at) VALUES (?, 'entity', ?, ?, ?, ?, ?, ?)`)
        .bind(collectionId, mutation.entityType, mutation.entityId, revision, JSON.stringify(mutation.payload), mutation.deleted ? 1 : 0, timestamp),
      env.DB.prepare('INSERT INTO jlt_mutation_receipts(collection_id, mutation_id, device_id, result, created_at) VALUES (?, ?, ?, ?, ?)')
        .bind(collectionId, mutation.mutationId, deviceId, JSON.stringify(result), timestamp),
    )
  }
  if (!statements.length) return results
  statements.push(env.DB.prepare('UPDATE jlt_collections SET updated_at = ? WHERE id = ?').bind(timestamp, collectionId))
  if (appliedMutationIds.length) {
    statements.push(env.DB.prepare(`DELETE FROM jlt_mutation_guards WHERE id IN
      (SELECT ? || ':' || value FROM json_each(?))`).bind(collectionId, JSON.stringify(appliedMutationIds)))
  }
  try {
    await env.DB.batch(statements)
    return results
  } catch {
    throw new Error('Entity group changed concurrently; retry synchronization.')
  }
}

async function applyReview(env: Env, collectionId: string, deviceId: string, mutation: ReviewBatchMutation): Promise<CloudMutationResult> {
  const timestamp = now()
  const revision = mutation.baseRevision + 1
  const result: CloudMutationResult = { mutationId: mutation.mutationId, status: 'applied', revision }
  const guardId = `${collectionId}:${mutation.mutationId}`
  const events = mutation.events as unknown as Record<string, unknown>[]
  const eventsJson = JSON.stringify(events)
  const statements: D1PreparedStatement[] = [
    env.DB.prepare(`INSERT INTO jlt_mutation_guards(id, ok) SELECT ?, CASE WHEN
      COALESCE((SELECT revision FROM jlt_entities WHERE collection_id = ? AND entity_type = 'card' AND entity_id = ? AND deleted = 0), -1) = ?
      AND NOT EXISTS (SELECT 1 FROM json_each(?) incoming JOIN jlt_review_events prior
        ON prior.collection_id = ? AND prior.event_id = json_extract(incoming.value, '$.eventId')) THEN 1 ELSE 0 END`)
      .bind(guardId, collectionId, mutation.cardId, mutation.baseRevision, eventsJson, collectionId),
    env.DB.prepare(`INSERT INTO jlt_review_events(collection_id, event_id, card_id, reviewed_at, payload, created_at)
      SELECT ?, json_extract(value, '$.eventId'), ?, COALESCE(json_extract(value, '$.gradedAt'), json_extract(value, '$.reviewedAt')), value, ?
      FROM json_each(?)`).bind(collectionId, mutation.cardId, timestamp, eventsJson),
    env.DB.prepare(`INSERT INTO jlt_changes(collection_id, change_type, entity_id, payload, created_at)
      SELECT ?, 'review', json_extract(value, '$.eventId'), value, ? FROM json_each(?)`)
      .bind(collectionId, timestamp, eventsJson),
  ]
  statements.push(
    env.DB.prepare("UPDATE jlt_entities SET revision = ?, payload = ?, deleted = 0, updated_at = ? WHERE collection_id = ? AND entity_type = 'card' AND entity_id = ?")
      .bind(revision, JSON.stringify(mutation.finalCard), timestamp, collectionId, mutation.cardId),
    env.DB.prepare("INSERT INTO jlt_changes(collection_id, change_type, entity_type, entity_id, revision, payload, deleted, created_at) VALUES (?, 'entity', 'card', ?, ?, ?, 0, ?)")
      .bind(collectionId, mutation.cardId, revision, JSON.stringify(mutation.finalCard), timestamp),
    env.DB.prepare('INSERT INTO jlt_mutation_receipts(collection_id, mutation_id, device_id, result, created_at) VALUES (?, ?, ?, ?, ?)').bind(collectionId, mutation.mutationId, deviceId, JSON.stringify(result), timestamp),
    env.DB.prepare('UPDATE jlt_collections SET updated_at = ? WHERE id = ?').bind(timestamp, collectionId),
    env.DB.prepare('DELETE FROM jlt_mutation_guards WHERE id = ?').bind(guardId),
  )
  try {
    await env.DB.batch(statements)
    return result
  } catch {
    const duplicate = await receipt(env.DB, collectionId, mutation.mutationId)
    if (duplicate) return duplicate
    const serverEntity = await currentEntity(env.DB, collectionId, 'card', mutation.cardId)
    const conflict: CloudMutationResult = { mutationId: mutation.mutationId, status: 'conflict', message: serverEntity ? 'Card was reviewed or changed on another device.' : 'Card does not exist in the Cloudflare collection.', ...(serverEntity ? { serverEntity } : {}) }
    await saveReceipt(env.DB, collectionId, deviceId, conflict)
    return conflict
  }
}

async function applyHistory(env: Env, collectionId: string, deviceId: string, value: Record<string, unknown>): Promise<CloudMutationResult> {
  const events = value.events as Record<string, unknown>[]
  const timestamp = now()
  const result: CloudMutationResult = { mutationId: value.mutationId as string, status: 'applied' }
  const eventsJson = JSON.stringify(events)
  const statements: D1PreparedStatement[] = [
    env.DB.prepare(`INSERT INTO jlt_changes(collection_id, change_type, entity_id, payload, created_at)
      SELECT ?, 'review', json_extract(incoming.value, '$.eventId'), incoming.value, ? FROM json_each(?) incoming
      WHERE NOT EXISTS (SELECT 1 FROM jlt_review_events prior WHERE prior.collection_id = ?
        AND prior.event_id = json_extract(incoming.value, '$.eventId'))`)
      .bind(collectionId, timestamp, eventsJson, collectionId),
    env.DB.prepare(`INSERT OR IGNORE INTO jlt_review_events(collection_id, event_id, card_id, reviewed_at, payload, created_at)
      SELECT ?, json_extract(value, '$.eventId'), json_extract(value, '$.cardId'),
        COALESCE(json_extract(value, '$.gradedAt'), json_extract(value, '$.reviewedAt')), value, ? FROM json_each(?)`)
      .bind(collectionId, timestamp, eventsJson),
  ]
  statements.push(
    env.DB.prepare('INSERT INTO jlt_mutation_receipts(collection_id, mutation_id, device_id, result, created_at) VALUES (?, ?, ?, ?, ?)').bind(collectionId, value.mutationId, deviceId, JSON.stringify(result), timestamp),
    env.DB.prepare('UPDATE jlt_collections SET updated_at = ? WHERE id = ?').bind(timestamp, collectionId),
  )
  try { await env.DB.batch(statements); return result } catch {
    return (await receipt(env.DB, collectionId, value.mutationId as string)) ?? { mutationId: value.mutationId as string, status: 'rejected', message: 'History batch could not be applied.' }
  }
}

async function applyMutation(env: Env, collectionId: string, deviceId: string, value: unknown): Promise<CloudMutationResult> {
  if (!isObject(value) || !bounded(value.mutationId)) return { mutationId: 'invalid', status: 'rejected', message: 'Every mutation requires a bounded mutation id.' }
  const existing = await receipt(env.DB, collectionId, value.mutationId)
  if (existing) return existing
  if (value.kind === 'entity') {
    if (!validEntityMutation(value)) { const result: CloudMutationResult = { mutationId: value.mutationId, status: 'rejected', message: 'Invalid entity mutation.' }; await saveReceipt(env.DB, collectionId, deviceId, result); return result }
    return applyEntity(env, collectionId, deviceId, value as unknown as EntityMutation)
  }
  if (value.kind === 'review_batch') {
    if (!validReviewMutation(value)) { const result: CloudMutationResult = { mutationId: value.mutationId, status: 'rejected', message: 'Invalid or test review batch.' }; await saveReceipt(env.DB, collectionId, deviceId, result); return result }
    return applyReview(env, collectionId, deviceId, value as unknown as ReviewBatchMutation)
  }
  if (value.kind === 'history') {
    const events = value.events
    if (!Array.isArray(events) || events.length > 500 || !events.every((event) => validEvent(event)) || !uniqueEventIds(events as Record<string, unknown>[])) {
      const result: CloudMutationResult = { mutationId: value.mutationId, status: 'rejected', message: 'Invalid or test history batch.' }; await saveReceipt(env.DB, collectionId, deviceId, result); return result
    }
    return applyHistory(env, collectionId, deviceId, value)
  }
  const result: CloudMutationResult = { mutationId: value.mutationId, status: 'rejected', message: 'Unknown mutation kind.' }
  await saveReceipt(env.DB, collectionId, deviceId, result)
  return result
}

async function syncApi(request: Request, env: Env, url: URL): Promise<Response> {
  if (request.method === 'GET' && url.pathname === '/api/sync/collection') return json(await currentCollection(env.DB))
  if (request.method === 'POST' && url.pathname === '/api/sync/collection') {
    const value = await body(request)
    if (!bounded(value.collectionId, 128)) return fail('A valid collection id is required.')
    const existing = await currentCollection(env.DB)
    if (existing) {
      if (existing.id !== value.collectionId && existing.bootstrapComplete) return fail('A different canonical collection already exists.', 409)
      return json(existing)
    }
    const timestamp = now()
    await env.DB.prepare('INSERT INTO jlt_collections(id, bootstrap_complete, generation, created_at, updated_at) VALUES (?, 0, 1, ?, ?)').bind(value.collectionId, timestamp, timestamp).run()
    return json((await currentCollection(env.DB))!, 201)
  }
  if (request.method === 'GET' && url.pathname === '/api/sync/bootstrap') {
    const collection = await currentCollection(env.DB)
    if (!collection) return json({ collection: null, cursor: 0, entities: [], reviews: [] })
    const [entityRows, reviewRows, cursorRow] = await Promise.all([
      env.DB.prepare('SELECT entity_type, entity_id, revision, payload, deleted, updated_at FROM jlt_entities WHERE collection_id = ? ORDER BY entity_type, entity_id').bind(collection.id).all<EntityRow>(),
      env.DB.prepare('SELECT payload FROM jlt_review_events WHERE collection_id = ? ORDER BY reviewed_at, event_id').bind(collection.id).all<{ payload: string }>(),
      env.DB.prepare('SELECT COALESCE(MAX(sequence), 0) AS cursor FROM jlt_changes WHERE collection_id = ?').bind(collection.id).first<{ cursor: number }>(),
    ])
    return json({ collection, cursor: cursorRow?.cursor ?? 0, entities: entityRows.results.map(entity), reviews: reviewRows.results.map((row) => JSON.parse(row.payload)) })
  }
  if (request.method === 'POST' && url.pathname === '/api/sync/mutations') {
    const value = await body(request)
    if (!bounded(value.collectionId, 128) || !bounded(value.deviceId, 128) || !Array.isArray(value.mutations) || value.mutations.length > 250) return fail('Invalid mutation request.')
    const collection = await currentCollection(env.DB)
    if (!collection || collection.id !== value.collectionId) return fail('Collection not found.', 404)
    const mutations = value.mutations as CloudMutation[]
    const results = mutations.every((mutation) => isObject(mutation) && validEntityMutation(mutation))
      ? await applyEntityGroup(env, value.collectionId, value.deviceId, mutations as EntityMutation[])
      : []
    if (!results.length && mutations.length) {
      for (const mutation of mutations) results.push(await applyMutation(env, value.collectionId, value.deviceId, mutation))
    }
    return json(results)
  }
  if (request.method === 'GET' && url.pathname === '/api/sync/changes') {
    const collectionId = url.searchParams.get('collectionId')
    const after = Number(url.searchParams.get('after') ?? 0)
    if (!bounded(collectionId, 128) || !integer(after)) return fail('Invalid change cursor.')
    const collection = await currentCollection(env.DB)
    if (!collection || collection.id !== collectionId) return fail('Collection not found.', 404)
    const rows = await env.DB.prepare('SELECT sequence, change_type, entity_type, entity_id, revision, payload, deleted, created_at FROM jlt_changes WHERE collection_id = ? AND sequence > ? ORDER BY sequence LIMIT 1000')
      .bind(collectionId, after).all<{ sequence: number; change_type: CloudChange['changeType']; entity_type: CloudEntityType | null; entity_id: string; revision: number | null; payload: string; deleted: number; created_at: string }>()
    return json(rows.results.map((row): CloudChange => ({ sequence: row.sequence, changeType: row.change_type, ...(row.entity_type ? { entityType: row.entity_type } : {}), entityId: row.entity_id, ...(row.revision !== null ? { revision: row.revision } : {}), payload: JSON.parse(row.payload) as JsonObject, deleted: Boolean(row.deleted), createdAt: row.created_at })))
  }
  if (request.method === 'POST' && url.pathname === '/api/sync/finalize') {
    const value = await body(request)
    if (!bounded(value.collectionId, 128)) return fail('A valid collection id is required.')
    const metadata = await env.DB.prepare("SELECT 1 AS present FROM jlt_entities WHERE collection_id = ? AND entity_type = 'metadata' AND entity_id = 'collection' AND deleted = 0").bind(value.collectionId).first<{ present: number }>()
    if (!metadata) return fail('Cannot finalize an empty collection.', 409)
    await env.DB.prepare('UPDATE jlt_collections SET bootstrap_complete = 1, updated_at = ? WHERE id = ?').bind(now(), value.collectionId).run()
    return json({ ok: true })
  }
  return fail('API route not found.', 404)
}

async function mediaApi(request: Request, env: Env, url: URL): Promise<Response> {
  let storagePath: string
  try { storagePath = url.pathname.slice('/api/media/'.length).split('/').map(decodeURIComponent).join('/') } catch { return fail('Invalid media path.') }
  const parts = storagePath.split('/')
  if (parts.length !== 4 || parts[0] !== 'shared-cloudflare' || !bounded(parts[1], 128) || !/^[a-f0-9]{64}$/.test(parts[2]) || !bounded(parts[3])) return fail('Invalid media path.')
  const collection = await currentCollection(env.DB)
  if (!collection || collection.id !== parts[1]) return fail('Collection not found.', 404)
  if (request.method === 'PUT') {
    const length = Number(request.headers.get('content-length') ?? 0)
    const mimeType = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ?? ''
    const sha256 = request.headers.get('x-content-sha256')?.toLowerCase()
    if (length > MAX_MEDIA_BYTES) return fail('Media file exceeds 25 MB.', 413)
    if (!MEDIA_TYPES.has(mimeType)) return fail('Unsupported media type.', 415)
    if (sha256 !== parts[2] || !request.body) return fail('Media digest is missing or invalid.')
    const existing = await env.FILES.head(storagePath)
    if (existing) {
      if (existing.size !== length && length > 0) return fail('Existing media size does not match.', 409)
      return json({ storagePath, duplicate: true })
    }
    await env.FILES.put(storagePath, request.body, { sha256, httpMetadata: { contentType: mimeType, cacheControl: 'private, max-age=31536000, immutable' }, customMetadata: { sha256 } })
    return json({ storagePath }, 201)
  }
  if (request.method === 'GET') {
    const object = await env.FILES.get(storagePath)
    if (!object) return fail('Cloud media is missing.', 404)
    const headers = new Headers()
    object.writeHttpMetadata(headers)
    headers.set('ETag', object.httpEtag)
    headers.set('Cache-Control', 'private, max-age=31536000, immutable')
    headers.set('Content-Length', String(object.size))
    return new Response(object.body, { headers })
  }
  return fail('Method not allowed.', 405)
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url)
    try {
      if (url.pathname === '/api/health' && request.method === 'GET') {
        const collection = await currentCollection(env.DB)
        return json({ ok: true, storage: 'cloudflare-d1-r2', collectionReady: collection?.bootstrapComplete ?? false })
      }
      if (url.pathname.startsWith('/api/') && !sameOrigin(request)) return fail('Cross-origin writes are not accepted.', 403)
      if (url.pathname.startsWith('/api/sync/')) return await syncApi(request, env, url)
      if (url.pathname.startsWith('/api/media/')) return await mediaApi(request, env, url)
      if (url.pathname.startsWith('/api/')) return fail('API route not found.', 404)
      return env.ASSETS.fetch(request)
    } catch (error) {
      console.error('request_failed', { method: request.method, path: url.pathname, error })
      return fail(error instanceof Error ? error.message : 'Unexpected server error.', 500)
    }
  },
} satisfies ExportedHandler<Env>
