import { beforeEach, describe, expect, it } from 'vitest'
import type { CardRecord, CollectionReviewRecord, DeckRecord, MediaAssetRecord, NativeReviewRecord, NoteRecord, NoteTypeRecord } from '../collection/types'
import type { CloudBootstrap, CloudChange, CloudCollectionInfo, CloudEntity, CloudMutation, CloudMutationResult, CloudSyncTransport } from '../cloud/types'
import { CloudBootstrapDeferredError, synchronizeCollection } from '../cloud/syncEngine'
import { mediaStoragePath } from '../cloud/codec'
import { sha256 } from '../collection/ids'
import { __resetDatabaseForTests } from '../persistence/db'
import { commitCardReview, enterTestMode, getCollectionSnapshot, initializeCollection, replaceCanonicalCollectionSnapshot, saveMediaAssets, saveNote, saveNoteType } from '../persistence/collectionDb'
import { listOutbox, listSyncConflicts } from '../persistence/syncDb'

const deck: DeckRecord = { id: 'deck', name: 'Default', descriptionHtml: '' }

function noteType(): NoteTypeRecord {
  return {
    id: 'type', name: 'Vocabulary', kind: 'standard', css: '.card{}', sortFieldOrdinal: 0, source: 'user',
    fields: [
      { id: 'stable', name: 'StableID', ordinal: 0, isSortField: true, unique: true },
      { id: 'target', name: 'Target', ordinal: 1, isSortField: false },
    ],
    templates: [{ id: 'print', name: 'Print → Sound', ordinal: 0, frontHtml: '{{Target}}', backHtml: '{{FrontSide}}', learningRole: 'print_to_sound' }],
  }
}

function note(): NoteRecord {
  return { id: 'note', noteTypeId: 'type', fields: ['KF1', '日本語'], tags: [], sortField: 'KF1', stableId: 'KF1', flags: 0, source: 'user' }
}

function review(before: CardRecord, after: CardRecord): NativeReviewRecord {
  return {
    eventId: crypto.randomUUID(), cardId: before.id, noteId: before.noteId, noteTypeId: 'type', templateId: before.templateId,
    stableId: 'KF1', learningRole: before.learningRole, presentedAt: '2026-08-19T10:00:00.000Z', answerRevealedAt: '2026-08-19T10:00:01.000Z', gradedAt: '2026-08-19T10:00:02.000Z', responseLatencyMs: 1000,
    rating: 'Good', schedulerStateBefore: before.fsrsState!, schedulerStateAfter: after.fsrsState!, nextDueAt: after.dueAt,
    typedResponse: null, typedAssessment: { kind: 'not_used', normalizedResponse: '', message: '' }, hintEvents: [], assistedRetrieval: false,
    promptModality: 'visual_print', source: 'web_live',
  }
}

class MemoryTransport implements CloudSyncTransport {
  readonly userId = '00000000-0000-4000-8000-000000000001'
  collection: CloudCollectionInfo | null = null
  entities = new Map<string, CloudEntity>()
  reviews = new Map<string, CollectionReviewRecord>()
  changes: CloudChange[] = []
  receipts = new Map<string, CloudMutationResult>()
  media = new Map<string, Blob>()
  failNext = false
  reviewBatchCount = 0
  downloadCalls = 0
  failDownloadAt: number | undefined
  bootstrapCalls = 0

  async getCollectionInfo(): Promise<CloudCollectionInfo | null> {
    return this.collection
  }

  async getBootstrap(): Promise<CloudBootstrap> {
    this.bootstrapCalls += 1
    return { collection: this.collection, cursor: this.changes.at(-1)?.sequence ?? 0, entities: [...this.entities.values()], reviews: [...this.reviews.values()] }
  }

  async ensureCollection(collectionId: string): Promise<CloudCollectionInfo> {
    this.collection ??= { id: collectionId, bootstrapComplete: false, generation: 1, updatedAt: new Date().toISOString() }
    return this.collection
  }

