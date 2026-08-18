import { beforeEach, describe, expect, it } from 'vitest'
import { matchMediaFiles } from '../collection/media'
import type { DeckRecord, NoteRecord, NoteTypeRecord } from '../collection/types'
import { DYNAMIC_LISTENING_DELAY_MS } from '../config'
import { __resetDatabaseForTests } from '../persistence/db'
import {
  activateListening,
  enterTestMode,
  getCollectionSnapshot,
  initializeCollection,
  leaveTestMode,
  saveCard,
  saveMediaAssets,
  saveNote,
  saveNoteType,
} from '../persistence/collectionDb'

const deck: DeckRecord = { id: 'deck', name: 'Default', descriptionHtml: '' }

function vocabularyType(): NoteTypeRecord {
  return {
    id: 'nt-user', name: 'Arbitrary vocabulary', kind: 'standard', css: '.card { color: plum; }', sortFieldOrdinal: 0, source: 'user',
    fields: [
      { id: 'f-stable', name: 'StableID', ordinal: 0, isSortField: true, unique: true },
      { id: 'f-target', name: 'Target', ordinal: 1, isSortField: false },
      { id: 'f-make-listening', name: 'MakeListening', ordinal: 2, isSortField: false },
      { id: 'f-decision', name: 'ListeningDecision', ordinal: 3, isSortField: false },
      { id: 'f-listening-audio', name: 'ListeningAudioFilename', ordinal: 4, isSortField: false },
      { id: 'f-word-audio', name: 'WordAudioFilename', ordinal: 5, isSortField: false },
    ],
    templates: [
      { id: 'tpl-print', name: 'Print → Sound', ordinal: 0, frontHtml: '<b>{{Target}}</b>', backHtml: '{{FrontSide}}', learningRole: 'print_to_sound' },
      { id: 'tpl-listening', name: 'Listening → Lexeme', ordinal: 1, frontHtml: '{{#MakeListening}}[sound:{{ListeningAudioFilename}}]{{/MakeListening}}', backHtml: '{{Target}}', learningRole: 'listening_to_lexeme' },
    ],
  }
}

function note(): NoteRecord {
  return { id: 'note-user', noteTypeId: 'nt-user', fields: ['KF00002', '<i>食べる</i>', '', 'adaptive', 'kf00002_listening.mp3', 'kf00002_word.mp3'], tags: ['verb'], sortField: 'KF00002', stableId: 'KF00002', flags: 0, source: 'user' }
}

