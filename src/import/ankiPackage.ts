import { unzip } from 'fflate'
import { decompress as decompressZstd } from 'fzstd'
import initSqlJs, { type Database, type SqlValue } from 'sql.js'
import sqlWasmUrl from 'sql.js/dist/sql-wasm.wasm?url'
import { createSchedulerState } from '../fsrs/adapter'
import { appId, bytesToBase64, mediaAssetId, sha256 } from '../collection/ids'
import { applyMediaAvailability, matchMediaFiles } from '../collection/media'
import { interpretAnkiDue, type AnkiTimingSource } from '../collection/ankiScheduling'
import {
  decodeModernMediaManifest,
  decodeProto,
  protoBytes,
  protoFloat32,
  protoPackedFloat32,
  protoString,
  protoVarint,
} from '../collection/protobuf'
import type {
  CardRecord,
  CardTemplate,
  CollectionMetadata,
  CollectionReviewRecord,
  CollectionSettings,
  CollectionSnapshot,
  DeckRecord,
  FieldDefinition,
  FsrsParameterSource,
  ImportValidationReport,
  LearningRole,
  MediaAssetRecord,
  NoteRecord,
  NoteTypeRecord,
  ValidatedCollectionImport,
} from '../collection/types'
import { validateCollectionSnapshot, type CollectionValidationResult } from './validation'
import { DATABASE_SCHEMA_VERSION } from '../config'

type Row = Record<string, SqlValue>

let sqlPromise: ReturnType<typeof initSqlJs> | undefined

function getSql() {
  sqlPromise ??= initSqlJs({ locateFile: () => sqlWasmUrl })
  return sqlPromise
}

function unzipArchive(bytes: Uint8Array): Promise<Record<string, Uint8Array>> {
  return new Promise((resolve, reject) => {
    unzip(bytes, (error, files) => error ? reject(error) : resolve(files))
  })
}

function rows(database: Database, query: string): Row[] {
  const results = database.exec(query)
  if (!results[0]) return []
  return results[0].values.map((values) => {
    const row: Row = {}
    results[0]!.columns.forEach((column, index) => { row[column] = values[index] ?? null })
    return row
  })
}

function text(value: SqlValue | undefined): string {
  return value === null || value === undefined ? '' : String(value)
}

function number(value: SqlValue | undefined): number {
  const parsed = Number(value ?? 0)
  if (!Number.isFinite(parsed)) throw new Error(`Invalid numeric SQLite value: ${String(value)}`)
  return parsed
}

function blob(value: SqlValue | undefined): Uint8Array {
  if (!(value instanceof Uint8Array)) throw new Error('Expected an Anki protobuf blob.')
  return value
}

function parseJson<T>(value: string, label: string): T {
  try {
    return JSON.parse(value) as T
  } catch {
    throw new Error(`Invalid ${label} JSON in the Anki collection.`)
  }
}

function detectPackage(files: Record<string, Uint8Array>): {
  version: ImportValidationReport['packageVersion']
  collectionFilename: string
  compressed: boolean
} {
  const meta = files.meta
  if (meta) {
    const version = protoVarint(decodeProto(meta), 1)
    if (version !== 3) throw new Error(`Unsupported Anki package metadata version ${version}. This build supports version 3 and the two metadata-free legacy layouts.`)
    if (!files['collection.anki21b']) throw new Error('Package metadata declares the modern format, but collection.anki21b is absent.')
    return { version: 'modern-21b', collectionFilename: 'collection.anki21b', compressed: true }
  }
  if (files['collection.anki21']) return { version: 'legacy-21', collectionFilename: 'collection.anki21', compressed: false }
  if (files['collection.anki2']) return { version: 'legacy-2', collectionFilename: 'collection.anki2', compressed: false }
  throw new Error('Unsupported APKG: no recognized Anki collection file was found.')
}

