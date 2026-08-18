import { DATABASE_SCHEMA_VERSION, DYNAMIC_LISTENING_DELAY_MS, REQUESTED_RETENTION_DEFAULT } from '../config'
import { createSchedulerState } from '../fsrs/adapter'
import { applyMediaAvailability, requiredMediaForCard } from '../collection/media'
import { deterministicCardId, mediaAssetId, normalizeFilename } from '../collection/ids'
import { reconcileGeneratedCards } from '../collection/generation'
import { frontProducesCard } from '../collection/template'
import type {
  CardRecord,
  CollectionMetadata,
  CollectionReviewRecord,
  CollectionSettings,
  CollectionSnapshot,
  DeckRecord,
  ListeningActivation,
  MediaAssetRecord,
  NativeReviewRecord,
  NoteRecord,
  NoteTypeRecord,
  ValidatedCollectionImport,
} from '../collection/types'
import type { AbilityRecord, AppSettings, FsrsStateRecord, MigrationRecord, ReviewEvent } from '../types'
import { openDatabase } from './db'
import { STORES, type StoreName } from './schema'

export interface DefaultCollectionSeed {
  decks: DeckRecord[]
  noteTypes: NoteTypeRecord[]
  notes: NoteRecord[]
  cards: CardRecord[]
  mediaFilenames: string[]
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed.'))
  })
}

function transactionComplete(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onabort = () => reject(transaction.error ?? new Error('Collection transaction was aborted.'))
    transaction.onerror = () => reject(transaction.error ?? new Error('Collection transaction failed.'))
  })
}

async function all<T>(store: StoreName): Promise<T[]> {
  const database = await openDatabase()
  return requestResult(database.transaction(store, 'readonly').objectStore(store).getAll()) as Promise<T[]>
}

async function one<T>(store: StoreName, key: IDBValidKey): Promise<T | undefined> {
  const database = await openDatabase()
  return requestResult(database.transaction(store, 'readonly').objectStore(store).get(key)) as Promise<T | undefined>
}

async function put<T>(store: StoreName, value: T): Promise<void> {
  const database = await openDatabase()
  const transaction = database.transaction(store, 'readwrite')
  transaction.objectStore(store).put(value)
  await transactionComplete(transaction)
}

function defaultSettings(now: Date): CollectionSettings {
  return {
    id: 'settings',
    requestedRetention: REQUESTED_RETENTION_DEFAULT,
    typingEnabled: true,
    productionFuzzEnabled: true,
    mediaNamingRules: ['{stableId}_word.{ext}', '{stableId}_listening.{ext}', '{cardId}.{ext}'],
    installationMode: 'unmigrated',
    installationReason: 'No trusted personal scheduling migration exists.',
    updatedAt: now.toISOString(),
  }
}

async function loadDefaultMedia(filenames: string[], now: Date): Promise<MediaAssetRecord[]> {
  const assets: MediaAssetRecord[] = []
  const batches = Array.from({ length: Math.ceil(filenames.length / 16) }, (_, index) => filenames.slice(index * 16, index * 16 + 16))
  for (const batch of batches) {
    const loaded = await Promise.all(batch.map(async (filename) => {
      const response = await fetch(`${import.meta.env.BASE_URL}media/${encodeURIComponent(filename).replaceAll('%2F', '/')}`)
      if (!response.ok) return undefined
      const blob = await response.blob()
      const bytes = new Uint8Array(await blob.arrayBuffer())
      const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (byte) => byte.toString(16).padStart(2, '0')).join('')
      return {
        id: mediaAssetId(filename, digest),
        filename,
        mimeType: blob.type || 'application/octet-stream',
        byteSize: blob.size,
        sha256: digest,
        blob,
        importedAt: now.toISOString(),
        provenance: 'default' as const,
        bindings: [],
      }
    }))
    for (const asset of loaded) {
      if (asset) assets.push(asset)
    }
  }
  return assets
}

