import { readFile } from 'node:fs/promises'
import initSqlJs from 'sql.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CloudflareSyncTransport } from '../cloud/cloudflare'
import type { CloudMutation } from '../cloud/types'

describe('Cloudflare collection foundation', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('uses the same-origin API without credentials and preserves media digests', async () => {
    const requests: Array<{ input: RequestInfo | URL; init?: RequestInit }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({ input, init })
      if (String(input).startsWith('/api/media/')) return new Response(JSON.stringify({ storagePath: 'ok' }), { status: 201, headers: { 'Content-Type': 'application/json' } })
      return Response.json(null)
    }))
    const transport = new CloudflareSyncTransport()
    await transport.getCollectionInfo()
    await transport.uploadMedia('collection', {
      id: 'audio.mp3', filename: 'audio.mp3', mimeType: 'audio/mpeg', byteSize: 3,
      sha256: 'a'.repeat(64), blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/mpeg' }),
      importedAt: '2026-08-21T00:00:00.000Z', provenance: 'audio_import', bindings: [],
    })
    expect(requests[0]?.input).toBe('/api/sync/collection')
    expect(requests[0]?.init?.headers).not.toHaveProperty('Authorization')
    expect(requests[1]?.init?.method).toBe('PUT')
    expect(new Headers(requests[1]?.init?.headers).get('x-content-sha256')).toBe('a'.repeat(64))
    expect(String(requests[1]?.input)).toContain('/api/media/shared-cloudflare/collection/')
  })

  it('creates valid D1 tables and makes review history immutable', async () => {
    const SQL = await initSqlJs()
    const db = new SQL.Database()
    const migration = await readFile(new URL('../../drizzle/0000_cloudflare_collection.sql', import.meta.url), 'utf8')
    db.run(migration)
    const timestamp = '2026-08-21T00:00:00.000Z'
    db.run('INSERT INTO jlt_collections(id, created_at, updated_at) VALUES (?, ?, ?)', ['collection', timestamp, timestamp])
    db.run(`INSERT INTO jlt_review_events(collection_id, event_id, card_id, reviewed_at, payload, created_at)
      VALUES (?, ?, ?, ?, ?, ?)`, ['collection', 'event', 'card', timestamp, '{}', timestamp])
    expect(() => db.run("UPDATE jlt_review_events SET payload = '{\"changed\":true}' WHERE event_id = 'event'")).toThrow(/immutable/i)
    expect(db.exec('SELECT count(*) AS count FROM jlt_review_events')[0]?.values[0]?.[0]).toBe(1)
    db.close()
  })

  it('keeps D1 requests bounded while preserving mutation result order', async () => {
    const batchSizes: number[] = []
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body)) as { mutations: CloudMutation[] }
      batchSizes.push(request.mutations.length)
      return Response.json(request.mutations.map((mutation) => ({ mutationId: mutation.mutationId, status: 'applied' })))
    }))
    const mutations: CloudMutation[] = Array.from({ length: 12 }, (_, index) => ({
      kind: 'entity', mutationId: `mutation-${index}`, entityType: 'note', entityId: `note-${index}`,
      baseRevision: 0, payload: { id: `note-${index}` }, deleted: false,
    }))
    const results = await new CloudflareSyncTransport().applyMutations('collection', 'device', mutations)
    expect(batchSizes).toEqual([5, 5, 2])
    expect(results.map((result) => result.mutationId)).toEqual(mutations.map((mutation) => mutation.mutationId))
  })
})