function modernNoteTypes(database: Database): NoteTypeRecord[] {
  const fieldRows = rows(database, 'select ntid, ord, name, config from fields order by ntid, ord')
  const templateRows = rows(database, 'select ntid, ord, name, mtime_secs, config from templates order by ntid, ord')
  return rows(database, 'select id, name, mtime_secs, usn, config from notetypes order by id').map((row) => {
    const ankiId = text(row.id)
    const configBytes = blob(row.config)
    const config = decodeProto(configBytes)
    const fields: FieldDefinition[] = fieldRows.filter((field) => text(field.ntid) === ankiId).map((field) => ({
      id: `field:anki:${ankiId}:${number(field.ord)}`,
      name: text(field.name),
      ordinal: number(field.ord),
      isSortField: number(field.ord) === protoVarint(config, 2),
      rawConfigBase64: bytesToBase64(blob(field.config)),
    }))
    const templates: CardTemplate[] = templateRows.filter((template) => text(template.ntid) === ankiId).map((template) => {
      const raw = blob(template.config)
      const decoded = decodeProto(raw)
      return {
        id: `template:anki:${ankiId}:${number(template.ord)}`,
        name: text(template.name),
        ordinal: number(template.ord),
        frontHtml: protoString(decoded, 1),
        backHtml: protoString(decoded, 2),
        browserFrontHtml: protoString(decoded, 3) || undefined,
        browserBackHtml: protoString(decoded, 4) || undefined,
        learningRole: 'generic',
        modifiedAtSeconds: number(template.mtime_secs),
        rawConfigBase64: bytesToBase64(raw),
      }
    })
    const noteType: NoteTypeRecord = {
      id: appId('notetype', ankiId),
      ankiId,
      name: text(row.name),
      kind: protoVarint(config, 1) === 1 ? 'cloze' : 'standard',
      fields,
      templates,
      css: protoString(config, 3),
      sortFieldOrdinal: protoVarint(config, 2),
      source: 'anki_import',
      modifiedAtSeconds: number(row.mtime_secs),
      updateSequenceNumber: number(row.usn),
      rawConfigBase64: bytesToBase64(configBytes),
    }
    assignVocabularyRoles(noteType)
    return noteType
  })
}

interface LegacyField { name?: string; ord?: number }
interface LegacyTemplate { name?: string; ord?: number; qfmt?: string; afmt?: string; bqfmt?: string; bafmt?: string }
interface LegacyModel { id?: number; name?: string; type?: number; sortf?: number; css?: string; mod?: number; usn?: number; flds?: LegacyField[]; tmpls?: LegacyTemplate[] }

function legacyNoteTypes(database: Database): NoteTypeRecord[] {
  const col = rows(database, 'select models from col limit 1')[0]
  if (!col) throw new Error('The Anki collection has no col row.')
  const models = parseJson<Record<string, LegacyModel>>(text(col.models), 'note type')
  return Object.entries(models).map(([key, model]) => {
    const ankiId = String(model.id ?? key)
    const noteType: NoteTypeRecord = {
      id: appId('notetype', ankiId),
      ankiId,
      name: model.name || `Note type ${ankiId}`,
      kind: model.type === 1 ? 'cloze' : 'standard',
      fields: (model.flds ?? []).map((field, index) => ({
        id: `field:anki:${ankiId}:${field.ord ?? index}`,
        name: field.name || `Field ${index + 1}`,
        ordinal: field.ord ?? index,
        isSortField: (field.ord ?? index) === (model.sortf ?? 0),
      })),
      templates: (model.tmpls ?? []).map((template, index) => ({
        id: `template:anki:${ankiId}:${template.ord ?? index}`,
        name: template.name || `Card ${index + 1}`,
        ordinal: template.ord ?? index,
        frontHtml: template.qfmt ?? '',
        backHtml: template.afmt ?? '',
        browserFrontHtml: template.bqfmt,
        browserBackHtml: template.bafmt,
        learningRole: 'generic',
      })),
      css: model.css ?? '',
      sortFieldOrdinal: model.sortf ?? 0,
      source: 'anki_import',
      modifiedAtSeconds: model.mod,
      updateSequenceNumber: model.usn,
    }
    assignVocabularyRoles(noteType)
    return noteType
  })
}

