import { beforeEach, describe, expect, it } from 'vitest'
import { applyMediaAvailability, matchMediaFiles } from '../collection/media'
import { reconcileGeneratedCards } from '../collection/generation'
import { cardOperationalStatus } from '../collection/cardState'
import { buildSandboxDocument, templateHasFirstKanaHint } from '../collection/template'
import type { CardRecord, CollectionSnapshot, DeckRecord, NativeReviewRecord, NoteRecord, NoteTypeRecord } from '../collection/types'
import { selectNextCard } from '../domain/cardQueue'
import { importedCardExactness } from '../import/ankiPackage'
import { validateCollectionSnapshot } from '../import/validation'
import { createFullBackup, parseFullBackup } from '../persistence/fullBackup'
import { __resetDatabaseForTests } from '../persistence/db'
import { activateListening, commitCardReview, deleteNote, enterTestMode, getCollectionSnapshot, initializeCollection, leaveTestMode, saveCard, saveMediaAssets, saveNote, saveNoteType, unburySessionCards } from '../persistence/collectionDb'
import { DYNAMIC_LISTENING_DELAY_MS } from '../config'

const deck: DeckRecord = { id: 'deck', name: 'Default', descriptionHtml: '' }

function noteType(): NoteTypeRecord {
  return {
    id: 'nt', name: 'Vocabulary Japanese', kind: 'standard', css: '.card{}', sortFieldOrdinal: 1, source: 'user',
    fields: [
      { id: 'a', name: 'A', ordinal: 0, isSortField: false },
      { id: 'b', name: 'B', ordinal: 1, isSortField: true },
      { id: 'stable', name: 'StableID', ordinal: 2, isSortField: false, unique: true },
      { id: 'target', name: 'Target', ordinal: 3, isSortField: false },
      { id: 'reading', name: 'Reading', ordinal: 4, isSortField: false },
      { id: 'make-reading', name: 'MakeReading', ordinal: 5, isSortField: false },
      { id: 'make-listening', name: 'MakeListening', ordinal: 6, isSortField: false },
      { id: 'make-production', name: 'MakeProduction', ordinal: 7, isSortField: false },
      { id: 'decision', name: 'ListeningDecision', ordinal: 8, isSortField: false },
      { id: 'word', name: 'WordAudioFilename', ordinal: 9, isSortField: false },
      { id: 'listening', name: 'ListeningAudioFilename', ordinal: 10, isSortField: false },
    ],
    templates: [
      { id: 'print', name: 'Print → Sound', ordinal: 0, frontHtml: '{{#MakeReading}}{{Target}}{{/MakeReading}}', backHtml: '{{FrontSide}} [sound:{{WordAudioFilename}}]', learningRole: 'print_to_sound' },
      { id: 'listen', name: 'Listening → Lexeme', ordinal: 1, frontHtml: '{{#MakeListening}}[sound:{{ListeningAudioFilename}}]{{/MakeListening}}', backHtml: '{{Target}} [sound:{{WordAudioFilename}}]', learningRole: 'listening_to_lexeme' },
      { id: 'produce', name: 'Anchored Production', ordinal: 2, frontHtml: '{{#MakeProduction}}{{A}}{{/MakeProduction}}', backHtml: '{{Target}} [sound:{{WordAudioFilename}}]', learningRole: 'anchored_production' },
    ],
  }
}

function note(overrides: Partial<NoteRecord> = {}): NoteRecord {
  return {
    id: 'note', noteTypeId: 'nt', fields: ['cue', 'sort', 'KF1', '日本語', 'にほんご', '1', '1', '1', 'adaptive', 'word.mp3', 'listen.mp3'],
    tags: [], sortField: 'sort', stableId: 'KF1', flags: 0, source: 'user', ...overrides,
  }
}

function cards(type = noteType(), value = note()): CardRecord[] {
  return reconcileGeneratedCards({ notes: [value], noteTypes: [type], decks: [deck], existingCards: [], defaultDeckId: deck.id, now: new Date('2026-08-18T00:00:00Z') })
}

function media(filename: string) {
  const blob = new Blob([new Uint8Array([1])], { type: 'audio/mpeg' })
  return { id: `media:${filename}`, filename, mimeType: 'audio/mpeg', byteSize: 1, sha256: '0'.repeat(64), blob, importedAt: new Date(0).toISOString(), provenance: 'audio_import' as const, bindings: [] }
}

