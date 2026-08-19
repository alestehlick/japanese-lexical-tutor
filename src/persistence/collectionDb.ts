import { DATABASE_SCHEMA_VERSION, DYNAMIC_LISTENING_DELAY_MS, REQUESTED_RETENTION_DEFAULT } from '../config'
import { createSchedulerState } from '../fsrs/adapter'
import { applyMediaAvailability, mediaRequirementsForCard } from '../collection/media'
import { normalizeCardState } from '../collection/cardState'
import { deterministicCardId, mediaAssetId, normalizeFilename } from '../collection/ids'
import { reconcileGeneratedCards } from '../collection/generation'
import { frontProducesCard } from '../collection/template'
import { validateCollectionSnapshot } from '../import/validation'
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
  ValidatedBackupRestore,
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

function touched(metadata: CollectionMetadata, now = new Date()): CollectionMetadata {
  return { ...metadata, schemaVersion: DATABASE_SCHEMA_VERSION, updatedAt: now.toISOString() }
}

async function migrateCollectionStateV3(metadata: CollectionMetadata): Promise<void> {
  if (metadata.schemaVersion >= 3) return
  const [cards, notes, noteTypes, media, reviews] = await Promise.all([
    all<CardRecord>(STORES.cards), all<NoteRecord>(STORES.notes), all<NoteTypeRecord>(STORES.noteTypes), all<MediaAssetRecord>(STORES.mediaAssets), all<CollectionReviewRecord>(STORES.reviewEvents),
  ])
  const reviewedIds = new Set(reviews.map((review) => review.cardId))
  const noteById = new Map(notes.map((note) => [note.id, note]))
  const typeById = new Map(noteTypes.map((type) => [type.id, type]))
  const normalized = applyMediaAvailability({ cards: cards.map((raw) => {
    const card = normalizeCardState(raw)
    const note = noteById.get(card.noteId); const type = note ? typeById.get(note.noteTypeId) : undefined
    const decision = type?.fields.find((field) => field.name === 'ListeningDecision')
    const adaptive = decision && note?.fields[decision.ordinal] === 'adaptive'
    return card.source === 'default' && card.learningRole === 'listening_to_lexeme' && card.state === 'new' && adaptive && !card.activationRequestedAt && !reviewedIds.has(card.id)
      ? { ...card, dormantByPedagogy: true }
      : card
  }), notes, noteTypes, assets: media })
  const database = await openDatabase()
  const transaction = database.transaction([STORES.cards, STORES.metadata, STORES.migrations], 'readwrite')
  normalized.forEach((card) => transaction.objectStore(STORES.cards).put(card))
  transaction.objectStore(STORES.metadata).put(touched(metadata))
  transaction.objectStore(STORES.migrations).put({
    id: 'database-3-independent-card-controls', appliedAt: new Date().toISOString(), fromVersion: metadata.schemaVersion, toVersion: 3,
    note: 'Separated suspension, session burial, pedagogical dormancy, and prompt-media blocking without changing scheduler/history state.',
  })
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

async function quarantineLegacyImportedScheduling(metadata: CollectionMetadata): Promise<void> {
  const migrationId = 'queue-aware-import-scheduling-invalidation'
  const alreadyApplied = await one<MigrationRecord>(STORES.migrations, migrationId)
  if (alreadyApplied) return
  const cards = await all<CardRecord>(STORES.cards)
  const legacyImported = cards.some((card) => card.source === 'anki_import' && card.importedScheduling && !card.importedScheduling.dueKind)
  if (!legacyImported) return
  const settings = await one<CollectionSettings>(STORES.settings, 'settings')
  if (!settings) throw new Error('Collection settings are missing.')
  const now = new Date()
  const reason = 'This APKG was imported before queue-aware Anki due migration. Re-import the current APKG before permanent Study.'
  const nextSettings: CollectionSettings = settings.installationMode === 'test'
    ? { ...settings, preTestInstallationMode: 'unmigrated', preTestInstallationReason: reason, updatedAt: now.toISOString() }
    : { ...settings, installationMode: 'unmigrated', installationReason: reason, updatedAt: now.toISOString() }
  const nextMetadata: CollectionMetadata = {
    ...touched(metadata, now),
    ...(metadata.sourcePackage ? { sourcePackage: { ...metadata.sourcePackage, schedulingFidelity: 'preserved_initial_state' } } : {}),
  }
  const database = await openDatabase()
  const transaction = database.transaction([STORES.settings, STORES.metadata, STORES.migrations], 'readwrite')
  transaction.objectStore(STORES.settings).put(nextSettings)
  transaction.objectStore(STORES.metadata).put(nextMetadata)
  transaction.objectStore(STORES.migrations).put({
    id: migrationId, appliedAt: now.toISOString(), fromVersion: metadata.schemaVersion, toVersion: DATABASE_SCHEMA_VERSION,
    note: 'Quarantined an older APKG import whose queue-dependent due semantics cannot be reconstructed safely without re-importing the source package.',
  } satisfies MigrationRecord)
  await transactionComplete(transaction)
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
    await migrateCollectionStateV3(existing)
    const currentMetadata = await one<CollectionMetadata>(STORES.metadata, 'collection') ?? existing
    await quarantineLegacyImportedScheduling(currentMetadata)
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
      const normalized = normalizeCardState(card)
      return old ? { ...normalized, fsrsState: old.card, dueAt: old.card.due, dueSort: Date.parse(old.card.due), source: 'phase1_migration' as const } : normalized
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
  const normalizedPersistentCards = persistentCards.map((card) => normalizeCardState(card))
  const normalizedTestCards = testCards.map((card) => normalizeCardState(card))
  return {
    metadata,
    settings,
    decks,
    noteTypes,
    notes,
    cards: useTest ? normalizedTestCards : normalizedPersistentCards,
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

export async function replaceCollection(imported: ValidatedCollectionImport | ValidatedBackupRestore): Promise<void> {
  if (!imported.report.canCommit) throw new Error('The validated import report contains errors; replacement was refused.')
  const validation = await validateCollectionSnapshot(imported.snapshot)
  if (validation.errors.length) throw new Error(`Collection replacement validation failed: ${validation.errors[0]}`)
  const database = await openDatabase()
  const transaction = database.transaction(COLLECTION_STORES, 'readwrite')
  COLLECTION_STORES.forEach((store) => transaction.objectStore(store).clear())
  const snapshot = { ...imported.snapshot, metadata: touched(imported.snapshot.metadata) }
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
  const metadata = await one<CollectionMetadata>(STORES.metadata, 'collection')
  if (!metadata) throw new Error('Collection metadata is missing.')
  const now = new Date()
  const database = await openDatabase()
  const transaction = database.transaction([STORES.settings, STORES.metadata], 'readwrite')
  transaction.objectStore(STORES.settings).put({ ...settings, updatedAt: now.toISOString() })
  transaction.objectStore(STORES.metadata).put(touched(metadata, now))
  await transactionComplete(transaction)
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
  const transactionStores = scope === 'test' ? stores : [...stores, STORES.metadata]
  const transaction = database.transaction(transactionStores, 'readwrite')
  let persistentChanged = false
  for (const storeName of stores) {
    const store = transaction.objectStore(storeName)
    const cards = await requestResult(store.getAll()) as CardRecord[]
    cards.filter((card) => normalizeCardState(card).sessionBuried).forEach((card) => {
      store.put({ ...normalizeCardState(card), sessionBuried: false })
      if (storeName === STORES.cards) persistentChanged = true
    })
  }
  if (persistentChanged) {
    const metadata = await requestResult(transaction.objectStore(STORES.metadata).get('collection')) as CollectionMetadata
    transaction.objectStore(STORES.metadata).put(touched(metadata))
  }
  await transactionComplete(transaction)
}

export async function commitCardReview(cardBefore: CardRecord, cardAfter: CardRecord, event: NativeReviewRecord, mode: 'test' | 'live'): Promise<void> {
  const cardStore = mode === 'test' ? STORES.testCards : STORES.cards
  const eventStore = mode === 'test' ? STORES.testReviewEvents : STORES.reviewEvents
  const database = await openDatabase()
  const stores = mode === 'live' ? [cardStore, eventStore, STORES.metadata] : [cardStore, eventStore]
  const transaction = database.transaction(stores, 'readwrite')
  const current = await requestResult(transaction.objectStore(cardStore).get(cardBefore.id)) as CardRecord | undefined
  const currentNormalized = current ? normalizeCardState(current) : undefined
  const expectedBefore = normalizeCardState(cardBefore)
  if (!currentNormalized || JSON.stringify(currentNormalized) !== JSON.stringify(expectedBefore)) {
    transaction.abort()
    throw new Error('Card state changed in another tab; the review was not saved.')
  }
  transaction.objectStore(cardStore).put(normalizeCardState(cardAfter))
  transaction.objectStore(eventStore).add(event)
  if (mode === 'live') {
    const metadata = await requestResult(transaction.objectStore(STORES.metadata).get('collection')) as CollectionMetadata
    transaction.objectStore(STORES.metadata).put(touched(metadata, new Date(event.gradedAt)))
  }
  await transactionComplete(transaction)
}

export async function saveNote(note: NoteRecord): Promise<void> {
  const [noteType, cards, decks, media, notes] = await Promise.all([
    one<NoteTypeRecord>(STORES.noteTypes, note.noteTypeId),
    all<CardRecord>(STORES.cards),
    all<DeckRecord>(STORES.decks),
    all<MediaAssetRecord>(STORES.mediaAssets),
    all<NoteRecord>(STORES.notes),
  ])
  if (!noteType) throw new Error('Selected note type no longer exists.')
  if (note.fields.length !== noteType.fields.length) throw new Error('Field values do not match the note type.')
  const stableField = noteType.fields.find((field) => field.name === 'StableID')
  const normalizedNote: NoteRecord = {
    ...note,
    stableId: stableField ? note.fields[stableField.ordinal]?.trim() || undefined : note.stableId,
    sortField: note.fields[noteType.sortFieldOrdinal] ?? note.fields[0] ?? '',
  }
  if (stableField && noteType.templates.some((template) => !template.archivedAt && template.learningRole !== 'generic')) {
    const stableId = normalizedNote.stableId
    if (!stableId) throw new Error('StableID is required for Vocabulary Japanese semantic-role mapping.')
    if (notes.some((candidate) => !candidate.archivedAt && candidate.id !== note.id && candidate.noteTypeId === note.noteTypeId && candidate.fields[stableField.ordinal]?.trim().toLocaleLowerCase() === stableId.toLocaleLowerCase())) {
      throw new Error(`StableID ${stableId} is already used by another note; semantic-role automation was refused.`)
    }
  }
  const existing = cards.filter((card) => card.noteId === normalizedNote.id)
  const generated = applyMediaAvailability({
    cards: reconcileGeneratedCards({ notes: [normalizedNote], noteTypes: [noteType], decks, existingCards: existing, defaultDeckId: decks[0]?.id ?? 'deck:default' }),
    notes: [normalizedNote],
    noteTypes: [noteType],
    assets: media,
  })
  const database = await openDatabase()
  const transaction = database.transaction([STORES.notes, STORES.cards, STORES.metadata], 'readwrite')
  const now = new Date()
  transaction.objectStore(STORES.notes).put({ ...normalizedNote, archivedAt: undefined, modifiedAtSeconds: Math.floor(now.getTime() / 1000) })
  const generatedIds = new Set(generated.map((card) => card.id))
  existing.filter((card) => !generatedIds.has(card.id) && !card.archivedAt).forEach((card) => transaction.objectStore(STORES.cards).put({ ...card, archivedAt: now.toISOString() }))
  generated.forEach((card) => transaction.objectStore(STORES.cards).put(card))
  const metadata = await requestResult(transaction.objectStore(STORES.metadata).get('collection')) as CollectionMetadata
  transaction.objectStore(STORES.metadata).put(touched(metadata, now))
  await transactionComplete(transaction)
}

export async function deleteNote(noteId: string): Promise<void> {
  const cards = (await all<CardRecord>(STORES.cards)).filter((card) => card.noteId === noteId)
  const database = await openDatabase()
  const transaction = database.transaction([STORES.notes, STORES.cards, STORES.metadata], 'readwrite')
  const now = new Date()
  const note = await requestResult(transaction.objectStore(STORES.notes).get(noteId)) as NoteRecord | undefined
  if (note) transaction.objectStore(STORES.notes).put({ ...note, archivedAt: now.toISOString() })
  cards.forEach((card) => transaction.objectStore(STORES.cards).put({ ...card, archivedAt: now.toISOString() }))
  const metadata = await requestResult(transaction.objectStore(STORES.metadata).get('collection')) as CollectionMetadata
  transaction.objectStore(STORES.metadata).put(touched(metadata, now))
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
  const fieldNames = noteType.fields.map((field) => field.name.trim())
  if (fieldNames.some((name) => !name)) throw new Error('Field names cannot be empty.')
  if (new Set(fieldNames.map((name) => name.toLocaleLowerCase())).size !== fieldNames.length) throw new Error('Field names must be unique within a note type.')
  const markedSort = noteType.fields.find((field) => field.isSortField)?.id
    ?? existing?.fields.find((field) => field.ordinal === existing.sortFieldOrdinal)?.id
    ?? noteType.fields[0]?.id
  if (!markedSort) throw new Error('A note type must have at least one field.')
  const normalizedFields = noteType.fields.map((field, ordinal) => ({ ...field, name: field.name.trim(), ordinal, isSortField: field.id === markedSort }))
  const sortFieldOrdinal = normalizedFields.findIndex((field) => field.id === markedSort)
  const incomingTemplates = noteType.templates.filter((template) => !template.archivedAt).map((template, ordinal) => ({ ...template, ordinal }))
  const removed = existing?.templates.filter((template) => !template.archivedAt && !incomingTemplates.some((candidate) => candidate.id === template.id)) ?? []
  if (removed.length && !allowRemovedTemplates) throw new Error('Removing a template archives its generated cards while preserving review history. Confirm the destructive operation first.')
  const previouslyArchived = existing?.templates.filter((template) => template.archivedAt && !incomingTemplates.some((candidate) => candidate.id === template.id)) ?? []
  const now = new Date()
  const normalizedType: NoteTypeRecord = {
    ...noteType,
    fields: normalizedFields,
    sortFieldOrdinal,
    templates: [...incomingTemplates, ...previouslyArchived, ...removed.map((template) => ({ ...template, archivedAt: now.toISOString() }))],
  }
  const affectedNotes = notes.filter((note) => note.noteTypeId === noteType.id)
  const removedIds = new Set(removed.map((template) => template.id))
  const remappedNotes = existing ? affectedNotes.map((note) => {
    const oldValueByFieldId = new Map(existing.fields.map((field) => [field.id, note.fields[field.ordinal] ?? '']))
    const fields = normalizedType.fields.map((field) => oldValueByFieldId.get(field.id) ?? '')
    const stableField = normalizedType.fields.find((field) => field.name === 'StableID')
    return { ...note, fields, stableId: stableField ? fields[stableField.ordinal]?.trim() || undefined : undefined, sortField: fields[normalizedType.sortFieldOrdinal] ?? fields[0] ?? '' }
  }) : []
  const affectedNoteIds = new Set(affectedNotes.map((note) => note.id))
  const affectedCards = cards.filter((card) => affectedNoteIds.has(card.noteId) && !removedIds.has(card.templateId))
  const reconciledCards = applyMediaAvailability({
    cards: reconcileGeneratedCards({ notes: remappedNotes, noteTypes: [normalizedType], decks, existingCards: affectedCards, defaultDeckId: decks[0]?.id ?? 'deck:default' }),
    notes: remappedNotes,
    noteTypes: [normalizedType],
    assets: media,
  })
  const database = await openDatabase()
  const transaction = database.transaction([STORES.noteTypes, STORES.notes, STORES.cards, STORES.metadata], 'readwrite')
  transaction.objectStore(STORES.noteTypes).put(normalizedType)
  remappedNotes.forEach((note) => transaction.objectStore(STORES.notes).put(note))
  const reconciledIds = new Set(reconciledCards.map((card) => card.id))
  cards.filter((card) => affectedNoteIds.has(card.noteId) && !reconciledIds.has(card.id) && !card.archivedAt).forEach((card) => transaction.objectStore(STORES.cards).put({ ...card, archivedAt: now.toISOString() }))
  reconciledCards.forEach((card) => transaction.objectStore(STORES.cards).put(card))
  const metadata = await requestResult(transaction.objectStore(STORES.metadata).get('collection')) as CollectionMetadata
  transaction.objectStore(STORES.metadata).put(touched(metadata, now))
  await transactionComplete(transaction)
}

export async function deleteNoteType(noteTypeId: string): Promise<void> {
  const [notes, cards] = await Promise.all([all<NoteRecord>(STORES.notes), all<CardRecord>(STORES.cards)])
  const affectedNotes = notes.filter((note) => note.noteTypeId === noteTypeId)
  const affectedNoteIds = new Set(affectedNotes.map((note) => note.id))
  const database = await openDatabase()
  const transaction = database.transaction([STORES.noteTypes, STORES.notes, STORES.cards, STORES.metadata], 'readwrite')
  const now = new Date()
  const noteType = await requestResult(transaction.objectStore(STORES.noteTypes).get(noteTypeId)) as NoteTypeRecord | undefined
  if (noteType) transaction.objectStore(STORES.noteTypes).put({ ...noteType, archivedAt: now.toISOString(), templates: noteType.templates.map((template) => ({ ...template, archivedAt: template.archivedAt ?? now.toISOString() })) })
  affectedNotes.forEach((note) => transaction.objectStore(STORES.notes).put({ ...note, archivedAt: now.toISOString() }))
  cards.filter((card) => affectedNoteIds.has(card.noteId)).forEach((card) => transaction.objectStore(STORES.cards).put({ ...card, archivedAt: now.toISOString() }))
  const metadata = await requestResult(transaction.objectStore(STORES.metadata).get('collection')) as CollectionMetadata
  transaction.objectStore(STORES.metadata).put(touched(metadata, now))
  await transactionComplete(transaction)
}

export type CardSaveIntent = 'state' | 'authoring'

export async function saveCard(card: CardRecord, intent: CardSaveIntent = 'state'): Promise<void> {
  const normalized = normalizeCardState(card)
  if (!Number.isFinite(Date.parse(normalized.dueAt))) throw new Error('Card due date is invalid.')
  const coherent = normalized.fsrsState ? { ...normalized, dueSort: Date.parse(normalized.dueAt), fsrsState: { ...normalized.fsrsState, due: normalized.dueAt } } : normalized
  const [metadata, settings] = await Promise.all([
    one<CollectionMetadata>(STORES.metadata, 'collection'),
    one<CollectionSettings>(STORES.settings, 'settings'),
  ])
  if (!metadata) throw new Error('Collection metadata is missing.')
  if (!settings) throw new Error('Collection settings are missing.')
  if (settings.installationMode === 'test' && intent === 'state') throw new Error('Persistent card-state edits are disabled in Test mode.')
  const database = await openDatabase()
  const transaction = database.transaction([STORES.cards, STORES.metadata], 'readwrite')
  transaction.objectStore(STORES.cards).put(coherent)
  transaction.objectStore(STORES.metadata).put(touched(metadata))
  await transactionComplete(transaction)
}

export async function saveMediaAssets(assets: MediaAssetRecord[]): Promise<CardRecord[]> {
  const snapshot = await getCollectionSnapshot({ includeMedia: true, testOverlay: false })
  const byFilename = new Map(snapshot.media.map((asset) => [asset.filename.toLocaleLowerCase('en-US'), asset]))
  assets.forEach((asset) => byFilename.set(asset.filename.toLocaleLowerCase('en-US'), asset))
  const media = [...byFilename.values()]
  const cards = applyMediaAvailability({ cards: snapshot.cards, notes: snapshot.notes, noteTypes: snapshot.noteTypes, assets: media })
  const database = await openDatabase()
  const transaction = database.transaction([STORES.mediaAssets, STORES.cards, STORES.metadata], 'readwrite')
  for (const asset of assets) {
    snapshot.media
      .filter((existing) => existing.id !== asset.id && existing.filename.toLocaleLowerCase('en-US') === asset.filename.toLocaleLowerCase('en-US'))
      .forEach((existing) => transaction.objectStore(STORES.mediaAssets).delete(existing.id))
  }
  assets.forEach((asset) => transaction.objectStore(STORES.mediaAssets).put(asset))
  cards.forEach((card) => transaction.objectStore(STORES.cards).put(card))
  transaction.objectStore(STORES.metadata).put(touched(snapshot.metadata))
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
  const transaction = database.transaction([STORES.mediaAssets, STORES.cards, STORES.metadata], 'readwrite')
  transaction.objectStore(STORES.mediaAssets).delete(id)
  cards.forEach((card) => transaction.objectStore(STORES.cards).put(card))
  transaction.objectStore(STORES.metadata).put(touched(snapshot.metadata))
  await transactionComplete(transaction)
}

export type ListeningActivationStatus = 'activated' | 'already_active' | 'manually_suspended' | 'waiting_for_audio'

export async function activateListening(noteId: string, now = new Date(), mode: 'test' | 'live' = 'live'): Promise<{ status: ListeningActivationStatus; card: CardRecord }> {
  const snapshot = await getCollectionSnapshot({ includeMedia: true, testOverlay: mode === 'test' })
  const note = snapshot.notes.find((candidate) => candidate.id === noteId)
  if (!note) throw new Error('The note no longer exists.')
  const noteType = snapshot.noteTypes.find((candidate) => candidate.id === note.noteTypeId)
  if (!noteType) throw new Error('The note type no longer exists.')
  if (note.stableId && snapshot.notes.some((candidate) => !candidate.archivedAt && candidate.id !== note.id && candidate.noteTypeId === note.noteTypeId && candidate.stableId?.toLocaleLowerCase() === note.stableId?.toLocaleLowerCase())) {
    throw new Error(`Duplicate StableID ${note.stableId}; Listening activation was refused.`)
  }
  const templates = noteType.templates.filter((candidate) => !candidate.archivedAt && candidate.learningRole === 'listening_to_lexeme')
  if (templates.length > 1) throw new Error('This note has multiple Listening → Lexeme templates; activation was refused.')
  const template = templates[0]
  if (!template) throw new Error('This note type has no Listening → Lexeme template.')
  const siblings = snapshot.cards.filter((candidate) => !candidate.archivedAt && candidate.noteId === note.id && candidate.learningRole === 'listening_to_lexeme')
  if (siblings.length > 1) throw new Error('Multiple Listening siblings exist for this note; activation was refused.')
  let card = siblings[0]
  if (card?.userSuspended) return { status: 'manually_suspended', card }
  if (card && !card.dormantByPedagogy) return { status: 'already_active', card }
  const adaptiveField = noteType.fields.find((field) => field.name === 'ListeningDecision')
  const adaptive = adaptiveField && note.fields[adaptiveField.ordinal] === 'adaptive'
  if (!card && !frontProducesCard({ note, noteType, template }) && !adaptive) throw new Error('The listening template generation rule does not create a card for this note.')
  const target = new Date(now.getTime() + DYNAMIC_LISTENING_DELAY_MS)
  if (!card) {
    const id = deterministicCardId(note.id, template.id)
    card = {
      id, noteId: note.id, deckId: snapshot.decks[0]!.id, templateId: template.id, templateOrdinal: template.ordinal,
      learningRole: 'listening_to_lexeme', state: 'new', userSuspended: false, sessionBuried: false, dormantByPedagogy: false, dueAt: target.toISOString(), dueSort: target.getTime(),
      flags: 0, fsrsState: createSchedulerState(id, target).card, promptRequiredMedia: [], missingPromptMedia: [], supplementaryMedia: [], generationFingerprint: `${note.id}::${template.id}`, source: note.source,
    }
  }
  const requirements = mediaRequirementsForCard(card, note, noteType)
  const available = new Set(snapshot.media.map((asset) => normalizeFilename(asset.filename)))
  const missingPromptMedia = requirements.promptRequiredMedia.filter((filename) => !available.has(normalizeFilename(filename)))
  const scheduler = card.fsrsState ? { ...card.fsrsState, due: target.toISOString() } : createSchedulerState(card.id, target).card
  card = {
    ...card,
    dormantByPedagogy: false,
    dueAt: target.toISOString(),
    dueSort: target.getTime(),
    fsrsState: scheduler,
    targetedInterventionDueAt: target.toISOString(),
    activationRequestedAt: now.toISOString(),
    promptRequiredMedia: requirements.promptRequiredMedia,
    missingPromptMedia,
    supplementaryMedia: requirements.supplementaryMedia,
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
  const stores = mode === 'test' ? [cardStore] : [cardStore, STORES.activations, STORES.metadata]
  const transaction = database.transaction(stores, 'readwrite')
  transaction.objectStore(cardStore).put(card)
  if (mode === 'live') {
    transaction.objectStore(STORES.activations).put(activation)
    transaction.objectStore(STORES.metadata).put(touched(snapshot.metadata, now))
  }
  await transactionComplete(transaction)
  return { status: missingPromptMedia.length ? 'waiting_for_audio' : 'activated', card }
}