function assignVocabularyRoles(noteType: NoteTypeRecord): void {
  const fields = new Set(noteType.fields.map((field) => field.name))
  const signature = ['StableID', 'Target', 'Reading', 'PrintPrompt', 'MakeReading', 'MakeListening', 'MakeProduction']
  if (!signature.every((name) => fields.has(name))) return
  for (const template of noteType.templates) {
    const source = `${template.name}\n${template.frontHtml}`.toLowerCase()
    if (/print\s*[→>-]+\s*sound|makereading/.test(source)) template.learningRole = 'print_to_sound'
    else if (/listening\s*[→>-]+\s*lexeme|makelistening/.test(source)) template.learningRole = 'listening_to_lexeme'
    else if (/anchored\s*production|makeproduction/.test(source)) template.learningRole = 'anchored_production'
  }
}

function modernDecks(database: Database): DeckRecord[] {
  const configs = new Map(rows(database, 'select id, config from deck_config').map((row) => [text(row.id), blob(row.config)]))
  // Anki declares a custom `unicase` collation that sql.js does not register.
  // Ordering by the numeric ID avoids invoking that collation while preserving every row.
  return rows(database, 'select id, name, mtime_secs, usn, common, kind from decks order by id').map((row) => {
    const kindBytes = blob(row.kind)
    const kind = decodeProto(kindBytes)
    const normalBytes = protoBytes(kind, 1)
    const normal = normalBytes ? decodeProto(normalBytes) : undefined
    const configId = normal ? String(protoVarint(normal, 1)) : undefined
    const desiredRetentionOverride = normal ? protoFloat32(normal, 10) : undefined
    const configBytes = configId ? configs.get(configId) : undefined
    const config = configBytes ? decodeProto(configBytes) : undefined
    const fsrsConfig = config ? modernFsrsParameters(config) : undefined
    return {
      id: appId('deck', text(row.id)),
      ankiId: text(row.id),
      name: text(row.name).replaceAll('\x1f', '::'),
      descriptionHtml: normal ? protoString(normal, 4) : '',
      modifiedAtSeconds: number(row.mtime_secs),
      updateSequenceNumber: number(row.usn),
      rawCommonBase64: bytesToBase64(blob(row.common)),
      rawKindBase64: bytesToBase64(kindBytes),
      importedConfig: config ? {
        desiredRetention: desiredRetentionOverride ?? protoFloat32(config, 37),
        fsrsParameters: fsrsConfig?.parameters,
        fsrsParameterSource: fsrsConfig?.source,
        raw: { configId, desiredRetentionOverride, fsrsParameterSource: fsrsConfig?.source, base64: bytesToBase64(configBytes!) },
      } : undefined,
    }
  })
}

function modernFsrsParameters(config: ReturnType<typeof decodeProto>): { parameters?: number[]; source: FsrsParameterSource } {
  const fields: Array<{ field: number; source: FsrsParameterSource }> = [
    { field: 6, source: 'fsrs6' },
    { field: 5, source: 'fsrs5' },
    { field: 3, source: 'fsrs4' },
  ]
  for (const candidate of fields) {
    const raw = config.get(candidate.field) ?? []
    if (raw.some((value) => !(value instanceof Uint8Array) || value.byteLength % 4 !== 0)) {
      return { source: 'invalid' }
    }
    const parameters = protoPackedFloat32(config, candidate.field)
    if (parameters.length) return { parameters, source: candidate.source }
  }
  // Anki intentionally permits all parameter vectors to be empty. In that
  // state FSRS is constructed with an empty parameter slice, which means the
  // library's current default FSRS parameters are used.
  return { source: 'anki_default' }
}

interface LegacyDeck { id?: number; name?: string; desc?: string; mod?: number; usn?: number }

function legacyDecks(database: Database): DeckRecord[] {
  const col = rows(database, 'select decks, dconf from col limit 1')[0]
  if (!col) throw new Error('The Anki collection has no deck metadata.')
  const decks = parseJson<Record<string, LegacyDeck>>(text(col.decks), 'deck')
  const rawConfig = parseJson<unknown>(text(col.dconf), 'deck configuration')
  return Object.entries(decks).map(([key, deck]) => ({
    id: appId('deck', String(deck.id ?? key)),
    ankiId: String(deck.id ?? key),
    name: deck.name || `Deck ${key}`,
    descriptionHtml: deck.desc ?? '',
    modifiedAtSeconds: deck.mod,
    updateSequenceNumber: deck.usn,
    importedConfig: { raw: rawConfig },
  }))
}