describe('collection authoring and intervention persistence', () => {
  beforeEach(async () => {
    await __resetDatabaseForTests()
    await initializeCollection({ decks: [deck], noteTypes: [], notes: [], cards: [], mediaFilenames: [] }, new Date('2026-08-18T00:00:00Z'))
  })

  it('creates arbitrary note types/notes/cards and reconciles templates without resetting schedules or duplicating cards', async () => {
    const type = vocabularyType()
    await saveNoteType(type)
    await saveNote(note())
    let snapshot = await getCollectionSnapshot({ includeMedia: true, testOverlay: false })
    expect(snapshot.noteTypes[0]?.fields.map((field) => field.name)).toContain('ListeningDecision')
    expect(snapshot.notes[0]?.fields[1]).toBe('<i>食べる</i>')
    expect(snapshot.cards).toHaveLength(1)
    const print = { ...snapshot.cards[0]!, state: 'review' as const, dueAt: '2030-01-01T00:00:00.000Z', dueSort: Date.parse('2030-01-01T00:00:00.000Z') }
    await saveCard(print)
    await saveNote({ ...snapshot.notes[0]!, fields: snapshot.notes[0]!.fields.map((value, index) => index === 1 ? '<u>食べます</u>' : value) })

    const production = { id: 'tpl-production', name: 'Anchored Production', ordinal: 2, frontHtml: '{{Target}}', backHtml: '{{Target}}', learningRole: 'anchored_production' as const }
    await saveNoteType({ ...type, css: '.card { color: lichen; }', templates: [...type.templates, production] })
    await saveNoteType({ ...type, css: '.card { color: lichen; }', templates: [...type.templates, production] })
    snapshot = await getCollectionSnapshot({ includeMedia: true, testOverlay: false })
    expect(snapshot.cards).toHaveLength(2)
    expect(snapshot.cards.find((card) => card.templateId === 'tpl-print')?.dueAt).toBe(print.dueAt)
    expect(snapshot.noteTypes[0]?.css).toContain('lichen')

    const reordered = [type.fields[1]!, type.fields[0]!, ...type.fields.slice(2)].map((field, ordinal) => ({ ...field, ordinal, isSortField: field.id === 'f-stable' }))
    await saveNoteType({ ...type, fields: reordered, sortFieldOrdinal: 1 }, true)
    snapshot = await getCollectionSnapshot({ includeMedia: true, testOverlay: false })
    expect(snapshot.notes[0]?.fields[0]).toContain('食べます')
    expect(snapshot.notes[0]?.fields[1]).toBe('KF00002')
    expect(snapshot.cards.filter((card) => !card.archivedAt)).toHaveLength(1)

    const card = snapshot.cards.find((value) => !value.archivedAt)!
    await saveCard({ ...card, userSuspended: true })
    expect((await getCollectionSnapshot({ testOverlay: false })).cards[0]?.userSuspended).toBe(true)
    await saveCard({ ...card, userSuspended: false })
    expect((await getCollectionSnapshot({ testOverlay: false })).cards[0]?.userSuspended).toBe(false)
  })

  it('schedules adaptive listening at +15 minutes, blocks for missing audio, and unblocks on upload without touching siblings', async () => {
    const type = vocabularyType()
    await saveNoteType(type)
    await saveNote(note())
    const before = await getCollectionSnapshot({ includeMedia: true, testOverlay: false })
    const printBefore = before.cards.find((card) => card.learningRole === 'print_to_sound')!
    const now = new Date('2026-08-18T12:00:00Z')
    const first = await activateListening('note-user', now, 'live')
    const second = await activateListening('note-user', new Date(now.getTime() + 1_000), 'live')
    expect(first.status).toBe('waiting_for_audio')
    expect(second.status).toBe('already_active')
    expect(Date.parse(first.card.dueAt) - now.getTime()).toBe(DYNAMIC_LISTENING_DELAY_MS)
    expect(first.card.missingPromptMedia).toEqual(['kf00002_listening.mp3'])

    const snapshot = await getCollectionSnapshot({ includeMedia: true, testOverlay: false })
    const report = await matchMediaFiles({ files: [{ filename: 'KF00002_LISTENING.mp3', bytes: new TextEncoder().encode('audio') }], notes: snapshot.notes, noteTypes: snapshot.noteTypes, cards: snapshot.cards, namingRules: snapshot.settings.mediaNamingRules, now })
    await saveMediaAssets(report.assets)
    const after = await getCollectionSnapshot({ includeMedia: true, testOverlay: false })
    expect(after.cards.find((card) => card.learningRole === 'listening_to_lexeme')?.missingPromptMedia).toEqual([])
    expect(after.cards.find((card) => card.learningRole === 'print_to_sound')?.fsrsState).toEqual(printBefore.fsrsState)
  })

  it('keeps disposable test cards out of the persistent collection', async () => {
    const type = vocabularyType()
    await saveNoteType(type)
    await saveNote(note())
    await enterTestMode()
    await activateListening('note-user', new Date('2026-08-18T12:00:00Z'), 'test')
    expect((await getCollectionSnapshot({ testOverlay: true })).cards.some((card) => card.learningRole === 'listening_to_lexeme')).toBe(true)
    expect((await getCollectionSnapshot({ testOverlay: false })).cards.some((card) => card.learningRole === 'listening_to_lexeme')).toBe(false)
    await leaveTestMode()
    const after = await getCollectionSnapshot({ testOverlay: false })
    expect(after.settings.installationMode).toBe('unmigrated')
    expect(after.settings.installationReason).toBe('Default content is installed; personal scheduling remains unmigrated.')
  })
})