function review(card: CardRecord, value = note()): NativeReviewRecord {
  const state = card.fsrsState!
  return {
    eventId: `event:${card.id}`, cardId: card.id, noteId: value.id, noteTypeId: value.noteTypeId, templateId: card.templateId,
    stableId: value.stableId, learningRole: card.learningRole, presentedAt: '2026-08-18T00:00:00.000Z', answerRevealedAt: '2026-08-18T00:00:01.000Z', gradedAt: '2026-08-18T00:00:02.000Z', responseLatencyMs: 1000,
    rating: 'Good', schedulerStateBefore: state, schedulerStateAfter: state, nextDueAt: state.due, typedResponse: null,
    typedAssessment: { kind: 'not_used', normalizedResponse: '', message: '' }, hintEvents: [], assistedRetrieval: false, promptModality: 'visual_print', source: 'web_live',
  }
}

describe('corrective media and operational state invariants', () => {
  it('blocks only Listening prompt audio; Print and Production answer audio are supplementary', () => {
    const type = noteType(); const value = note()
    const evaluated = applyMediaAvailability({ cards: cards(type, value), notes: [value], noteTypes: [type], assets: [] })
    expect(evaluated.find((card) => card.learningRole === 'print_to_sound')?.missingPromptMedia).toEqual([])
    expect(evaluated.find((card) => card.learningRole === 'anchored_production')?.missingPromptMedia).toEqual([])
    expect(evaluated.find((card) => card.learningRole === 'listening_to_lexeme')?.missingPromptMedia).toEqual(['listen.mp3'])
    expect(evaluated.find((card) => card.learningRole === 'print_to_sound')?.supplementaryMedia).toContain('word.mp3')
  })

  it('unblocks default/imported/user cards without changing underlying scheduling state', () => {
    const type = noteType(); const value = note()
    const listening = { ...cards(type, value).find((card) => card.learningRole === 'listening_to_lexeme')!, state: 'review' as const, dueAt: '2030-08-20T00:00:00.000Z', dueSort: Date.parse('2030-08-20T00:00:00.000Z') }
    listening.fsrsState = { ...listening.fsrsState!, due: listening.dueAt, stability: 19, difficulty: 5, reps: 8, lapses: 2 }
    const blocked = applyMediaAvailability({ cards: [listening], notes: [value], noteTypes: [type], assets: [] })[0]!
    const restored = applyMediaAvailability({ cards: [blocked], notes: [value], noteTypes: [type], assets: [media('LISTEN.mp3')] })[0]!
    expect(cardOperationalStatus(blocked)).toBe('blocked_missing_media')
    expect(cardOperationalStatus(restored)).toBe('active')
    expect(restored.dueAt).toBe(listening.dueAt)
    expect(restored.fsrsState).toEqual(listening.fsrsState)
  })

  it('keeps suspension, burial, dormancy, and media blocking independent', () => {
    const card = { ...cards()[0]!, userSuspended: true, sessionBuried: true, dormantByPedagogy: true, missingPromptMedia: ['x.mp3'] }
    const before = structuredClone(card.fsrsState)
    expect(cardOperationalStatus(card)).toBe('suspended_by_user')
    expect({ ...card, userSuspended: false }.sessionBuried).toBe(true)
    expect(card.fsrsState).toEqual(before)
  })

  it('keeps targeted Listening ahead of hundreds of old cards and interposes an unrelated sibling', () => {
    const now = new Date('2026-08-18T12:15:00Z')
    const base = cards()[0]!
    const backlog = Array.from({ length: 400 }, (_, index) => ({ ...base, id: `old:${index}`, noteId: `n:${index}`, dueSort: index }))
    const target = { ...base, id: 'target', noteId: 'same', targetedInterventionDueAt: now.toISOString(), dueAt: now.toISOString(), dueSort: now.getTime() }
    const first = selectNextCard({ cards: [...backlog, target], notes: [], now, lastNoteId: 'same' })
    expect(first.card?.noteId).not.toBe('same')
    expect(first.pendingTargetCardId).toBe('target')
    expect(selectNextCard({ cards: [...backlog, target], notes: [], now, pendingTargetCardId: 'target' }).card?.id).toBe('target')
  })

  it('does not infer media requirement from deterministic matching', async () => {
    const type = noteType(); const value = note(); const generated = cards(type, value)
    const report = await matchMediaFiles({ files: [{ filename: 'WORD.mp3', bytes: new Uint8Array([1]) }], notes: [value], noteTypes: [type], cards: generated })
    expect(report.exact).toBe(1)
    const print = applyMediaAvailability({ cards: generated, notes: [value], noteTypes: [type], assets: report.assets }).find((card) => card.learningRole === 'print_to_sound')!
    expect(print.promptRequiredMedia).toEqual([])
  })
})