function parseCardData(raw: string): Record<string, unknown> {
  if (!raw) return {}
  try {
    const value = JSON.parse(raw)
    return typeof value === 'object' && value !== null ? value : {}
  } catch {
    return {}
  }
}

function cardState(type: number): CardRecord['state'] {
  return type === 1 ? 'learning' : type === 2 ? 'review' : type === 3 ? 'relearning' : 'new'
}

function configScalar(value: SqlValue | undefined): unknown {
  if (value === null || value === undefined) return undefined
  const raw = value instanceof Uint8Array ? new TextDecoder().decode(value) : String(value)
  try {
    return JSON.parse(raw)
  } catch {
    return raw
  }
}

function ankiTimingSource(database: Database): AnkiTimingSource {
  const col = rows(database, 'select * from col limit 1')[0]
  if (!col) throw new Error('The Anki collection has no col row.')
  const config: Record<string, unknown> = {}
  if ('conf' in col && text(col.conf).trim()) {
    const parsed = parseJson<Record<string, unknown>>(text(col.conf), 'collection configuration')
    Object.assign(config, parsed)
  }
  const tables = new Set(rows(database, "select name from sqlite_master where type='table'").map((row) => text(row.name)))
  if (tables.has('config')) {
    for (const row of rows(database, 'select key, val from config')) config[text(row.KEY ?? row.key)] = configScalar(row.val)
  }
  const numeric = (key: string): number | undefined => {
    const value = Number(config[key])
    return Number.isFinite(value) ? value : undefined
  }
  return {
    creationSeconds: number(col.crt),
    schedulerVersion: numeric('schedVer') ?? 1,
    creationOffsetMinutesWest: numeric('creationOffset'),
    rolloverHour: numeric('rollover') ?? 4,
  }
}