function bindExactMediaFields(assets: MediaAssetRecord[], notes: NoteRecord[], noteTypes: NoteTypeRecord[]): MediaAssetRecord[] {
  const noteTypeById = new Map(noteTypes.map((noteType) => [noteType.id, noteType]))
  return assets.map((asset) => {
    if (asset.bindings.length) return asset
    const filename = normalizeFilename(asset.filename)
    const bindings = notes.flatMap((note) => {
      const noteType = noteTypeById.get(note.noteTypeId)
      if (!noteType) return []
      return noteType.fields.flatMap((field) => {
        const value = normalizeFilename((note.fields[field.ordinal] ?? '').replace(/^\[sound:|]$/gi, ''))
        if (value !== filename) return []
        return [{ noteId: note.id, fieldName: field.name, kind: field.name.toLowerCase().includes('listening') ? 'listening' as const : 'word' as const, matchedBy: 'exact_field' as const }]
      })
    })
    return bindings.length ? { ...asset, bindings } : asset
  })
}

async function backfillMediaBindings(): Promise<void> {
  const [assets, notes, noteTypes] = await Promise.all([
    all<MediaAssetRecord>(STORES.mediaAssets),
    all<NoteRecord>(STORES.notes),
    all<NoteTypeRecord>(STORES.noteTypes),
  ])
  if (!assets.some((asset) => asset.bindings.length === 0 && /\.(?:mp3|m4a|aac|ogg|oga|wav|webm|flac)$/i.test(asset.filename))) return
  const updated = bindExactMediaFields(assets, notes, noteTypes)
  const changed = updated.filter((asset, index) => asset.bindings.length !== assets[index]?.bindings.length)
  if (!changed.length) return
  const database = await openDatabase()
  const transaction = database.transaction(STORES.mediaAssets, 'readwrite')
  changed.forEach((asset) => transaction.objectStore(STORES.mediaAssets).put(asset))
  await transactionComplete(transaction)
}

function migratePhase1Reviews(events: ReviewEvent[], cards: CardRecord[], notes: NoteRecord[]): NativeReviewRecord[] {
  const cardByAbility = new Map<string, CardRecord>()
  const noteByStable = new Map(notes.map((note) => [note.stableId, note]))
  for (const card of cards) {
    const note = notes.find((candidate) => candidate.id === card.noteId)
    if (note?.stableId) cardByAbility.set(`${note.stableId}:${card.learningRole}`, card)
  }
  return events.flatMap((event) => {
    const card = cardByAbility.get(event.abilityId)
    const note = noteByStable.get(event.lexemeStableId)
    if (!card || !note) return []
    return [{
      eventId: event.eventId,
      cardId: card.id,
      noteId: note.id,
      noteTypeId: note.noteTypeId,
      templateId: card.templateId,
      stableId: note.stableId,
      learningRole: card.learningRole,
      presentedAt: event.presentedAt,
      answerRevealedAt: event.answerRevealedAt,
      gradedAt: event.gradedAt,
      responseLatencyMs: event.responseLatencyMs,
      rating: event.rating,
      schedulerStateBefore: event.schedulerStateBefore,
      schedulerStateAfter: event.schedulerStateAfter,
      nextDueAt: event.calculatedNextDueAt,
      typedResponse: event.typedResponse,
      typedAssessment: event.typedAssessment,
      hintEvents: event.hints.map((hint) => ({ type: hint.type, at: hint.requestedAt })),
      assistedRetrieval: event.retrievalAssisted,
      promptModality: event.promptModality,
      source: 'phase1_migration' as const,
    }]
  })
}