describe('corrective authoring, activation, and history integrity', () => {
  beforeEach(async () => {
    await __resetDatabaseForTests()
    await initializeCollection({ decks: [deck], noteTypes: [], notes: [], cards: [], mediaFilenames: [] }, new Date('2026-08-18T00:00:00Z'))
  })

  async function seed() {
    await saveNoteType(noteType())
    await saveNote(note())
    return getCollectionSnapshot({ includeMedia: true, testOverlay: false })
  }

  it('preserves the durable sort-field identity through field reorder and rejects bad names', async () => {
    await saveNoteType(noteType())
    const type = noteType()
    const moved = [type.fields[1]!, type.fields[0]!, ...type.fields.slice(2)].map((field, ordinal) => ({ ...field, ordinal }))
    await saveNoteType({ ...type, fields: moved, sortFieldOrdinal: 1 })
    const saved = (await getCollectionSnapshot({ testOverlay: false })).noteTypes[0]!
    expect(saved.fields[0]?.id).toBe('b')
    expect(saved.fields[0]?.isSortField).toBe(true)
    expect(saved.sortFieldOrdinal).toBe(0)
    await expect(saveNoteType({ ...saved, fields: saved.fields.map((field, index) => ({ ...field, name: index < 2 ? 'duplicate' : field.name })) })).rejects.toThrow(/unique/)
    await expect(saveNoteType({ ...saved, fields: saved.fields.map((field, index) => ({ ...field, name: index === 0 ? ' ' : field.name })) })).rejects.toThrow(/empty/)
  })

  it('preserves mature card identity/schedule across note edits, template rename/reorder, and CSS edits', async () => {
    let snapshot = await seed()
    const scheduled = snapshot.cards.map((card, index) => ({ ...card, state: 'review' as const, dueAt: `2030-01-0${index + 1}T00:00:00.000Z`, dueSort: Date.parse(`2030-01-0${index + 1}T00:00:00.000Z`), fsrsState: { ...card.fsrsState!, due: `2030-01-0${index + 1}T00:00:00.000Z`, stability: index + 5, difficulty: 5, reps: 4 } }))
    for (const card of scheduled) await saveCard(card)
    await saveNote({ ...snapshot.notes[0]!, fields: snapshot.notes[0]!.fields.map((field, index) => index === 3 ? '日本語編集' : field) })
    const type = snapshot.noteTypes[0]!
    const reordered = [...type.templates].reverse().map((template, ordinal) => ({ ...template, ordinal, name: `${template.name} renamed` }))
    await saveNoteType({ ...type, css: '.card{color:plum}', templates: reordered })
    snapshot = await getCollectionSnapshot({ testOverlay: false })
    for (const before of scheduled) {
      const after = snapshot.cards.find((card) => card.id === before.id)!
      expect(after.dueAt).toBe(before.dueAt)
      expect(after.fsrsState?.stability).toBe(before.fsrsState?.stability)
    }
  })

  it('suspend/unsuspend and bury/unbury preserve schedule, memory, and history', async () => {
    let snapshot = await seed(); const card = snapshot.cards[0]!
    const mature = { ...card, state: 'review' as const, dueAt: '2030-08-20T00:00:00.000Z', dueSort: Date.parse('2030-08-20T00:00:00.000Z'), fsrsState: { ...card.fsrsState!, due: '2030-08-20T00:00:00.000Z', stability: 12, difficulty: 6, reps: 9, lapses: 1 } }
    await saveCard(mature); await saveCard({ ...mature, userSuspended: true }); await saveCard({ ...mature, userSuspended: false })
    await saveCard({ ...mature, sessionBuried: true }); await unburySessionCards('persistent')
    snapshot = await getCollectionSnapshot({ testOverlay: false })
    const after = snapshot.cards.find((value) => value.id === mature.id)!
    expect(after.dueAt).toBe(mature.dueAt)
    expect(after.fsrsState).toEqual(mature.fsrsState)
    expect(snapshot.reviewEvents).toEqual([])
  })

  it('makes active/mature Listening activation a no-op and respects manual suspension', async () => {
    const snapshot = await seed(); const listening = snapshot.cards.find((card) => card.learningRole === 'listening_to_lexeme')!
    const mature = { ...listening, state: 'review' as const, dueAt: '2031-01-01T00:00:00.000Z', dueSort: Date.parse('2031-01-01T00:00:00.000Z'), fsrsState: { ...listening.fsrsState!, due: '2031-01-01T00:00:00.000Z', stability: 30, difficulty: 4, reps: 20 } }
    await saveCard(mature)
    expect((await activateListening('note', new Date('2026-08-18T12:00:00Z'), 'live')).status).toBe('already_active')
    expect((await getCollectionSnapshot({ testOverlay: false })).cards.find((card) => card.id === mature.id)).toEqual(mature)
    await saveCard({ ...mature, userSuspended: true })
    expect((await activateListening('note', new Date('2026-08-18T12:00:00Z'), 'live')).status).toBe('manually_suspended')
  })

  it('activates dormant Listening at +15m and retains that target while media-blocked/unblocked', async () => {
    let snapshot = await seed(); const listening = snapshot.cards.find((card) => card.learningRole === 'listening_to_lexeme')!
    await saveCard({ ...listening, dormantByPedagogy: true })
    const now = new Date('2026-08-18T12:00:00Z')
    const result = await activateListening('note', now, 'live')
    expect(result.status).toBe('waiting_for_audio')
    expect(Date.parse(result.card.targetedInterventionDueAt!) - now.getTime()).toBe(DYNAMIC_LISTENING_DELAY_MS)
    await saveMediaAssets([media('listen.mp3')])
    snapshot = await getCollectionSnapshot({ includeMedia: true, testOverlay: false })
    const after = snapshot.cards.find((card) => card.id === listening.id)!
    expect(after.targetedInterventionDueAt).toBe(result.card.targetedInterventionDueAt)
    expect(after.missingPromptMedia).toEqual([])
  })

  it('keeps manual due and FSRS due coherent', async () => {
    const snapshot = await seed(); const card = snapshot.cards[0]!; const due = '2035-01-01T00:00:00.000Z'
    await saveCard({ ...card, dueAt: due, dueSort: Date.parse(due), manualDueOverrideAt: '2026-08-18T00:00:00.000Z' })
    const after = (await getCollectionSnapshot({ testOverlay: false })).cards.find((value) => value.id === card.id)!
    expect(after.fsrsState?.due).toBe(due)
    expect((await validateCollectionSnapshot(await getCollectionSnapshot({ includeMedia: true, testOverlay: false }))).errors).toEqual([])
  })

  it('archives reviewed notes and templates so backups retain valid historical references', async () => {
    let snapshot = await seed(); const reviewed = snapshot.cards[0]!
    await commitCardReview(reviewed, reviewed, review(reviewed), 'live')
    await deleteNote('note')
    snapshot = await getCollectionSnapshot({ includeMedia: true, testOverlay: false })
    expect(snapshot.notes.find((value) => value.id === 'note')?.archivedAt).toBeTruthy()
    expect((await validateCollectionSnapshot(snapshot)).errors).toEqual([])
    let restored = await parseFullBackup(new Uint8Array(await (await createFullBackup(snapshot)).arrayBuffer()))
    expect(restored.report.kind).toBe('jlt_full_backup')
    expect(restored.report.canCommit).toBe(true)
    expect(restored.snapshot.reviewEvents).toHaveLength(1)
    expect(restored.snapshot.notes.filter((value) => !value.archivedAt)).toHaveLength(0)

    await __resetDatabaseForTests(); await initializeCollection({ decks: [deck], noteTypes: [], notes: [], cards: [], mediaFilenames: [] })
    snapshot = await seed(); const second = snapshot.cards[1]!
    await commitCardReview(second, second, review(second), 'live')
    const type = snapshot.noteTypes[0]!
    await saveNoteType({ ...type, templates: type.templates.filter((template) => template.id !== second.templateId) }, true)
    snapshot = await getCollectionSnapshot({ includeMedia: true, testOverlay: false })
    restored = await parseFullBackup(new Uint8Array(await (await createFullBackup(snapshot)).arrayBuffer()))
    expect(restored.report.canCommit).toBe(true)
    expect(restored.snapshot.cards.find((card) => card.id === second.id)?.archivedAt).toBeTruthy()
  })

  it('isolates test reviews and activation from persistent cards/history byte-for-byte', async () => {
    await saveNoteType(noteType())
    const dormantNote = note(); dormantNote.fields[6] = ''
    await saveNote(dormantNote)
    const persistent = await getCollectionSnapshot({ testOverlay: false }); const before = structuredClone(persistent.cards)
    await enterTestMode()
    const test = await getCollectionSnapshot({ testOverlay: true }); const card = test.cards[0]!
    const changed = { ...card, dueAt: '2040-01-01T00:00:00.000Z', dueSort: Date.parse('2040-01-01T00:00:00.000Z'), fsrsState: { ...card.fsrsState!, due: '2040-01-01T00:00:00.000Z' } }
    const event = { ...review(card), source: 'web_test' as const }
    await commitCardReview(card, changed, event, 'test')
    await activateListening('note', new Date('2026-08-18T12:00:00Z'), 'test')
    expect((await getCollectionSnapshot({ testOverlay: false })).cards).toEqual(before)
    expect((await getCollectionSnapshot({ testOverlay: false })).activations).toEqual([])
    await leaveTestMode()
    expect((await getCollectionSnapshot({ testOverlay: false })).cards).toEqual(before)
  })
})