function importNotesAndCards(database: Database, noteTypes: NoteTypeRecord[], decks: DeckRecord[], now: Date): { notes: NoteRecord[]; cards: CardRecord[]; reviews: CollectionReviewRecord[] } {
  const noteTypeByAnkiId = new Map(noteTypes.map((noteType) => [noteType.ankiId!, noteType]))
  const deckByAnkiId = new Map(decks.map((deck) => [deck.ankiId!, deck]))
  const timing = ankiTimingSource(database)
  const notes = rows(database, 'select * from notes order by id').map((row): NoteRecord => {
    const noteType = noteTypeByAnkiId.get(text(row.mid))
    if (!noteType) throw new Error(`Note ${text(row.id)} references missing note type ${text(row.mid)}.`)
    const fields = text(row.flds).split('\x1f')
    const stableField = noteType.fields.find((field) => field.name === 'StableID')
    return {
      id: appId('note', text(row.id)),
      ankiId: text(row.id),
      ankiGuid: text(row.guid),
      noteTypeId: noteType.id,
      fields,
      tags: text(row.tags).trim().split(/\s+/).filter(Boolean),
      sortField: text(row.sfld),
      stableId: stableField ? fields[stableField.ordinal]?.trim() || undefined : undefined,
      checksum: number(row.csum),
      flags: number(row.flags),
      source: 'anki_import',
      rawData: text(row.data),
      modifiedAtSeconds: number(row.mod),
      updateSequenceNumber: number(row.usn),
    }
  })
  const noteByAnkiId = new Map(notes.map((note) => [note.ankiId!, note]))
  let cards = rows(database, 'select * from cards order by id').map((row): CardRecord => {
    const note = noteByAnkiId.get(text(row.nid))
    if (!note) throw new Error(`Card ${text(row.id)} references missing note ${text(row.nid)}.`)
    const noteType = noteTypes.find((candidate) => candidate.id === note.noteTypeId)!
    const ordinal = number(row.ord)
    const template = noteType.templates.find((candidate) => candidate.ordinal === ordinal)
    if (!template) throw new Error(`Card ${text(row.id)} references missing template ordinal ${ordinal}.`)
    const deck = deckByAnkiId.get(text(row.did))
    if (!deck) throw new Error(`Card ${text(row.id)} references missing deck ${text(row.did)}.`)
    const queue = number(row.queue)
    const type = number(row.type)
    const rawData = text(row.data)
    const data = parseCardData(rawData)
    const id = appId('card', text(row.id))
    const rawDue = number(row.due)
    const originalDue = number(row.odue)
    const originalDeckNumber = number(row.odid)
    const originalDeckId = originalDeckNumber !== 0 ? String(originalDeckNumber) : undefined
    const due = interpretAnkiDue({ cardType: type, queue, due: rawDue, originalDue, originalDeckId, timing, now })
    const decisionField = noteType.fields.find((field) => field.name === 'ListeningDecision')
    const explicitlyAdaptive = template.learningRole === 'listening_to_lexeme' && decisionField && note.fields[decisionField.ordinal] === 'adaptive'
    return {
      id,
      ankiId: text(row.id),
      noteId: note.id,
      deckId: deck.id,
      templateId: template.id,
      templateOrdinal: ordinal,
      learningRole: template.learningRole,
      state: cardState(type),
      userSuspended: queue === -1,
      sessionBuried: false,
      importedBuried: queue === -2 || queue === -3,
      dormantByPedagogy: Boolean(type === 0 && explicitlyAdaptive),
      dueAt: due.dueAt.toISOString(),
      dueSort: due.dueAt.getTime(),
      flags: number(row.flags),
      modifiedAtSeconds: number(row.mod),
      updateSequenceNumber: number(row.usn),
      importedScheduling: {
        dueKind: due.dueKind,
        effectiveDue: due.effectiveDue,
        newPosition: due.newPosition,
        dueInterpretationExact: due.exact,
        dueInterpretationReason: due.reason,
        timing,
        cardType: type,
        queue,
        due: rawDue,
        intervalDays: number(row.ivl),
        easeFactorPermille: number(row.factor),
        repetitions: number(row.reps),
        lapses: number(row.lapses),
        remainingSteps: number(row.left),
        originalDue,
        originalDeckId,
        rawData,
        memoryState: typeof data.s === 'number' && typeof data.d === 'number' ? { stability: data.s, difficulty: data.d } : undefined,
        desiredRetention: typeof data.dr === 'number' ? data.dr : undefined,
        decay: typeof data.decay === 'number' ? data.decay : undefined,
        lastReviewTimeSeconds: typeof data.lrt === 'number' ? data.lrt : undefined,
        lastReviewTimeSource: typeof data.lrt === 'number' ? 'card_data' : undefined,
        customData: typeof data.cd === 'string' ? data.cd : undefined,
      },
      fsrsState: type === 0 ? createSchedulerState(id, due.dueAt).card : undefined,
      promptRequiredMedia: [],
      missingPromptMedia: [],
      supplementaryMedia: [],
      generationFingerprint: `${note.id}::${template.id}`,
      source: 'anki_import',
    }
  })
  const cardByAnkiId = new Map(cards.map((card) => [card.ankiId!, card]))
  const reviewRows = rows(database, 'select * from revlog order by id')
  const latestSchedulingReviewSeconds = new Map<string, number>()
  for (const row of reviewRows) {
    const ease = number(row.ease)
    const reviewKind = number(row.type)
    const easeFactor = number(row.factor)
    // Mirrors Anki's RevlogEntry::has_rating_and_affects_scheduling(): manual
    // rows have ease=0, while filtered/cram rows with factor=0 do not alter the
    // normal scheduler. The remaining rated entries are valid last-review
    // evidence when older card.data does not contain `lrt`.
    if (ease > 0 && !(reviewKind === 3 && easeFactor === 0)) {
      latestSchedulingReviewSeconds.set(text(row.cid), number(row.id) / 1000)
    }
  }
  cards = cards.map((card) => {
    const imported = card.importedScheduling
    if (!imported || imported.lastReviewTimeSeconds || card.state === 'new') return card
    const lastReviewTimeSeconds = card.ankiId ? latestSchedulingReviewSeconds.get(card.ankiId) : undefined
    if (!lastReviewTimeSeconds) return card
    return {
      ...card,
      importedScheduling: { ...imported, lastReviewTimeSeconds, lastReviewTimeSource: 'revlog' },
    }
  })
  const reviews = reviewRows.map((row): CollectionReviewRecord => {
    const card = cardByAnkiId.get(text(row.cid))
    if (!card) throw new Error(`Review ${text(row.id)} references missing card ${text(row.cid)}.`)
    const note = notes.find((candidate) => candidate.id === card.noteId)!
    return {
      eventId: `review:anki:${text(row.id)}`,
      cardId: card.id,
      noteId: note.id,
      noteTypeId: note.noteTypeId,
      templateId: card.templateId,
      stableId: note.stableId,
      learningRole: card.learningRole,
      reviewedAt: new Date(number(row.id)).toISOString(),
      rating: Math.min(4, Math.max(0, number(row.ease))) as 0 | 1 | 2 | 3 | 4,
      interval: number(row.ivl),
      previousInterval: number(row.lastIvl),
      easeFactorPermille: number(row.factor),
      responseTimeMs: number(row.time),
      reviewKind: number(row.type),
      source: 'anki_import',
      rawAnkiReviewId: text(row.id),
    }
  })
  return { notes, cards, reviews }
}