export async function initializeCollection(seed: DefaultCollectionSeed, now = new Date()): Promise<void> {
  const existing = await one<CollectionMetadata>(STORES.metadata, 'collection')
  if (existing) {
    await backfillMediaBindings()
    return
  }
  const [oldAbilities, oldStates, oldEvents, oldSettings] = await Promise.all([
    all<AbilityRecord>(STORES.abilities),
    all<FsrsStateRecord>(STORES.fsrsStates),
    all<ReviewEvent>(STORES.reviewEvents),
    one<AppSettings>(STORES.settings, 'settings'),
  ])
  const media = bindExactMediaFields(await loadDefaultMedia(seed.mediaFilenames, now), seed.notes, seed.noteTypes)
  const stateByAbility = new Map(oldStates.map((state) => [state.abilityId, state]))
  const cards = applyMediaAvailability({
    cards: seed.cards.map((card) => {
      const note = seed.notes.find((candidate) => candidate.id === card.noteId)
      const abilityId = note?.stableId ? `${note.stableId}:${card.learningRole}` : ''
      const old = stateByAbility.get(abilityId)
      return old ? { ...card, fsrsState: old.card, dueAt: old.card.due, dueSort: Date.parse(old.card.due), source: 'phase1_migration' as const } : card
    }),
    notes: seed.notes,
    noteTypes: seed.noteTypes,
    assets: media,
  })
  const hadPhase1 = oldAbilities.length > 0 || oldEvents.length > 0
  const settings: CollectionSettings = {
    ...defaultSettings(now),
    requestedRetention: oldSettings?.requestedRetention ?? REQUESTED_RETENTION_DEFAULT,
    typingEnabled: oldSettings?.typingEnabled ?? true,
    installationReason: hadPhase1
      ? 'Phase 1 content and history were migrated without declaring a trusted Anki scheduling migration.'
      : 'Default content is installed; personal scheduling remains unmigrated.',
  }
  const metadata: CollectionMetadata = {
    id: 'collection',
    schemaVersion: DATABASE_SCHEMA_VERSION,
    collectionId: crypto.randomUUID(),
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  }
  const migratedEvents = migratePhase1Reviews(oldEvents, cards, seed.notes)
  const database = await openDatabase()
  const transaction = database.transaction([
    STORES.decks, STORES.noteTypes, STORES.notes, STORES.cards, STORES.mediaAssets,
    STORES.reviewEvents, STORES.settings, STORES.metadata, STORES.migrations,
  ], 'readwrite')
  seed.decks.forEach((value) => transaction.objectStore(STORES.decks).put(value))
  seed.noteTypes.forEach((value) => transaction.objectStore(STORES.noteTypes).put(value))
  seed.notes.forEach((value) => transaction.objectStore(STORES.notes).put(value))
  cards.forEach((value) => transaction.objectStore(STORES.cards).put(value))
  media.forEach((value) => transaction.objectStore(STORES.mediaAssets).put(value))
  transaction.objectStore(STORES.reviewEvents).clear()
  migratedEvents.forEach((value) => transaction.objectStore(STORES.reviewEvents).put(value))
  transaction.objectStore(STORES.settings).put(settings)
  transaction.objectStore(STORES.metadata).put(metadata)
  transaction.objectStore(STORES.migrations).put({
    id: 'database-2-general-collection',
    appliedAt: now.toISOString(),
    fromVersion: hadPhase1 ? 1 : 0,
    toVersion: DATABASE_SCHEMA_VERSION,
    note: hadPhase1
      ? `Migrated Phase 1 into Note Type → Note → Card; preserved ${migratedEvents.length} review events.`
      : 'Installed the default generic collection.',
  })
  await transactionComplete(transaction)
}

export async function getCollectionSnapshot(options: { includeMedia?: boolean; testOverlay?: boolean } = {}): Promise<CollectionSnapshot> {
  const [metadata, settings, decks, noteTypes, notes, persistentCards, reviewEvents, activations, migrations, media, testCards, testEvents] = await Promise.all([
    one<CollectionMetadata>(STORES.metadata, 'collection'),
    one<CollectionSettings>(STORES.settings, 'settings'),
    all<DeckRecord>(STORES.decks),
    all<NoteTypeRecord>(STORES.noteTypes),
    all<NoteRecord>(STORES.notes),
    all<CardRecord>(STORES.cards),
    all<CollectionReviewRecord>(STORES.reviewEvents),
    all<ListeningActivation>(STORES.activations),
    all<MigrationRecord>(STORES.migrations),
    options.includeMedia === false ? Promise.resolve([]) : all<MediaAssetRecord>(STORES.mediaAssets),
    all<CardRecord>(STORES.testCards),
    all<NativeReviewRecord>(STORES.testReviewEvents),
  ])
  if (!metadata || !settings) throw new Error('The collection has not been initialized.')
  const useTest = options.testOverlay !== false && settings.installationMode === 'test'
  return {
    metadata,
    settings,
    decks,
    noteTypes,
    notes,
    cards: useTest ? testCards : persistentCards,
    reviewEvents: useTest ? [...reviewEvents, ...testEvents] : reviewEvents,
    activations,
    migrations,
    media,
  }
}