  private change(value: Omit<CloudChange, 'sequence' | 'createdAt'>): number {
    const sequence = this.changes.length + 1
    this.changes.push({ ...value, sequence, createdAt: new Date().toISOString() })
    return sequence
  }

  async applyMutations(_collectionId: string, _deviceId: string, mutations: CloudMutation[]): Promise<CloudMutationResult[]> {
    if (this.failNext) { this.failNext = false; throw new Error('Simulated connection loss') }
    return mutations.map((mutation) => {
      const prior = this.receipts.get(mutation.mutationId)
      if (prior) return prior.status === 'applied' ? { ...prior, status: 'duplicate' as const } : prior
      let result: CloudMutationResult
      if (mutation.kind === 'history') {
        for (const event of mutation.events) {
          if (this.reviews.has(event.eventId)) continue
          this.reviews.set(event.eventId, event)
          this.change({ changeType: 'review', entityId: event.eventId, payload: event as unknown as CloudChange['payload'], deleted: false })
        }
        result = { mutationId: mutation.mutationId, status: 'applied', sequence: this.changes.length }
      } else {
        const type = mutation.kind === 'entity' ? mutation.entityType : 'card'
        const id = mutation.kind === 'entity' ? mutation.entityId : mutation.cardId
        const key = `${type}:${id}`
        const current = this.entities.get(key)
        if ((current?.revision ?? 0) !== mutation.baseRevision) {
          result = { mutationId: mutation.mutationId, status: 'conflict', message: 'CAS conflict', ...(current ? { serverEntity: current } : {}) }
        } else {
          if (mutation.kind === 'review_batch') {
            this.reviewBatchCount += 1
            for (const event of mutation.events) {
              this.reviews.set(event.eventId, event)
              this.change({ changeType: 'review', entityId: event.eventId, payload: event as unknown as CloudChange['payload'], deleted: false })
            }
          }
          const revision = (current?.revision ?? 0) + 1
          const payload = mutation.kind === 'entity' ? mutation.payload : mutation.finalCard
          const deleted = mutation.kind === 'entity' ? mutation.deleted : false
          const entity: CloudEntity = { entityType: type, entityId: id, revision, payload, deleted, updatedAt: new Date().toISOString() }
          this.entities.set(key, entity)
          const sequence = this.change({ changeType: 'entity', entityType: type, entityId: id, revision, payload, deleted })
          result = { mutationId: mutation.mutationId, status: 'applied', sequence, revision }
        }
      }
      this.receipts.set(mutation.mutationId, result)
      return result
    })
  }

  async pullChanges(_collectionId: string, afterSequence: number): Promise<CloudChange[]> {
    return this.changes.filter((change) => change.sequence > afterSequence)
  }

  async finalizeBootstrap(): Promise<void> {
    if (!this.collection) throw new Error('Missing collection')
    this.collection = { ...this.collection, bootstrapComplete: true, updatedAt: new Date().toISOString() }
  }

  async uploadMedia(_collectionId: string, asset: MediaAssetRecord): Promise<string> {
    const path = mediaStoragePath(this.userId, _collectionId, asset)
    this.media.set(path, asset.blob)
    return path
  }

  async downloadMedia(storagePath: string): Promise<Blob> {
    this.downloadCalls += 1
    if (this.downloadCalls === this.failDownloadAt) throw new Error('Simulated media download interruption')
    const blob = this.media.get(storagePath)
    if (!blob) throw new Error('Missing private media')
    return blob
  }
}

async function initializeLive(): Promise<void> {
  await initializeCollection({ decks: [deck], noteTypes: [], notes: [], cards: [], mediaFilenames: [] }, new Date('2026-08-19T00:00:00Z'))
  const snapshot = await getCollectionSnapshot({ testOverlay: false })
  await replaceCanonicalCollectionSnapshot({
    ...snapshot,
    settings: { ...snapshot.settings, installationMode: 'live', installationReason: 'Exact APKG migration passed.' },
    metadata: {
      ...snapshot.metadata,
      sourcePackage: { filename: 'acceptance.apkg', packageVersion: 'modern-21b', importedAt: '2026-08-19T00:00:00.000Z', schedulingFidelity: 'exact' },
    },
  })
}