async function importMedia(files: Record<string, Uint8Array>, modern: boolean, now: Date): Promise<MediaAssetRecord[]> {
  const manifest = files.media
  if (!manifest) return []
  const entries = modern
    ? decodeModernMediaManifest(decompressZstd(manifest)).map((entry) => ({ index: String(entry.archiveIndex), name: entry.name, size: entry.byteSize }))
    : Object.entries(parseJson<Record<string, string>>(new TextDecoder().decode(manifest), 'media manifest')).map(([index, name]) => ({ index, name, size: files[index]?.byteLength ?? 0 }))
  const assets: MediaAssetRecord[] = []
  for (const entry of entries) {
    const archivedBytes = files[entry.index]
    if (!archivedBytes) throw new Error(`Media manifest references missing archive member ${entry.index} (${entry.name}).`)
    const bytes = modern ? decompressZstd(archivedBytes) : archivedBytes
    if (entry.size && bytes.byteLength !== entry.size) throw new Error(`Media byte-size mismatch for ${entry.name} at archive member ${entry.index}: expected ${entry.size}, found ${bytes.byteLength}.`)
    const digest = await sha256(bytes)
    assets.push({
      id: mediaAssetId(entry.name, digest),
      filename: entry.name,
      mimeType: mediaMime(entry.name),
      byteSize: bytes.byteLength,
      sha256: digest,
      blob: new Blob([new Uint8Array(bytes)], { type: mediaMime(entry.name) }),
      importedAt: now.toISOString(),
      provenance: 'anki_import',
      bindings: [],
    })
  }
  return assets
}

function mediaMime(filename: string): string {
  const extension = filename.split('.').pop()?.toLowerCase()
  return ({ mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg', wav: 'audio/wav', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml' } as Record<string, string>)[extension ?? ''] ?? 'application/octet-stream'
}

export function importedCardExactness(card: CardRecord, deck: DeckRecord | undefined, now = new Date()): { exact: boolean; missingMemory: boolean; invalidParameters: boolean } {
  const imported = card.importedScheduling
  if (!imported) return { exact: false, missingMemory: card.state !== 'new', invalidParameters: card.state !== 'new' }
  const dueExact = imported.dueInterpretationExact === true
  const dueShapeValid = Number.isFinite(Date.parse(card.dueAt)) && card.dueSort === Date.parse(card.dueAt)
  const retention = imported.desiredRetention ?? deck?.importedConfig?.desiredRetention
  const weights = deck?.importedConfig?.fsrsParameters
  const parameterSource = deck?.importedConfig?.fsrsParameterSource
  const usesAnkiDefaults = parameterSource === 'anki_default' && weights === undefined
  const hasSupportedCustomParameters = Boolean(weights && [17, 19, 21].includes(weights.length) && weights.every((value) => Number.isFinite(value)))
  const invalidParameters = parameterSource === 'invalid' || (!usesAnkiDefaults && !hasSupportedCustomParameters)
  const retentionValid = Number.isFinite(retention) && retention! >= 0.75 && retention! <= 0.99
  if (card.state === 'new') {
    const exact = dueExact
      && imported.dueKind === 'new_position'
      && Number.isFinite(imported.newPosition)
      && imported.newPosition! >= 0
      && Number.isInteger(imported.repetitions) && imported.repetitions >= 0
      && Number.isInteger(imported.lapses) && imported.lapses >= 0
      && retentionValid
      && !invalidParameters
      && dueShapeValid
    return { exact, missingMemory: false, invalidParameters }
  }
  const memory = imported.memoryState
  const missingMemory = !memory
  const lastReviewRequired = card.state === 'review' || card.state === 'relearning' || imported.repetitions > 0
  const lastReview = imported.lastReviewTimeSeconds
  const valid = Boolean(
    dueExact
    && dueShapeValid
    && memory
    && Number.isFinite(memory.stability) && memory.stability >= 0
    && Number.isFinite(memory.difficulty) && memory.difficulty >= 1 && memory.difficulty <= 10
    && retentionValid
    && !invalidParameters
    && Number.isInteger(imported.repetitions) && imported.repetitions >= 0
    && Number.isInteger(imported.lapses) && imported.lapses >= 0
    && Number.isFinite(imported.intervalDays) && imported.intervalDays >= 0
    && (!lastReviewRequired || (Number.isFinite(lastReview) && lastReview! > 0 && lastReview! * 1000 <= now.getTime() + 86_400_000))
  )
  return { exact: valid, missingMemory, invalidParameters }
}