const COLLECTION_STORES: StoreName[] = [
  STORES.decks, STORES.noteTypes, STORES.notes, STORES.cards, STORES.mediaAssets,
  STORES.reviewEvents, STORES.activations, STORES.settings, STORES.metadata,
  STORES.migrations, STORES.testCards, STORES.testReviewEvents,
]

export async function replaceCollection(imported: ValidatedCollectionImport): Promise<void> {
  if (!imported.report.canCommit) throw new Error('The validated import report contains errors; replacement was refused.')
  const database = await openDatabase()
  const transaction = database.transaction(COLLECTION_STORES, 'readwrite')
  COLLECTION_STORES.forEach((store) => transaction.objectStore(store).clear())
  const snapshot = imported.snapshot
  snapshot.decks.forEach((value) => transaction.objectStore(STORES.decks).put(value))
  snapshot.noteTypes.forEach((value) => transaction.objectStore(STORES.noteTypes).put(value))
  snapshot.notes.forEach((value) => transaction.objectStore(STORES.notes).put(value))
  snapshot.cards.forEach((value) => transaction.objectStore(STORES.cards).put(value))
  snapshot.media.forEach((value) => transaction.objectStore(STORES.mediaAssets).put(value))
  snapshot.reviewEvents.forEach((value) => transaction.objectStore(STORES.reviewEvents).put(value))
  snapshot.activations.forEach((value) => transaction.objectStore(STORES.activations).put(value))
  snapshot.migrations.forEach((value) => transaction.objectStore(STORES.migrations).put(value))
  transaction.objectStore(STORES.settings).put(snapshot.settings)
  transaction.objectStore(STORES.metadata).put(snapshot.metadata)
  await transactionComplete(transaction)
}

export async function saveSettings(settings: CollectionSettings): Promise<void> {
  await put(STORES.settings, settings)
}

export async function enterTestMode(): Promise<void> {
  const [cards, settings] = await Promise.all([all<CardRecord>(STORES.cards), one<CollectionSettings>(STORES.settings, 'settings')])
  if (!settings) throw new Error('Settings are missing.')
  const database = await openDatabase()
  const transaction = database.transaction([STORES.testCards, STORES.testReviewEvents, STORES.settings], 'readwrite')
  transaction.objectStore(STORES.testCards).clear()
  cards.forEach((card) => transaction.objectStore(STORES.testCards).put(structuredClone(card)))
  transaction.objectStore(STORES.testReviewEvents).clear()
  transaction.objectStore(STORES.settings).put({
    ...settings,
    installationMode: 'test',
    installationReason: 'Disposable reviewer sandbox; reviews are isolated from live history.',
    preTestInstallationMode: settings.installationMode === 'test' ? settings.preTestInstallationMode ?? 'unmigrated' : settings.installationMode,
    preTestInstallationReason: settings.installationMode === 'test' ? settings.preTestInstallationReason ?? settings.installationReason : settings.installationReason,
    updatedAt: new Date().toISOString(),
  })
  await transactionComplete(transaction)
}

export async function leaveTestMode(): Promise<void> {
  const settings = await one<CollectionSettings>(STORES.settings, 'settings')
  if (!settings) throw new Error('Settings are missing.')
  const database = await openDatabase()
  const transaction = database.transaction([STORES.testCards, STORES.testReviewEvents, STORES.settings], 'readwrite')
  transaction.objectStore(STORES.testCards).clear()
  transaction.objectStore(STORES.testReviewEvents).clear()
  const { preTestInstallationMode, preTestInstallationReason, ...rest } = settings
  transaction.objectStore(STORES.settings).put({
    ...rest,
    installationMode: preTestInstallationMode ?? 'unmigrated',
    installationReason: preTestInstallationReason ?? 'Disposable test history was discarded; permanent Study remains locked.',
    updatedAt: new Date().toISOString(),
  })
  await transactionComplete(transaction)
}