describe('private cloud synchronization', () => {
  beforeEach(async () => {
    await __resetDatabaseForTests()
    await initializeLive()
  })

  it('bootstraps idempotently, uploads private media, and restores a fresh device', async () => {
    const transport = new MemoryTransport()
    await saveNoteType(noteType())
    await saveNote(note())
    const mediaAssets = await Promise.all(Array.from({ length: 7 }, async (_, index) => {
      const bytes = new Uint8Array([1, 2, 3, index])
      const digest = await sha256(bytes)
      return {
        id: `media:${digest}`, filename: `private-${index}.mp3`, mimeType: 'audio/mpeg', byteSize: bytes.length, sha256: digest,
        blob: new Blob([bytes], { type: 'audio/mpeg' }), importedAt: new Date().toISOString(), provenance: 'audio_import' as const, bindings: [],
      }
    }))
    await saveMediaAssets(mediaAssets)
    const first = await synchronizeCollection(transport)
    expect(first.conflicts).toBe(0)
    expect(transport.collection?.bootstrapComplete).toBe(true)
    expect(transport.entities.size).toBeGreaterThan(4)
    expect(transport.media.size).toBe(7)
    const bootstrapCalls = transport.bootstrapCalls
    expect((await synchronizeCollection(transport)).uploaded).toBe(0)
    expect(transport.bootstrapCalls).toBe(bootstrapCalls)

    const canonicalId = (await getCollectionSnapshot({ testOverlay: false })).metadata.collectionId
    await __resetDatabaseForTests()
    await initializeCollection({ decks: [{ id: 'temporary', name: 'Temporary', descriptionHtml: '' }], noteTypes: [], notes: [], cards: [], mediaFilenames: [] })
    transport.failDownloadAt = 7
    await expect(synchronizeCollection(transport)).rejects.toThrow('Simulated media download interruption')
    const callsAfterInterruption = transport.downloadCalls
    transport.failDownloadAt = undefined
    const fresh = await synchronizeCollection(transport)
    const installed = await getCollectionSnapshot({ includeMedia: true, testOverlay: false })
    expect(fresh.uploaded).toBe(0)
    expect(transport.downloadCalls - callsAfterInterruption).toBe(1)
    expect(installed.metadata.collectionId).toBe(canonicalId)
    expect(installed.notes[0]?.id).toBe('note')
    expect(installed.media).toHaveLength(7)
    expect(new Uint8Array(await installed.media[0]!.blob.arrayBuffer())).toHaveLength(4)
  })

  it('does not create a cloud collection from an unmigrated starter database', async () => {
    await __resetDatabaseForTests()
    await initializeCollection({ decks: [deck], noteTypes: [], notes: [], cards: [], mediaFilenames: [] })
    const transport = new MemoryTransport()
    await expect(synchronizeCollection(transport)).rejects.toBeInstanceOf(CloudBootstrapDeferredError)
    expect(transport.collection).toBeNull()
    expect(await listOutbox()).toHaveLength(0)
  })

  it('resumes an unfinished first-device upload from a newly validated device', async () => {
    const transport = new MemoryTransport()
    transport.collection = {
      id: '30000000-0000-4000-8000-000000000003',
      bootstrapComplete: false,
      generation: 1,
      updatedAt: '2026-08-19T00:00:00.000Z',
    }
    const before = await getCollectionSnapshot({ testOverlay: false })
    expect(before.metadata.collectionId).not.toBe(transport.collection.id)

    const completed = await synchronizeCollection(transport)
    const after = await getCollectionSnapshot({ testOverlay: false })
    expect(completed.conflicts).toBe(0)
    expect(transport.collection.bootstrapComplete).toBe(true)
    expect(after.metadata.collectionId).toBe(transport.collection.id)
    expect(transport.entities.get('metadata:collection')?.payload.collectionId).toBe(transport.collection.id)
  })

  it('keeps an offline outbox durable and commits a review with its card revision atomically', async () => {
    const transport = new MemoryTransport()
    await saveNoteType(noteType())
    await saveNote(note())
    await synchronizeCollection(transport)
    const snapshot = await getCollectionSnapshot({ testOverlay: false })
    const before = snapshot.cards[0]!
    const dueAt = '2026-08-20T10:00:00.000Z'
    const after = { ...before, state: 'review' as const, dueAt, dueSort: Date.parse(dueAt), fsrsState: { ...before.fsrsState!, state: 2, due: dueAt, reps: 1 } }
    const event = review(before, after)
    await commitCardReview(before, after, event, 'live')

    transport.failNext = true
    await expect(synchronizeCollection(transport)).rejects.toThrow('Simulated connection loss')
    expect(await listOutbox()).not.toHaveLength(0)
    const completed = await synchronizeCollection(transport)
    expect(completed.conflicts).toBe(0)
    expect(transport.reviewBatchCount).toBe(1)
    expect(transport.reviews.has(event.eventId)).toBe(true)
    expect(await listOutbox()).toHaveLength(0)
    expect(transport.entities.get(`card:${before.id}`)?.payload.dueAt).toBe(dueAt)

    const damaged = await getCollectionSnapshot({ includeMedia: true, testOverlay: false })
    await replaceCanonicalCollectionSnapshot({ ...damaged, reviewEvents: [] })
    await synchronizeCollection(transport)
    expect((await getCollectionSnapshot({ testOverlay: false })).reviewEvents.some((candidate) => candidate.eventId === event.eventId)).toBe(true)
  })

  it('quarantines then rebases a concurrent same-card review without dropping the local event', async () => {
    const transport = new MemoryTransport()
    await saveNoteType(noteType())
    await saveNote(note())
    await synchronizeCollection(transport)
    const snapshot = await getCollectionSnapshot({ testOverlay: false })
    const before = snapshot.cards[0]!
    const key = `card:${before.id}`
    const remote = transport.entities.get(key)!
    transport.entities.set(key, { ...remote, revision: remote.revision + 1, payload: { ...remote.payload, dueAt: '2030-01-01T00:00:00.000Z' } })
    const dueAt = '2026-08-21T10:00:00.000Z'
    const after = { ...before, state: 'review' as const, dueAt, dueSort: Date.parse(dueAt), fsrsState: { ...before.fsrsState!, state: 2, due: dueAt, reps: 1 } }
    const localEvent = review(before, after)
    await commitCardReview(before, after, localEvent, 'live')
    const result = await synchronizeCollection(transport)
    expect(result.conflicts).toBe(0)
    expect(await listSyncConflicts()).toHaveLength(0)
    expect(transport.reviews.has(localEvent.eventId)).toBe(true)
    expect(transport.entities.get(key)?.revision).toBe(remote.revision + 2)
    expect((await getCollectionSnapshot({ testOverlay: false })).cards[0]?.dueAt).toBe(transport.entities.get(key)?.payload.dueAt)
  })

  it('rebases an ordinary entity edit on the latest server revision without dropping the local edit', async () => {
    const transport = new MemoryTransport()
    await saveNoteType(noteType())
    await saveNote(note())
    await synchronizeCollection(transport)
    const key = 'note:note'
    const remote = transport.entities.get(key)!
    transport.entities.set(key, { ...remote, revision: remote.revision + 1, payload: { ...remote.payload, sortField: 'remote edit' } })
    await saveNote({ ...note(), fields: ['KF1', 'ローカル'], sortField: 'KF1' })

    const result = await synchronizeCollection(transport)
    expect(result.conflicts).toBe(0)
    expect(await listSyncConflicts()).toHaveLength(0)
    expect(transport.entities.get(key)?.revision).toBe(remote.revision + 2)
    expect((transport.entities.get(key)?.payload.fields as unknown[])[1]).toBe('ローカル')
  })

  it('never uploads disposable Test-mode scheduling', async () => {
    const transport = new MemoryTransport()
    await enterTestMode()
    await expect(synchronizeCollection(transport)).rejects.toThrow('Test mode')
    expect(transport.collection).toBeNull()
    expect(transport.reviews.size).toBe(0)
  })
})
