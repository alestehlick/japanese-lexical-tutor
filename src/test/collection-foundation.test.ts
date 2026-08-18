/// <reference types="node" />

import { init as initZstd, compress } from '@bokuweb/zstd-wasm'
import { unzipSync, zipSync } from 'fflate'
import initSqlJs from 'sql.js'
import { describe, expect, it } from 'vitest'
import { reconcileGeneratedCards } from '../collection/generation'
import { applyMediaAvailability, matchMediaFiles } from '../collection/media'
import { buildSandboxDocument, renderAnkiTemplate } from '../collection/template'
import type { CardRecord, DeckRecord, NoteRecord, NoteTypeRecord } from '../collection/types'
import { selectNextCard } from '../domain/cardQueue'
import { decodeAnkiPackage } from '../import/ankiPackage'
import { createFullBackup, parseFullBackup } from '../persistence/fullBackup'

const encoder = new TextEncoder()

function varint(value: number): Uint8Array {
  const bytes: number[] = []
  let remaining = BigInt(value)
  do {
    let byte = Number(remaining & 0x7fn)
    remaining >>= 7n
    if (remaining) byte |= 0x80
    bytes.push(byte)
  } while (remaining)
  return new Uint8Array(bytes)
}

function concat(...values: Uint8Array[]): Uint8Array {
  const result = new Uint8Array(values.reduce((sum, value) => sum + value.length, 0))
  let offset = 0
  for (const value of values) { result.set(value, offset); offset += value.length }
  return result
}

function pVarint(field: number, value: number): Uint8Array {
  return concat(varint(field << 3), varint(value))
}

function pBytes(field: number, value: Uint8Array): Uint8Array {
  return concat(varint((field << 3) | 2), varint(value.length), value)
}

function pString(field: number, value: string): Uint8Array {
  return pBytes(field, encoder.encode(value))
}

function pFloat(field: number, value: number): Uint8Array {
  const bytes = new Uint8Array(4)
  new DataView(bytes.buffer).setFloat32(0, value, true)
  return concat(varint((field << 3) | 5), bytes)
}

function packedFloats(field: number, values: number[]): Uint8Array {
  const bytes = new Uint8Array(values.length * 4)
  const view = new DataView(bytes.buffer)
  values.forEach((value, index) => view.setFloat32(index * 4, value, true))
  return pBytes(field, bytes)
}