export async function unburySessionCards(scope: 'persistent' | 'test' | 'all' = 'all'): Promise<void> {
  const stores = scope === 'all'
    ? [STORES.cards, STORES.testCards]
    : [scope === 'test' ? STORES.testCards : STORES.cards]
  const database = await openDatabase()
  const transaction = database.transaction(stores, 'readwrite')
  for (const storeName of stores) {
    const store = transaction.objectStore(storeName)
    const cards = await requestResult(store.getAll()) as CardRecord[]
    cards.filter((card) => card.availability === 'buried_session').forEach((card) => store.put({ ...card, availability: 'active' }))
  }
  await transactionComplete(transaction)
}

export async function commitCardReview(cardBefore: CardRecord, cardAfter: CardRecord, event: NativeReviewRecord, mode: 'test' | 'live'): Promise<void> {
  const cardStore = mode === 'test' ? STORES.testCards : STORES.cards
  const eventStore = mode === 'test' ? STORES.testReviewEvents : STORES.reviewEvents
  const database = await openDatabase()
  const transaction = database.transaction([cardStore, eventStore], 'readwrite')
  const current = await requestResult(transaction.objectStore(cardStore).get(cardBefore.id)) as CardRecord | undefined
  if (!current || JSON.stringify(current) !== JSON.stringify(cardBefore)) {
    transaction.abort()
    throw new Error('Card state changed in another tab; the review was not saved.')
  }
  transaction.objectStore(cardStore).put(cardAfter)
  transaction.objectStore(eventStore).add(event)
  await transactionComplete(transaction)
}

export async function saveNote(note: NoteRecord): Promise<void> {
  const [noteType, cards, decks, media] = await Promise.all([
    one<NoteTypeRecord>(STORES.noteTypes, note.noteTypeId),
    all<CardRecord>(STORES.cards),
    all<DeckRecord>(STORES.decks),
    all<MediaAssetRecord>(STORES.mediaAssets),
  ])
  if (!noteType) throw new Error('Selected note type no longer exists.')
  if (note.fields.length !== noteType.fields.length) throw new Error('Field values do not match the note type.')
  const existing = cards.filter((card) => card.noteId === note.id)
  const generated = applyMediaAvailability({
    cards: reconcileGeneratedCards({ notes: [note], noteTypes: [noteType], decks, existingCards: existing, defaultDeckId: decks[0]?.id ?? 'deck:default' }),
    notes: [note],
    noteTypes: [noteType],
    assets: media,
  })
  const database = await openDatabase()
  const transaction = database.transaction([STORES.notes, STORES.cards], 'readwrite')
  transaction.objectStore(STORES.notes).put({ ...note, modifiedAtSeconds: Math.floor(Date.now() / 1000) })
  const generatedIds = new Set(generated.map((card) => card.id))
  existing.filter((card) => !generatedIds.has(card.id)).forEach((card) => transaction.objectStore(STORES.cards).delete(card.id))
  generated.forEach((card) => transaction.objectStore(STORES.cards).put(card))
  await transactionComplete(transaction)
}

export async function deleteNote(noteId: string): Promise<void> {
  const cards = (await all<CardRecord>(STORES.cards)).filter((card) => card.noteId === noteId)
  const database = await openDatabase()
  const transaction = database.transaction([STORES.notes, STORES.cards], 'readwrite')
  transaction.objectStore(STORES.notes).delete(noteId)
  cards.forEach((card) => transaction.objectStore(STORES.cards).delete(card.id))
  await transactionComplete(transaction)
}