function makeReport(filename: string, version: ImportValidationReport['packageVersion'], collectionFilename: string, snapshot: CollectionSnapshot, validation: CollectionValidationResult, now: Date): ImportValidationReport {
  const importedScheduling = snapshot.cards.filter((card) => card.importedScheduling)
  const schedulingAudit = importedScheduling.map((card) => ({ card, result: importedCardExactness(card, snapshot.decks.find((deck) => deck.id === card.deckId), now) }))
  const matureAudit = schedulingAudit.filter(({ card }) => card.state !== 'new')
  const inexact = schedulingAudit.filter(({ result }) => !result.exact).length
  const hasHistory = snapshot.reviewEvents.some((event) => event.source === 'anki_import')
  const relevant = importedScheduling.filter((card) => card.state !== 'new')
  const exact = hasHistory && schedulingAudit.every(({ result }) => result.exact)
  const schedulingFidelity: ImportValidationReport['schedulingFidelity'] = !hasHistory
    ? 'absent'
    : exact
      ? 'exact'
      : inexact
        ? 'approximate'
        : 'preserved_initial_state'
  const warnings: string[] = [...validation.warnings]
  if (!hasHistory) warnings.push('Scheduling history was not included in this package.')
  if (hasHistory && !exact) warnings.push('The imported state and history are preserved, but one or more cards have scheduling semantics, filtered-deck state, FSRS memory, or configuration that cannot be continued exactly.')
  const roleAssignments = { generic: 0, print_to_sound: 0, listening_to_lexeme: 0, anchored_production: 0 } satisfies Record<LearningRole, number>
  snapshot.cards.forEach((card) => roleAssignments[card.learningRole]++)
  return {
    filename,
    packageVersion: version,
    detectedCollectionFilename: collectionFilename,
    decks: snapshot.decks.length,
    noteTypes: snapshot.noteTypes.length,
    notes: snapshot.notes.length,
    cards: snapshot.cards.length,
    reviewLogEntries: snapshot.reviewEvents.length,
    mediaFiles: snapshot.media.length,
    suspendedCards: snapshot.cards.filter((card) => card.userSuspended).length,
    buriedCards: snapshot.cards.filter((card) => card.sessionBuried || card.importedBuried).length,
    newCards: snapshot.cards.filter((card) => card.state === 'new').length,
    learningCards: snapshot.cards.filter((card) => card.state === 'learning').length,
    reviewCards: snapshot.cards.filter((card) => card.state === 'review').length,
    reconstructedCards: relevant.filter((card) => card.importedScheduling?.memoryState).length,
    inexactCards: inexact,
    exactMatureCards: matureAudit.filter(({ result }) => result.exact).length,
    missingMemoryStateCards: matureAudit.filter(({ result }) => result.missingMemory).length,
    invalidParameterCards: matureAudit.filter(({ result }) => result.invalidParameters).length,
    relearningCards: snapshot.cards.filter((card) => card.state === 'relearning').length,
    dueStateSummary: Object.fromEntries(['new', 'learning', 'review', 'relearning'].map((state) => [state, snapshot.cards.filter((card) => card.state === state).length])),
    schedulingHistoryIncluded: hasHistory,
    schedulingFidelity,
    warnings,
    errors: validation.errors,
    roleAssignments,
    canCommit: validation.errors.length === 0,
    canEnterLive: validation.errors.length === 0 && schedulingFidelity === 'exact',
  }
}

