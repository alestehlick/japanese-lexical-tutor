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
import { isCardActionable, cardOperationalStatus } from '../collection/cardState'
import { decodeAnkiPackage } from '../import/ankiPackage'
import { previewCardReview } from '../fsrs/cardScheduler'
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

let zstdReady: Promise<void> | undefined

function ensureZstd(): Promise<void> {
  zstdReady ??= initZstd()
  return zstdReady
}

async function legacyPackage(options: { templateOrdinal?: number; deckId?: number } = {}): Promise<Uint8Array> {
  const SQL = await initSqlJs()
  const db = new SQL.Database()
  const model = { 10: { id: 10, name: 'Basic audio', type: 0, sortf: 0, css: '.card{}', flds: [{ name: 'Front', ord: 0 }, { name: 'Audio', ord: 1 }], tmpls: [{ name: 'Card 1', ord: 0, qfmt: '{{Front}} [sound:{{Audio}}]', afmt: '{{FrontSide}}' }] } }
  db.run('create table col (crt integer, models text, decks text, dconf text)')
  db.run('create table notes (id integer, guid text, mid integer, mod integer, usn integer, tags text, flds text, sfld text, csum integer, flags integer, data text)')
  db.run('create table cards (id integer, nid integer, did integer, ord integer, mod integer, usn integer, type integer, queue integer, due integer, ivl integer, factor integer, reps integer, lapses integer, left integer, odue integer, odid integer, flags integer, data text)')
  db.run('create table revlog (id integer, cid integer, ease integer, ivl integer, lastIvl integer, factor integer, time integer, type integer)')
  db.run('insert into col values (?, ?, ?, ?)', [1_700_000_000, JSON.stringify(model), JSON.stringify({ 1: { id: 1, name: 'Default', desc: '<b>Deck</b>', mod: 1, usn: 0 } }), '{}'])
  db.run('insert into notes values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [100, 'guid', 10, 1, 0, ' tag ', `日本語\x1fclip.mp3`, '日本語', 1, 0, ''])
  db.run('insert into cards values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [200, 100, options.deckId ?? 1, options.templateOrdinal ?? 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, ''])
  const media = encoder.encode('audio')
  return zipSync({ 'collection.anki2': db.export(), media: encoder.encode(JSON.stringify({ 0: 'clip.mp3' })), 0: media })
}

async function legacyDueStatePackage(): Promise<Uint8Array> {
  const SQL = await initSqlJs(); const db = new SQL.Database()
  const model = { 10: { id: 10, name: 'Due state', type: 0, sortf: 0, css: '.card{}', flds: [{ name: 'Front', ord: 0 }], tmpls: [{ name: 'Card 1', ord: 0, qfmt: '{{Front}}', afmt: '{{FrontSide}}' }] } }
  db.run('create table col (crt integer, models text, decks text, dconf text)')
  db.run('create table notes (id integer, guid text, mid integer, mod integer, usn integer, tags text, flds text, sfld text, csum integer, flags integer, data text)')
  db.run('create table cards (id integer, nid integer, did integer, ord integer, mod integer, usn integer, type integer, queue integer, due integer, ivl integer, factor integer, reps integer, lapses integer, left integer, odue integer, odid integer, flags integer, data text)')
  db.run('create table revlog (id integer, cid integer, ease integer, ivl integer, lastIvl integer, factor integer, time integer, type integer)')
  db.run('insert into col values (?, ?, ?, ?)', [1_700_000_000, JSON.stringify(model), JSON.stringify({ 1: { id: 1, name: 'Default', desc: '', mod: 1, usn: 0 } }), '{}'])
  const definitions = [
    { id: 201, type: 2, queue: -1, due: 10, ivl: 8, reps: 4, lapses: 1 },
    { id: 202, type: 2, queue: -2, due: 20, ivl: 12, reps: 5, lapses: 2 },
    { id: 203, type: 0, queue: -1, due: 42, ivl: 0, reps: 0, lapses: 0 },
    { id: 204, type: 1, queue: -1, due: 1_800_000_000, ivl: 0, reps: 1, lapses: 0 },
    { id: 205, type: 3, queue: -3, due: 1_800_000_100, ivl: 5, reps: 6, lapses: 2 },
    { id: 206, type: 1, queue: 3, due: 1_100, ivl: 0, reps: 2, lapses: 0 },
    { id: 207, type: 3, queue: 3, due: 1_101, ivl: 5, reps: 7, lapses: 2 },
  ]
  for (const [index, value] of definitions.entries()) {
    const nid = 100 + index
    db.run('insert into notes values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [nid, `guid-${nid}`, 10, 1, 0, '', `front-${nid}`, `front-${nid}`, 1, 0, ''])
    db.run('insert into cards values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [value.id, nid, 1, 0, 1, 0, value.type, value.queue, value.due, value.ivl, 2500, value.reps, value.lapses, 0, 0, 0, 0, ''])
  }
  return zipSync({ 'collection.anki2': db.export() })
}

async function modernPackage(options: {
  parameterField?: 3 | 5 | 6 | 'default'
  includeLastReviewTime?: boolean
  includeLaterManualRevlog?: boolean
} = {}): Promise<Uint8Array> {
  const SQL = await initSqlJs()
  const db = new SQL.Database()
  db.run('create table col (crt integer)')
  db.run('create table config (KEY text, usn integer, mtime_secs integer, val blob)')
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
  const normalDeck = concat(pVarint(1, 1), pString(4, '<b>Deck</b>'), pFloat(10, 0.95))
  const parameterField = options.parameterField ?? 6
  const parameterLength = parameterField === 3 ? 17 : parameterField === 5 ? 19 : 21
  const weights = Array.from({ length: parameterLength }, (_, index) => 0.2 + index / 10)
  const deckConfig = concat(parameterField === 'default' ? new Uint8Array() : packedFloats(parameterField, weights), pFloat(37, 0.9))
  db.run('insert into col values (?)', [1_700_000_000])
  db.run('insert into config values (?, ?, ?, ?)', ['schedVer', 0, 0, encoder.encode('2')])
  db.run('insert into config values (?, ?, ?, ?)', ['creationOffset', 0, 0, encoder.encode('0')])
  db.run('insert into config values (?, ?, ?, ?)', ['rollover', 0, 0, encoder.encode('4')])
  db.run('insert into notetypes values (?, ?, ?, ?, ?)', [10, 'Modern audio', 1, 0, ntConfig])
  db.run('insert into fields values (?, ?, ?, ?)', [10, 0, 'Front', new Uint8Array()])
  db.run('insert into fields values (?, ?, ?, ?)', [10, 1, 'Audio', new Uint8Array()])
  db.run('insert into templates values (?, ?, ?, ?, ?)', [10, 0, 'Card 1', 1, template])
  db.run('insert into deck_config values (?, ?)', [1, deckConfig])
  db.run('insert into decks values (?, ?, ?, ?, ?, ?)', [1, 'Default', 1, 0, new Uint8Array(), pBytes(1, normalDeck)])
  db.run('insert into notes values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [100, 'guid-modern', 10, 1, 0, ' tag ', `<i>日本語</i>\x1fclip.mp3`, '<i>日本語</i>', 1, 0, 'raw-note-data'])
  const cardData = { s: 10, d: 5, dr: 0.9, ...(options.includeLastReviewTime === false ? {} : { lrt: 1_700_000_000 }) }
  db.run('insert into cards values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [200, 100, 1, 0, 1, 0, 2, -1, 10, 10, 2500, 3, 1, 0, 0, 0, 3, JSON.stringify(cardData)])
  db.run('insert into revlog values (?, ?, ?, ?, ?, ?, ?, ?)', [1_700_000_000_000, 200, 2, 5, 2, 2400, 800, 1])
  db.run('insert into revlog values (?, ?, ?, ?, ?, ?, ?, ?)', [1_700_000_100_000, 200, 3, 10, 5, 2500, 1000, 1])
  if (options.includeLaterManualRevlog) db.run('insert into revlog values (?, ?, ?, ?, ?, ?, ?, ?)', [1_700_000_200_000, 200, 0, 10, 10, 2500, 0, 4])
  const media = encoder.encode('audio')
  const manifest = pBytes(1, concat(pString(1, 'clip.mp3'), pVarint(2, media.length)))
  await ensureZstd()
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

  it('prevents imported fixed-body CSS from collapsing the reviewer iframe', () => {
    const sandbox = buildSandboxDocument({
      html: '<main id="jfreq-card">prompt</main>',
      css: 'body.card{position:fixed;inset:0;width:100%;height:100%}',
      bridgeToken: 'layout',
      mediaPayloads: new Map(),
    })
    expect(sandbox).toContain('data-jlt-layout-guard')
    expect(sandbox.indexOf('data-jlt-layout-guard')).toBeGreaterThan(sandbox.indexOf('position:fixed'))
    expect(sandbox).toContain('position: relative !important')
    expect(sandbox).toContain('min-height: 100%')
  })

  it('matches audio deterministically without blocking Print → Sound for answer-only audio', async () => {
    const { noteType, note, deck } = baseCollection()
    const card = reconcileGeneratedCards({ notes: [note], noteTypes: [noteType], decks: [deck], existingCards: [], defaultDeckId: deck.id, now: new Date(0) })[0]!
    const report = await matchMediaFiles({ files: [{ filename: 'kf00003_WORD.mp3', bytes: encoder.encode('audio') }], notes: [note], noteTypes: [noteType], cards: [card], now: new Date(0) })
    expect(report.exact).toBe(1)
    expect(report.assets[0]?.bindings[0]?.noteId).toBe(note.id)
    const blocked = applyMediaAvailability({ cards: [card], notes: [note], noteTypes: [noteType], assets: [] })[0]!
    expect(blocked.missingPromptMedia).toEqual([])
    expect(blocked.supplementaryMedia).toEqual(['KF00003_word.mp3'])
    const active = applyMediaAvailability({ cards: [blocked], notes: [note], noteTypes: [noteType], assets: report.assets })[0]!
    expect(active.missingPromptMedia).toEqual([])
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
      learningRole: 'print_to_sound' as const, state: 'review' as const, userSuspended: false, sessionBuried: false, dormantByPedagogy: false,
      dueAt: '2020-01-01T00:00:00.000Z', dueSort: index, flags: 0, promptRequiredMedia: [], missingPromptMedia: [], supplementaryMedia: [], generationFingerprint: `old-${index}`, source: 'user' as const,
    }))
    const target: CardRecord = { ...ordinary[0]!, id: 'target', noteId: note.id, targetedInterventionDueAt: now.toISOString(), dueSort: now.getTime() }
    const blocked: CardRecord = { ...ordinary[0]!, id: 'blocked', promptRequiredMedia: ['missing.mp3'], missingPromptMedia: ['missing.mp3'], dueSort: -1 }
    const selected = selectNextCard({ cards: [blocked, ...ordinary, target], notes: [note], now })
    expect(selected.card?.id).toBe('target')
  })

  it('round-trips authoring, scheduling, migrations, and media bytes in a full backup', async () => {
    const { noteType, note, deck } = baseCollection()
    const [card] = reconcileGeneratedCards({ notes: [note], noteTypes: [noteType], decks: [deck], existingCards: [], defaultDeckId: deck.id, now: new Date(0) })
    const mediaReport = await matchMediaFiles({ files: [{ filename: 'KF00003_word.mp3', bytes: encoder.encode('audio-bytes') }], notes: [note], noteTypes: [noteType], cards: [card!], now: new Date(0) })
    const cards = applyMediaAvailability({ cards: [card!], notes: [note], noteTypes: [noteType], assets: mediaReport.assets })
    const snapshot = {
      metadata: { id: 'collection' as const, schemaVersion: 3, collectionId: 'collection', createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString() },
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
    expect(result.report.schedulingFidelity).toBe('absent')
    expect(result.snapshot.notes[0]?.ankiGuid).toBe('guid')
    expect(result.snapshot.notes[0]?.ankiId).toBe('100')
    expect(result.snapshot.cards[0]?.ankiId).toBe('200')
    expect(result.snapshot.noteTypes[0]?.templates[0]?.ordinal).toBe(0)
    expect(result.snapshot.noteTypes[0]?.css).toBe('.card{}')
    expect(result.snapshot.cards[0]?.userSuspended).toBe(false)
    expect(result.snapshot.media[0]?.bindings[0]?.matchedBy).toBe('exact_field')
  })

  it('imports modern zstd/protobuf APKG data and passes the exact FSRS live gate', async () => {
    const result = await decodeAnkiPackage({ name: 'modern.apkg', bytes: await modernPackage() }, new Date('2026-08-18T00:00:00Z'))
    expect(result.report.packageVersion).toBe('modern-21b')
    expect(result.report.schedulingFidelity).toBe('exact')
    expect(result.report.canEnterLive).toBe(true)
    expect(result.snapshot.decks[0]?.importedConfig?.fsrsParameters).toHaveLength(21)
    expect(result.snapshot.decks[0]?.importedConfig?.fsrsParameterSource).toBe('fsrs6')
    expect(result.snapshot.decks[0]?.importedConfig?.desiredRetention).toBeCloseTo(0.95)
    expect(result.snapshot.cards[0]?.userSuspended).toBe(true)
    expect(result.snapshot.cards[0]?.flags).toBe(3)
    expect(result.snapshot.cards[0]?.importedScheduling?.repetitions).toBe(3)
    expect(result.snapshot.cards[0]?.importedScheduling?.lapses).toBe(1)
    expect(result.snapshot.notes[0]?.fields[0]).toBe('<i>日本語</i>')
    expect(result.snapshot.notes[0]?.ankiGuid).toBe('guid-modern')
    expect(result.snapshot.reviewEvents).toHaveLength(2)
    expect(result.snapshot.reviewEvents.map((event) => event.source === 'anki_import' ? event.rawAnkiReviewId : '')).toEqual(['1700000000000', '1700000100000'])
    expect(new Uint8Array(await result.snapshot.media[0]!.blob.arrayBuffer())).toEqual(encoder.encode('audio'))
  })

  it('accepts Anki default FSRS parameters and derives missing last-review time from rated scheduling history', async () => {
    const result = await decodeAnkiPackage({
      name: 'modern-default-fsrs.apkg',
      bytes: await modernPackage({ parameterField: 'default', includeLastReviewTime: false, includeLaterManualRevlog: true }),
    }, new Date('2026-08-18T00:00:00Z'))
    const deck = result.snapshot.decks[0]!
    const card = result.snapshot.cards[0]!
    expect(deck.importedConfig?.fsrsParameters).toBeUndefined()
    expect(deck.importedConfig?.fsrsParameterSource).toBe('anki_default')
    expect(card.importedScheduling?.lastReviewTimeSeconds).toBe(1_700_000_100)
    expect(card.importedScheduling?.lastReviewTimeSource).toBe('revlog')
    expect(result.snapshot.reviewEvents.map((review) => review.source === 'anki_import' ? review.rating : null)).toEqual([2, 3, 0])
    expect(result.report.invalidParameterCards).toBe(0)
    expect(result.report.exactMatureCards).toBe(1)
    expect(result.report.inexactCards).toBe(0)
    expect(result.report.schedulingFidelity).toBe('exact')
    expect(result.report.canEnterLive).toBe(true)
  })

  it('falls back to Anki FSRS-4 parameters when newer vectors are empty', async () => {
    const result = await decodeAnkiPackage({ name: 'modern-fsrs4.apkg', bytes: await modernPackage({ parameterField: 3 }) }, new Date('2026-08-18T00:00:00Z'))
    expect(result.snapshot.decks[0]?.importedConfig?.fsrsParameterSource).toBe('fsrs4')
    expect(result.snapshot.decks[0]?.importedConfig?.fsrsParameters).toHaveLength(17)
    expect(result.report.canEnterLive).toBe(true)
  })

  it('schedules with imported Anki FSRS-4, FSRS-5, and FSRS-6 parameter vectors', async () => {
    for (const parameterField of [3, 5, 6] as const) {
      const result = await decodeAnkiPackage({ name: `modern-fsrs${parameterField}.apkg`, bytes: await modernPackage({ parameterField }) }, new Date('2026-08-18T00:00:00Z'))
      const deck = result.snapshot.decks[0]!
      const card = result.snapshot.cards[0]!
      const preview = previewCardReview(card, new Date('2026-08-18T00:00:00Z'), 0.9, { weights: deck.importedConfig?.fsrsParameters })
      expect(Object.values(preview)).toHaveLength(4)
      expect(Object.values(preview).every((value) => Number.isFinite(Date.parse(value.dueAt)))).toBe(true)
    }
  })

  it('preserves Anki queue-dependent due semantics, new ordering, and imported burial', async () => {
    const now = new Date('2026-08-18T00:00:00Z')
    const result = await decodeAnkiPackage({ name: 'due-states.apkg', bytes: await legacyDueStatePackage() }, now)
    expect(result.report.learningCards).toBe(2)
    expect(result.report.relearningCards).toBe(2)
    const byId = new Map(result.snapshot.cards.map((card) => [card.ankiId, card]))
    const suspendedReview = byId.get('201')!; const buriedReview = byId.get('202')!; const suspendedNew = byId.get('203')!; const learning = byId.get('204')!; const relearning = byId.get('205')!; const dayLearn = byId.get('206')!; const dayRelearn = byId.get('207')!
    const daysElapsed = Math.trunc((now.getTime() / 1000 - 1_700_000_000) / 86_400)
    expect(suspendedReview.userSuspended).toBe(true)
    expect(suspendedReview.importedScheduling?.dueKind).toBe('day')
    expect(suspendedReview.importedScheduling?.due).toBe(10)
    expect(suspendedReview.importedScheduling?.originalDeckId).toBeUndefined()
    expect(suspendedReview.dueAt).toBe(new Date(now.getTime() + (10 - daysElapsed) * 86_400_000).toISOString())
    expect({ ...suspendedReview, userSuspended: false }.dueAt).toBe(suspendedReview.dueAt)
    expect(buriedReview.importedBuried).toBe(true)
    expect(buriedReview.sessionBuried).toBe(false)
    expect(buriedReview.importedScheduling?.dueKind).toBe('day')
    expect({ ...buriedReview, importedBuried: false }.dueAt).toBe(buriedReview.dueAt)
    expect(suspendedNew.state).toBe('new')
    expect(suspendedNew.importedScheduling?.dueKind).toBe('new_position')
    expect(suspendedNew.importedScheduling?.newPosition).toBe(42)
    expect(suspendedNew.dueAt).toBe(now.toISOString())
    expect(learning.importedScheduling?.dueKind).toBe('unix_timestamp')
    expect(learning.dueAt).toBe(new Date(1_800_000_000 * 1000).toISOString())
    expect(relearning.importedBuried).toBe(true)
    expect(relearning.importedScheduling?.dueKind).toBe('unix_timestamp')
    expect(relearning.dueAt).toBe(new Date(1_800_000_100 * 1000).toISOString())
    expect(dayLearn.importedScheduling?.dueKind).toBe('day')
    expect(dayRelearn.importedScheduling?.dueKind).toBe('day')
  })

  it('rejects missing template ordinals and deck references instead of falling back', async () => {
    await expect(decodeAnkiPackage({ name: 'bad-template.apkg', bytes: await legacyPackage({ templateOrdinal: 9 }) })).rejects.toThrow(/missing template ordinal 9/)
    await expect(decodeAnkiPackage({ name: 'bad-deck.apkg', bytes: await legacyPackage({ deckId: 99 }) })).rejects.toThrow(/missing deck 99/)
  })
})

const fileArgumentIndex = process.argv.indexOf('--file')
const realPackagePath = process.env.JLT_CANONICAL_APKG ?? (fileArgumentIndex >= 0 ? process.argv[fileArgumentIndex + 1] : undefined)

describe.skipIf(!realPackagePath)('external APKG acceptance test', () => {
  it('decodes the real local package without committing it', async () => {
    const { readFile } = await import('node:fs/promises')
    const path = realPackagePath!
    const sourceBytes = new Uint8Array(await readFile(path))
    const nested = Object.entries(unzipSync(sourceBytes)).find(([name]) => name.toLowerCase().endsWith('.apkg'))
    const packageBytes = nested?.[1] ?? sourceBytes
    const result = await decodeAnkiPackage({ name: nested?.[0] ?? 'canonical.apkg', bytes: packageBytes })
    expect(result.snapshot.notes).toHaveLength(result.report.notes)
    expect(result.snapshot.cards).toHaveLength(result.report.cards)
    expect(result.snapshot.media).toHaveLength(result.report.mediaFiles)
    expect(result.snapshot.reviewEvents).toHaveLength(result.report.reviewLogEntries)
    expect(result.report.notes).toBeGreaterThan(0)
    expect(result.report.cards).toBeGreaterThan(0)
    expect(result.report.canCommit).toBe(true)
    expect(result.report.canEnterLive).toBe(result.report.schedulingFidelity === 'exact')
    if (process.env.JLT_MIGRATION_AUDIT === '1') {
      const now = new Date()
      const roleAudit = Object.fromEntries(['generic', 'print_to_sound', 'listening_to_lexeme', 'anchored_production'].map((role) => [role, {
        total: result.snapshot.cards.filter((card) => card.learningRole === role).length,
        actionable: result.snapshot.cards.filter((card) => card.learningRole === role && isCardActionable(card, now)).length,
        blockedPromptMedia: result.snapshot.cards.filter((card) => card.learningRole === role && card.missingPromptMedia.length > 0).length,
      }]))
      console.log('JLT APKG migration audit')
      console.log(JSON.stringify({
        packageVersion: result.report.packageVersion,
        notes: result.report.notes, cards: result.report.cards, reviewLogEntries: result.report.reviewLogEntries, mediaFiles: result.report.mediaFiles,
        suspendedCards: result.report.suspendedCards, buriedCards: result.report.buriedCards, schedulingFidelity: result.report.schedulingFidelity,
        exactMatureCards: result.report.exactMatureCards, inexactCards: result.report.inexactCards,
        missingMemoryStateCards: result.report.missingMemoryStateCards, invalidParameterCards: result.report.invalidParameterCards,
        learningCards: result.report.learningCards, relearningCards: result.report.relearningCards, dueStateSummary: result.report.dueStateSummary, roleAudit,
      }, null, 2))
      const requested = (process.env.JLT_AUDIT_CARD_IDS ?? '').split(',').filter(Boolean)
      for (const ankiId of requested) {
        const card = result.snapshot.cards.find((candidate) => candidate.ankiId === ankiId)
        if (!card) { console.log(JSON.stringify({ ankiCardId: ankiId, error: 'not found' })); continue }
        const deck = result.snapshot.decks.find((candidate) => candidate.id === card.deckId)
        console.log(JSON.stringify({
          ankiCardId: ankiId, type: card.importedScheduling?.cardType, queue: card.importedScheduling?.queue,
          rawDue: card.importedScheduling?.due, dueKind: card.importedScheduling?.dueKind, effectiveDue: card.importedScheduling?.effectiveDue,
          newPosition: card.importedScheduling?.newPosition ?? null, dueInterpretationExact: card.importedScheduling?.dueInterpretationExact, dueInterpretationReason: card.importedScheduling?.dueInterpretationReason ?? null,
          interpretedDue: card.dueAt, interval: card.importedScheduling?.intervalDays,
          reps: card.importedScheduling?.repetitions, lapses: card.importedScheduling?.lapses, memoryState: card.importedScheduling?.memoryState ?? null,
          desiredRetention: card.importedScheduling?.desiredRetention ?? deck?.importedConfig?.desiredRetention ?? null,
          deckFsrsParameters: deck?.importedConfig?.fsrsParameterSource === 'anki_default'
            ? 'Anki default FSRS parameters'
            : deck?.importedConfig?.fsrsParameters
              ? `${deck.importedConfig.fsrsParameterSource ?? 'unspecified'} ${deck.importedConfig.fsrsParameters.length} finite=${deck.importedConfig.fsrsParameters.every(Number.isFinite)}`
              : 'missing',
          lastReviewTimeSource: card.importedScheduling?.lastReviewTimeSource ?? (card.importedScheduling?.lastReviewTimeSeconds ? 'card_data (legacy import)' : 'missing'),
          userSuspended: card.userSuspended, importedBuried: Boolean(card.importedBuried), sessionBuried: card.sessionBuried, appState: card.state, operationalStatus: cardOperationalStatus(card),
        }, null, 2))
      }
    }
  }, 120_000)
})