export async function saveNoteType(noteType: NoteTypeRecord, allowRemovedTemplates = false): Promise<void> {
  const [existing, notes, cards, decks, media] = await Promise.all([
    one<NoteTypeRecord>(STORES.noteTypes, noteType.id),
    all<NoteRecord>(STORES.notes),
    all<CardRecord>(STORES.cards),
    all<DeckRecord>(STORES.decks),
    all<MediaAssetRecord>(STORES.mediaAssets),
  ])
  const removed = existing?.templates.filter((template) => !noteType.templates.some((candidate) => candidate.id === template.id)) ?? []
  if (removed.length && !allowRemovedTemplates) throw new Error('Removing a template deletes its generated cards. Confirm the destructive operation first.')
  const affectedNotes = notes.filter((note) => note.noteTypeId === noteType.id)
  const removedIds = new Set(removed.map((template) => template.id))
  const remappedNotes = existing ? affectedNotes.map((note) => {
    const oldValueByFieldId = new Map(existing.fields.map((field) => [field.id, note.fields[field.ordinal] ?? '']))
    const fields = noteType.fields.map((field) => oldValueByFieldId.get(field.id) ?? '')
    const stableField = noteType.fields.find((field) => field.name === 'StableID')
    return { ...note, fields, stableId: stableField ? fields[stableField.ordinal]?.trim() || undefined : undefined, sortField: fields[noteType.sortFieldOrdinal] ?? fields[0] ?? '' }
  }) : []
  const affectedNoteIds = new Set(affectedNotes.map((note) => note.id))
  const affectedCards = cards.filter((card) => affectedNoteIds.has(card.noteId) && !removedIds.has(card.templateId))
  const reconciledCards = applyMediaAvailability({
    cards: reconcileGeneratedCards({ notes: remappedNotes, noteTypes: [noteType], decks, existingCards: affectedCards, defaultDeckId: decks[0]?.id ?? 'deck:default' }),
    notes: remappedNotes,
    noteTypes: [noteType],
    assets: media,
  })
  const database = await openDatabase()
  const transaction = database.transaction([STORES.noteTypes, STORES.notes, STORES.cards], 'readwrite')
  transaction.objectStore(STORES.noteTypes).put(noteType)
  remappedNotes.forEach((note) => transaction.objectStore(STORES.notes).put(note))
  const reconciledIds = new Set(reconciledCards.map((card) => card.id))
  cards.filter((card) => affectedNoteIds.has(card.noteId) && !reconciledIds.has(card.id)).forEach((card) => transaction.objectStore(STORES.cards).delete(card.id))
  reconciledCards.forEach((card) => transaction.objectStore(STORES.cards).put(card))
  await transactionComplete(transaction)
}

export async function deleteNoteType(noteTypeId: string): Promise<void> {
  const [notes, cards] = await Promise.all([all<NoteRecord>(STORES.notes), all<CardRecord>(STORES.cards)])
  const affectedNotes = notes.filter((note) => note.noteTypeId === noteTypeId)
  const affectedNoteIds = new Set(affectedNotes.map((note) => note.id))
  const database = await openDatabase()
  const transaction = database.transaction([STORES.noteTypes, STORES.notes, STORES.cards], 'readwrite')
  transaction.objectStore(STORES.noteTypes).delete(noteTypeId)
  affectedNotes.forEach((note) => transaction.objectStore(STORES.notes).delete(note.id))
  cards.filter((card) => affectedNoteIds.has(card.noteId)).forEach((card) => transaction.objectStore(STORES.cards).delete(card.id))
  await transactionComplete(transaction)
}

export async function saveCard(card: CardRecord): Promise<void> {
  await put(STORES.cards, card)
}

export async function saveMediaAssets(assets: MediaAssetRecord[]): Promise<CardRecord[]> {
  const snapshot = await getCollectionSnapshot({ includeMedia: true, testOverlay: false })
  const byFilename = new Map(snapshot.media.map((asset) => [asset.filename.toLocaleLowerCase('en-US'), asset]))
  assets.forEach((asset) => byFilename.set(asset.filename.toLocaleLowerCase('en-US'), asset))
  const media = [...byFilename.values()]
  const cards = applyMediaAvailability({ cards: snapshot.cards, notes: snapshot.notes, noteTypes: snapshot.noteTypes, assets: media })
  const database = await openDatabase()
  const transaction = database.transaction([STORES.mediaAssets, STORES.cards], 'readwrite')
  for (const asset of assets) {
    snapshot.media
      .filter((existing) => existing.id !== asset.id && existing.filename.toLocaleLowerCase('en-US') === asset.filename.toLocaleLowerCase('en-US'))
      .forEach((existing) => transaction.objectStore(STORES.mediaAssets).delete(existing.id))
  }
  assets.forEach((asset) => transaction.objectStore(STORES.mediaAssets).put(asset))
  cards.forEach((card) => transaction.objectStore(STORES.cards).put(card))
  await transactionComplete(transaction)
  return cards
}