describe('validation and sandbox hardening', () => {
  it('rejects malformed FSRS values and due mismatches', async () => {
    const type = noteType(); const value = note(); const generated = cards(type, value)
    const bad = { ...generated[0]!, dueAt: '2030-01-01T00:00:00.000Z', dueSort: Date.parse('2030-01-01T00:00:00.000Z'), fsrsState: { ...generated[0]!.fsrsState!, due: '2029-01-01T00:00:00.000Z', stability: Number.NaN, difficulty: 11, reps: -1 } }
    const snapshot = { metadata: { id: 'collection' as const, schemaVersion: 3, collectionId: 'x', createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString() }, settings: { id: 'settings' as const, requestedRetention: .9, typingEnabled: true, productionFuzzEnabled: true, mediaNamingRules: [], installationMode: 'unmigrated' as const, installationReason: 'test', updatedAt: new Date(0).toISOString() }, decks: [deck], noteTypes: [type], notes: [value], cards: [bad], reviewEvents: [], activations: [], migrations: [], media: [] } satisfies CollectionSnapshot
    expect((await validateCollectionSnapshot(snapshot)).errors.some((error) => error.includes('invalid FSRS'))).toBe(true)
  })

  it('requires complete finite mature FSRS imports for exactness', () => {
    const card = cards()[0]!
    const mature: CardRecord = { ...card, state: 'review', importedScheduling: { cardType: 2, queue: 2, due: 10, intervalDays: 10, easeFactorPermille: 2500, repetitions: 3, lapses: 1, remainingSteps: 0, originalDue: 0, rawData: '', memoryState: { stability: 10, difficulty: 5 }, desiredRetention: .9, lastReviewTimeSeconds: 1_700_000_000 } }
    const configured: DeckRecord = { ...deck, importedConfig: { desiredRetention: .9, fsrsParameters: Array(21).fill(.2) } }
    expect(importedCardExactness(mature, configured, new Date('2026-08-18T00:00:00Z')).exact).toBe(true)
    expect(importedCardExactness({ ...mature, importedScheduling: { ...mature.importedScheduling!, memoryState: { stability: -1, difficulty: 20 } } }, configured).exact).toBe(false)
    expect(importedCardExactness(mature, { ...configured, importedConfig: { desiredRetention: .9, fsrsParameters: [1, Number.NaN] } }).exact).toBe(false)
  })

  it('uses one first-kana control and parent-mediated HTTPS links without popup sandbox rights', () => {
    const withHint = { ...noteType().templates[0]!, frontHtml: '<button id="reading-hint-button">Kana</button>' }
    expect(templateHasFirstKanaHint(withHint)).toBe(true)
    expect(templateHasFirstKanaHint(noteType().templates[0]!)).toBe(false)
    const sandbox = buildSandboxDocument({ html: '<a href="https://example.com">open</a>', css: '', bridgeToken: 'x', mediaPayloads: new Map() })
    expect(sandbox).toContain("send('external-link'")
    expect(sandbox).not.toContain('allow-popups')
    expect(sandbox).toContain("connect-src 'none'")
  })
})