export async function decodeAnkiPackage(file: File | { name: string; bytes: Uint8Array }, now = new Date()): Promise<ValidatedCollectionImport> {
  const bytes = file instanceof File ? new Uint8Array(await file.arrayBuffer()) : file.bytes
  const filename = file.name
  const files = await unzipArchive(bytes)
  const detected = detectPackage(files)
  let collectionBytes = files[detected.collectionFilename]
  if (!collectionBytes) throw new Error(`Missing ${detected.collectionFilename}.`)
  if (detected.compressed) {
    collectionBytes = decompressZstd(collectionBytes)
  }
  const SQL = await getSql()
  let database: Database
  try {
    database = new SQL.Database(collectionBytes)
  } catch {
    throw new Error(`The ${detected.collectionFilename} payload is not a readable SQLite collection.`)
  }
  try {
    const requiredTables = new Set(rows(database, "select name from sqlite_master where type='table'").map((row) => text(row.name)))
    for (const table of ['col', 'notes', 'cards', 'revlog']) if (!requiredTables.has(table)) throw new Error(`Anki collection is missing required table ${table}.`)
    const modern = detected.version === 'modern-21b'
    const noteTypes = modern ? modernNoteTypes(database) : legacyNoteTypes(database)
    const decks = modern ? modernDecks(database) : legacyDecks(database)
    const { notes, cards, reviews } = importNotesAndCards(database, noteTypes, decks, now)
    const importedMedia = await importMedia(files, modern, now)
    const matchedMedia = importedMedia.length
      ? await matchMediaFiles({
        files: await Promise.all(importedMedia.map(async (asset) => ({ filename: asset.filename, bytes: new Uint8Array(await asset.blob.arrayBuffer()), mimeType: asset.mimeType }))),
        notes,
        noteTypes,
        cards,
        now,
      })
      : undefined
    const media = importedMedia.map((asset) => ({
      ...asset,
      bindings: matchedMedia?.assets.find((matched) => matched.filename === asset.filename)?.bindings ?? [],
    }))
    const availableCards = applyMediaAvailability({ cards, notes, noteTypes, assets: media })
    const settings: CollectionSettings = {
      id: 'settings',
      requestedRetention: 0.9,
      typingEnabled: true,
      productionFuzzEnabled: true,
      mediaNamingRules: ['{stableId}_word.{ext}', '{stableId}_listening.{ext}', '{cardId}.{ext}'],
      installationMode: 'unmigrated',
      installationReason: 'Awaiting scheduling-fidelity validation.',
      updatedAt: now.toISOString(),
    }
    const metadata: CollectionMetadata = {
      id: 'collection',
      schemaVersion: DATABASE_SCHEMA_VERSION,
      collectionId: crypto.randomUUID(),
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      sourcePackage: { filename, packageVersion: detected.version, importedAt: now.toISOString(), schedulingFidelity: 'absent' },
    }
    const snapshot: CollectionSnapshot = { metadata, settings, decks, noteTypes, notes, cards: availableCards, reviewEvents: reviews, activations: [], migrations: [], media }
    const validation = await validateCollectionSnapshot(snapshot)
    const report = makeReport(filename, detected.version, detected.collectionFilename, snapshot, validation, now)
    snapshot.metadata.sourcePackage!.schedulingFidelity = report.schedulingFidelity
    snapshot.settings.installationMode = report.canEnterLive ? 'live' : 'unmigrated'
    snapshot.settings.installationReason = report.canEnterLive
      ? 'Validated APKG scheduling/history migration.'
      : report.schedulingFidelity === 'absent'
        ? 'Scheduling history was not included in this package.'
        : 'Imported scheduling was preserved but did not satisfy the exact live-migration gate.'
    return { snapshot, report }
  } finally {
    database.close()
  }
}