export async function deleteMediaAsset(id: string): Promise<void> {
  const asset = await one<MediaAssetRecord>(STORES.mediaAssets, id)
  if (!asset) return
  const snapshot = await getCollectionSnapshot({ includeMedia: true, testOverlay: false })
  const remaining = snapshot.media.filter((candidate) => candidate.id !== id)
  const cards = applyMediaAvailability({ cards: snapshot.cards, notes: snapshot.notes, noteTypes: snapshot.noteTypes, assets: remaining })
  const database = await openDatabase()
  const transaction = database.transaction([STORES.mediaAssets, STORES.cards], 'readwrite')
  transaction.objectStore(STORES.mediaAssets).delete(id)
  cards.forEach((card) => transaction.objectStore(STORES.cards).put(card))
  await transactionComplete(transaction)
}

export async function activateListening(noteId: string, now = new Date(), mode: 'test' | 'live' = 'live'): Promise<{ status: 'activated' | 'already_active'; card: CardRecord }> {
  const snapshot = await getCollectionSnapshot({ includeMedia: true, testOverlay: mode === 'test' })
  const note = snapshot.notes.find((candidate) => candidate.id === noteId)
  if (!note) throw new Error('The note no longer exists.')
  const noteType = snapshot.noteTypes.find((candidate) => candidate.id === note.noteTypeId)
  if (!noteType) throw new Error('The note type no longer exists.')
  const template = noteType.templates.find((candidate) => candidate.learningRole === 'listening_to_lexeme')
  if (!template) throw new Error('This note type has no Listening → Lexeme template.')
  let card = snapshot.cards.find((candidate) => candidate.noteId === note.id && candidate.learningRole === 'listening_to_lexeme')
  if (card?.activationRequestedAt) return { status: 'already_active', card }
  const adaptiveField = noteType.fields.find((field) => field.name === 'ListeningDecision')
  const adaptive = adaptiveField && note.fields[adaptiveField.ordinal] === 'adaptive'
  if (!card && !frontProducesCard({ note, noteType, template }) && !adaptive) throw new Error('The listening template generation rule does not create a card for this note.')
  const target = new Date(now.getTime() + DYNAMIC_LISTENING_DELAY_MS)
  if (!card) {
    const id = deterministicCardId(note.id, template.id)
    card = {
      id, noteId: note.id, deckId: snapshot.decks[0]!.id, templateId: template.id, templateOrdinal: template.ordinal,
      learningRole: 'listening_to_lexeme', state: 'new', availability: 'active', dueAt: target.toISOString(), dueSort: target.getTime(),
      flags: 0, fsrsState: createSchedulerState(id, target).card, requiredMedia: [], generationFingerprint: `${note.id}::${template.id}`, source: note.source,
    }
  }
  const requiredMedia = requiredMediaForCard(card, note, noteType)
  const available = new Set(snapshot.media.map((asset) => asset.filename.toLocaleLowerCase('en-US')))
  const blocked = requiredMedia.some((filename) => !available.has(filename.toLocaleLowerCase('en-US')))
  card = {
    ...card,
    availability: blocked ? 'blocked_missing_media' : 'active',
    dueAt: target.toISOString(),
    dueSort: target.getTime(),
    targetedInterventionDueAt: target.toISOString(),
    activationRequestedAt: now.toISOString(),
    requiredMedia,
  }
  const activation: ListeningActivation = {
    id: `activation:${card.id}`,
    noteId: note.id,
    stableId: note.stableId,
    cardId: card.id,
    requestedAt: now.toISOString(),
    targetDueAt: target.toISOString(),
    source: 'manual_print_sound_need',
  }
  const database = await openDatabase()
  const cardStore = mode === 'test' ? STORES.testCards : STORES.cards
  const stores = mode === 'test' ? [cardStore] : [cardStore, STORES.activations]
  const transaction = database.transaction(stores, 'readwrite')
  transaction.objectStore(cardStore).put(card)
  if (mode === 'live') transaction.objectStore(STORES.activations).put(activation)
  await transactionComplete(transaction)
  return { status: 'activated', card }
}