async function legacyPackage(): Promise<Uint8Array> {
  const SQL = await initSqlJs()
  const db = new SQL.Database()
  const model = { 10: { id: 10, name: 'Basic audio', type: 0, sortf: 0, css: '.card{}', flds: [{ name: 'Front', ord: 0 }, { name: 'Audio', ord: 1 }], tmpls: [{ name: 'Card 1', ord: 0, qfmt: '{{Front}} [sound:{{Audio}}]', afmt: '{{FrontSide}}' }] } }
  db.run('create table col (crt integer, models text, decks text, dconf text)')
  db.run('create table notes (id integer, guid text, mid integer, mod integer, usn integer, tags text, flds text, sfld text, csum integer, flags integer, data text)')
  db.run('create table cards (id integer, nid integer, did integer, ord integer, mod integer, usn integer, type integer, queue integer, due integer, ivl integer, factor integer, reps integer, lapses integer, left integer, odue integer, odid integer, flags integer, data text)')
  db.run('create table revlog (id integer, cid integer, ease integer, ivl integer, lastIvl integer, factor integer, time integer, type integer)')
  db.run('insert into col values (?, ?, ?, ?)', [1_700_000_000, JSON.stringify(model), JSON.stringify({ 1: { id: 1, name: 'Default', desc: '<b>Deck</b>', mod: 1, usn: 0 } }), '{}'])
  db.run('insert into notes values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [100, 'guid', 10, 1, 0, ' tag ', `日本語\x1fclip.mp3`, '日本語', 1, 0, ''])
  db.run('insert into cards values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [200, 100, 1, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, ''])
  const media = encoder.encode('audio')
  return zipSync({ 'collection.anki2': db.export(), media: encoder.encode(JSON.stringify({ 0: 'clip.mp3' })), 0: media })
}

async function modernPackage(): Promise<Uint8Array> {
  const SQL = await initSqlJs()
  const db = new SQL.Database()
  db.run('create table col (crt integer)')
  db.run('create table notetypes (id integer, name text, mtime_secs integer, usn integer, config blob)')
  db.run('create table fields (ntid integer, ord integer, name text, config blob)')
  db.run('create table templates (ntid integer, ord integer, name text, mtime_secs integer, config blob)')
  db.run('create table decks (id integer, name text, mtime_secs integer, usn integer, common blob, kind blob)')
  db.run('create table deck_config (id integer, config blob)')
  db.run('create table notes (id integer, guid text, mid integer, mod integer, usn integer, tags text, flds text, sfld text, csum integer, flags integer, data text)')
  db.run('create table cards (id integer, nid integer, did integer, ord integer, mod integer, usn integer, type integer, queue integer, due integer, ivl integer, factor integer, reps integer, lapses integer, left integer, odue integer, odid integer, flags integer, data text)')
  db.run('create table revlog (id integer, cid integer, ease integer, ivl integer, lastIvl integer, factor integer, time integer, type integer)')
  const ntConfig = concat(pVarint(1, 0), pVarint(2, 0), pString(3, '.card{}'))
  const template = concat(pString(1, '{{Front}} [sound:{{Audio}}]'), pString(2, '{{FrontSide}}'))
  const normalDeck = concat(pVarint(1, 1), pString(4, '<b>Deck</b>'))
  const weights = Array.from({ length: 21 }, (_, index) => 0.2 + index / 10)
  const deckConfig = concat(packedFloats(6, weights), pFloat(37, 0.9))
  db.run('insert into col values (?)', [1_700_000_000])
  db.run('insert into notetypes values (?, ?, ?, ?, ?)', [10, 'Modern audio', 1, 0, ntConfig])
  db.run('insert into fields values (?, ?, ?, ?)', [10, 0, 'Front', new Uint8Array()])
  db.run('insert into fields values (?, ?, ?, ?)', [10, 1, 'Audio', new Uint8Array()])
  db.run('insert into templates values (?, ?, ?, ?, ?)', [10, 0, 'Card 1', 1, template])
  db.run('insert into deck_config values (?, ?)', [1, deckConfig])
  db.run('insert into decks values (?, ?, ?, ?, ?, ?)', [1, 'Default', 1, 0, new Uint8Array(), pBytes(1, normalDeck)])
  db.run('insert into notes values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [100, 'guid-modern', 10, 1, 0, ' tag ', `<i>日本語</i>\x1fclip.mp3`, '<i>日本語</i>', 1, 0, 'raw-note-data'])
  db.run('insert into cards values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [200, 100, 1, 0, 1, 0, 2, -1, 10, 10, 2500, 3, 1, 0, 0, 0, 3, JSON.stringify({ s: 10, d: 5, dr: 0.9, lrt: 1_700_000_000 })])
  db.run('insert into revlog values (?, ?, ?, ?, ?, ?, ?, ?)', [1_700_000_000_000, 200, 2, 5, 2, 2400, 800, 1])
  db.run('insert into revlog values (?, ?, ?, ?, ?, ?, ?, ?)', [1_700_000_100_000, 200, 3, 10, 5, 2500, 1000, 1])
  const media = encoder.encode('audio')
  const manifest = pBytes(1, concat(pString(1, 'clip.mp3'), pVarint(2, media.length)))
  await initZstd()
  return zipSync({ meta: pVarint(1, 3), 'collection.anki21b': compress(db.export()), media: compress(manifest), 0: compress(media) })
}

function baseCollection() {
  const noteType: NoteTypeRecord = {
    id: 'nt', name: 'Vocabulary', kind: 'standard', sortFieldOrdinal: 0, source: 'user', css: '.card{}',
    fields: [{ id: 'stable', name: 'StableID', ordinal: 0, isSortField: true }, { id: 'target', name: 'Target', ordinal: 1, isSortField: false }, { id: 'audio', name: 'WordAudioFilename', ordinal: 2, isSortField: false }],
    templates: [{ id: 'tpl', name: 'Print → Sound', ordinal: 0, frontHtml: '{{#Target}}<b>{{Target}}</b>{{/Target}}', backHtml: '{{FrontSide}} [sound:{{WordAudioFilename}}]', learningRole: 'print_to_sound' }],
  }
  const note: NoteRecord = { id: 'note', noteTypeId: 'nt', fields: ['KF00003', '食べる', 'KF00003_word.mp3'], stableId: 'KF00003', sortField: 'KF00003', tags: ['verb'], flags: 0, source: 'user' }
  const deck: DeckRecord = { id: 'deck', name: 'Default', descriptionHtml: '' }
  return { noteType, note, deck }
}

describe('generic collection foundation', () => {
  it('renders the supplied Vocabulary Japanese Print → Sound source without rewriting its HTML/CSS/JS', async () => {
    const { readFile } = await import('node:fs/promises')
    const seed = JSON.parse(await readFile('public/data/default-collection.json', 'utf8')) as { noteTypes: NoteTypeRecord[]; notes: NoteRecord[]; cards: CardRecord[]; decks: DeckRecord[] }
    const noteType = seed.noteTypes[0]!
    const template = noteType.templates.find((candidate) => candidate.learningRole === 'print_to_sound')!
    const card = seed.cards.find((candidate) => candidate.templateId === template.id)!
    const note = seed.notes.find((candidate) => candidate.id === card.noteId)!
    const deck = seed.decks.find((candidate) => candidate.id === card.deckId)
    const front = renderAnkiTemplate({ note, noteType, template, card, deck, side: 'front' })
    const back = renderAnkiTemplate({ note, noteType, template, card, deck, side: 'back', frontHtml: front.html })
    expect(template.frontHtml).toContain('{{#MakeReading}}')
    expect(template.frontHtml).toContain('{{PrintPrompt}}')
    expect(template.frontHtml).toContain('{{ContextCue}}')
    expect(template.frontHtml).toContain('id="answer-input"')
    expect(template.backHtml).toContain('{{Reading}}')
    expect(template.backHtml).toContain('{{TargetDisplay}}')
    expect(template.backHtml).toContain('{{WordAudioFilename}}')
    expect(front.html).toContain('<script>')
    expect(back.html).toContain('shirakawa-dictionary')
    expect(noteType.css).toContain('touch-action')
    const filename = note.fields[noteType.fields.find((field) => field.name === 'WordAudioFilename')!.ordinal]!
    const sandbox = buildSandboxDocument({ html: back.html, css: noteType.css, bridgeToken: 'compat', mediaPayloads: new Map([[filename, { mimeType: 'audio/mpeg', base64: 'YXVkaW8=' }]]) })
    expect(sandbox).toContain('URL.createObjectURL')
    expect(sandbox).toContain('jlt-media://0')
    expect(sandbox).toContain('pointerdown')
    expect(front.unsupported).toEqual([])
  })

  it('renders supported Anki field constructs and isolates template execution', () => {
    const { noteType, note, deck } = baseCollection()
    const template = noteType.templates[0]!
    const card = reconcileGeneratedCards({ notes: [note], noteTypes: [noteType], decks: [deck], existingCards: [], defaultDeckId: deck.id, now: new Date(0) })[0]!
    const front = renderAnkiTemplate({ note, noteType, template, card, deck, side: 'front' })
    const back = renderAnkiTemplate({ note, noteType, template, card, deck, side: 'back', frontHtml: front.html })
    expect(front.html).toContain('<b>食べる</b>')
    expect(back.html).toContain(front.html)
    const sandbox = buildSandboxDocument({ html: '<script>parent.indexedDB</script>', css: '.card{}', bridgeToken: 'token', mediaPayloads: new Map() })
    expect(sandbox).toContain("default-src 'none'")
    expect(sandbox).toContain("connect-src 'none'")
    expect(sandbox).toContain('jlt-template-v1')
  })

  it('matches audio deterministically and blocks/unblocks only the dependent card', async () => {
    const { noteType, note, deck } = baseCollection()
    const card = reconcileGeneratedCards({ notes: [note], noteTypes: [noteType], decks: [deck], existingCards: [], defaultDeckId: deck.id, now: new Date(0) })[0]!
    const report = await matchMediaFiles({ files: [{ filename: 'kf00003_WORD.mp3', bytes: encoder.encode('audio') }], notes: [note], noteTypes: [noteType], cards: [card], now: new Date(0) })
    expect(report.exact).toBe(1)
    expect(report.assets[0]?.bindings[0]?.noteId).toBe(note.id)
    const blocked = applyMediaAvailability({ cards: [card], notes: [note], noteTypes: [noteType], assets: [] })[0]!
    expect(blocked.availability).toBe('blocked_missing_media')
    const active = applyMediaAvailability({ cards: [blocked], notes: [note], noteTypes: [noteType], assets: report.assets })[0]!
    expect(active.availability).toBe('active')
  })

  it('honors StableID/listening rules without ambiguous assignment and retains unmatched files', async () => {
    const { noteType, note, deck } = baseCollection()
    noteType.fields.push({ id: 'listening', name: 'ListeningAudioFilename', ordinal: 3, isSortField: false })
    note.fields = ['KF00002', '食べる', '', '']
    note.stableId = 'KF00002'
    const duplicate = { ...note, id: 'duplicate' }
    const card = reconcileGeneratedCards({ notes: [note], noteTypes: [noteType], decks: [deck], existingCards: [], defaultDeckId: deck.id, now: new Date(0) })[0]!
    const report = await matchMediaFiles({
      files: [
        { filename: 'kf00002_LISTENING.mp3', bytes: encoder.encode('listening') },
        { filename: 'unmatched.mp3', bytes: encoder.encode('listening') },
      ],
      notes: [note], noteTypes: [noteType], cards: [card], now: new Date(0),
      namingRules: ['{stableId}_word.{ext}', '{stableId}_listening.{ext}', '{cardId}.{ext}'],
    })
    expect(report.stableId).toBe(1)
    expect(report.assets[0]?.bindings[0]?.kind).toBe('listening')
    expect(report.unmatched).toEqual(['unmatched.mp3'])
    expect(report.assets[0]?.id).not.toBe(report.assets[1]?.id)
    const ambiguous = await matchMediaFiles({ files: [{ filename: 'kf00002_word.mp3', bytes: encoder.encode('same') }], notes: [note, duplicate], noteTypes: [noteType], cards: [card], now: new Date(0) })
    expect(ambiguous.ambiguous).toEqual(['kf00002_word.mp3'])
    expect(ambiguous.assets[0]?.bindings).toEqual([])
  })

  it('preserves surviving card identity/scheduling and prioritizes targeted interventions with an interposer', () => {
    const { noteType, note, deck } = baseCollection()
    const now = new Date('2026-08-18T12:00:00Z')
    const generated = reconcileGeneratedCards({ notes: [note], noteTypes: [noteType], decks: [deck], existingCards: [], defaultDeckId: deck.id, now })
    const scheduled = { ...generated[0]!, dueAt: '2026-08-01T00:00:00.000Z', dueSort: 1, state: 'review' as const }
    const reconciled = reconcileGeneratedCards({ notes: [{ ...note, fields: [...note.fields] }], noteTypes: [{ ...noteType, templates: [{ ...noteType.templates[0]!, ordinal: 0 }] }], decks: [deck], existingCards: [scheduled], defaultDeckId: deck.id, now })
    expect(reconciled[0]?.id).toBe(scheduled.id)
    expect(reconciled[0]?.dueAt).toBe(scheduled.dueAt)
    const targeted = { ...scheduled, id: 'targeted', targetedInterventionDueAt: now.toISOString(), noteId: 'same', dueSort: 0 }
    const interposer = { ...scheduled, id: 'other', noteId: 'other', dueSort: 2 }
    const selected = selectNextCard({ cards: [targeted, interposer], notes: [], now, lastNoteId: 'same' })
    expect(selected.card?.id).toBe('other')
    expect(selected.pendingTargetCardId).toBe('targeted')
  })

  it('surfaces a +15 minute target through hundreds of overdue cards and excludes blocked media', () => {
    const { note } = baseCollection()
    const now = new Date('2026-08-18T12:15:00Z')
    const ordinary = Array.from({ length: 400 }, (_, index) => ({
      id: `old-${index}`, noteId: `note-${index}`, deckId: 'deck', templateId: 'tpl', templateOrdinal: 0,
      learningRole: 'print_to_sound' as const, state: 'review' as const, availability: 'active' as const,
      dueAt: '2020-01-01T00:00:00.000Z', dueSort: index, flags: 0, requiredMedia: [], generationFingerprint: `old-${index}`, source: 'user' as const,
    }))
    const target: CardRecord = { ...ordinary[0]!, id: 'target', noteId: note.id, targetedInterventionDueAt: now.toISOString(), dueSort: now.getTime() }
    const blocked: CardRecord = { ...ordinary[0]!, id: 'blocked', availability: 'blocked_missing_media', dueSort: -1 }
    const selected = selectNextCard({ cards: [blocked, ...ordinary, target], notes: [note], now })
    expect(selected.card?.id).toBe('target')
  })

  it('round-trips authoring, scheduling, migrations, and media bytes in a full backup', async () => {
    const { noteType, note, deck } = baseCollection()
    const [card] = reconcileGeneratedCards({ notes: [note], noteTypes: [noteType], decks: [deck], existingCards: [], defaultDeckId: deck.id, now: new Date(0) })
    const mediaReport = await matchMediaFiles({ files: [{ filename: 'KF00003_word.mp3', bytes: encoder.encode('audio-bytes') }], notes: [note], noteTypes: [noteType], cards: [card!], now: new Date(0) })
    const cards = applyMediaAvailability({ cards: [card!], notes: [note], noteTypes: [noteType], assets: mediaReport.assets })
    const snapshot = {
      metadata: { id: 'collection' as const, schemaVersion: 2, collectionId: 'collection', createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString() },
      settings: { id: 'settings' as const, requestedRetention: 0.9, typingEnabled: true, productionFuzzEnabled: true, mediaNamingRules: ['{stableId}_word.{ext}'], installationMode: 'unmigrated' as const, installationReason: 'test', updatedAt: new Date(0).toISOString() },
      decks: [deck], noteTypes: [noteType], notes: [note], cards, reviewEvents: [], activations: [],
      migrations: [{ id: 'm1', appliedAt: new Date(0).toISOString(), fromVersion: 1, toVersion: 2, note: 'Preserved.' }],
      media: mediaReport.assets,
    }
    const restored = await parseFullBackup(new Uint8Array(await (await createFullBackup(snapshot)).arrayBuffer()))
    expect(restored.report.canCommit).toBe(true)
    expect(restored.snapshot.noteTypes[0]?.templates[0]?.frontHtml).toBe(noteType.templates[0]?.frontHtml)
    expect(restored.snapshot.migrations).toEqual(snapshot.migrations)
    expect(new Uint8Array(await restored.snapshot.media[0]!.blob.arrayBuffer())).toEqual(encoder.encode('audio-bytes'))
  })
})

describe('Anki package compatibility', () => {
  it('imports the legacy SQLite/JSON APKG layout with media and keeps permanent study locked', async () => {
    const result = await decodeAnkiPackage({ name: 'legacy.apkg', bytes: await legacyPackage() }, new Date('2026-08-18T00:00:00Z'))
    expect(result.report.packageVersion).toBe('legacy-2')
    expect(result.report.canCommit).toBe(true)
    expect(result.report.canEnterLive).toBe(false)
    expect(result.snapshot.notes[0]?.ankiGuid).toBe('guid')
    expect(result.snapshot.notes[0]?.ankiId).toBe('100')
    expect(result.snapshot.cards[0]?.ankiId).toBe('200')
    expect(result.snapshot.noteTypes[0]?.templates[0]?.ordinal).toBe(0)
    expect(result.snapshot.noteTypes[0]?.css).toBe('.card{}')
    expect(result.snapshot.cards[0]?.availability).toBe('active')
    expect(result.snapshot.media[0]?.bindings[0]?.matchedBy).toBe('exact_field')
  })

  it('imports modern zstd/protobuf APKG data and passes the exact FSRS live gate', async () => {
    const result = await decodeAnkiPackage({ name: 'modern.apkg', bytes: await modernPackage() }, new Date('2026-08-18T00:00:00Z'))
    expect(result.report.packageVersion).toBe('modern-21b')
    expect(result.report.schedulingFidelity).toBe('exact')
    expect(result.report.canEnterLive).toBe(true)
    expect(result.snapshot.decks[0]?.importedConfig?.fsrsParameters).toHaveLength(21)
    expect(result.snapshot.cards[0]?.availability).toBe('suspended')
    expect(result.snapshot.cards[0]?.flags).toBe(3)
    expect(result.snapshot.cards[0]?.importedScheduling?.repetitions).toBe(3)
    expect(result.snapshot.cards[0]?.importedScheduling?.lapses).toBe(1)
    expect(result.snapshot.notes[0]?.fields[0]).toBe('<i>日本語</i>')
    expect(result.snapshot.notes[0]?.ankiGuid).toBe('guid-modern')
    expect(result.snapshot.reviewEvents).toHaveLength(2)
    expect(result.snapshot.reviewEvents.map((event) => event.source === 'anki_import' ? event.rawAnkiReviewId : '')).toEqual(['1700000000000', '1700000100000'])
    expect(new Uint8Array(await result.snapshot.media[0]!.blob.arrayBuffer())).toEqual(encoder.encode('audio'))
  })
})

const fileArgumentIndex = process.argv.indexOf('--file')
const realPackagePath = process.env.JLT_CANONICAL_APKG ?? (fileArgumentIndex >= 0 ? process.argv[fileArgumentIndex + 1] : undefined)

describe.skipIf(!realPackagePath)('canonical APKG smoke test', () => {
  it('decodes the real local package without committing it', async () => {
    const { readFile } = await import('node:fs/promises')
    const path = realPackagePath!
    const sourceBytes = new Uint8Array(await readFile(path))
    const nested = Object.entries(unzipSync(sourceBytes)).find(([name]) => name.toLowerCase().endsWith('.apkg'))
    const packageBytes = nested?.[1] ?? sourceBytes
    const result = await decodeAnkiPackage({ name: nested?.[0] ?? 'canonical.apkg', bytes: packageBytes })
    expect(result.snapshot.notes).toHaveLength(500)
    expect(result.snapshot.cards).toHaveLength(918)
    expect(result.snapshot.media).toHaveLength(153)
    expect(result.report.canCommit).toBe(true)
    expect(result.report.canEnterLive).toBe(false)
  }, 30_000)
})
