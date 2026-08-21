import {
  CANONICAL_SOURCE_SHA256,
  CANONICAL_SOURCE_VERSION,
  DATABASE_SCHEMA_VERSION,
  REQUESTED_RETENTION_DEFAULT,
} from '../config'
import {
  createDynamicListeningAbility,
  createInitialAbilities,
} from '../domain/abilities'
import { createSchedulerState } from '../fsrs/adapter'
import type {
  AbilityRecord,
  AppSettings,
  CanonicalLexeme,
  FsrsStateRecord,
  LearnerBackup,
  ListeningActivationRecord,
  MetadataRecord,
  MigrationRecord,
  ReviewEvent,
} from '../types'
import { DATABASE_NAME, STORES, type StoreName } from './schema'

let databasePromise: Promise<IDBDatabase> | null = null

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed.'))
  })
}

function transactionComplete(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onabort = () =>
      reject(transaction.error ?? new Error('IndexedDB transaction was aborted.'))
    transaction.onerror = () =>
      reject(transaction.error ?? new Error('IndexedDB transaction failed.'))
  })
}

export function openDatabase(): Promise<IDBDatabase> {
  if (databasePromise) return databasePromise
  databasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_SCHEMA_VERSION)
    request.onupgradeneeded = () => {
      const database = request.result
      const transaction = request.transaction
      if (!transaction) throw new Error('Missing upgrade transaction.')

      const lexemes = database.objectStoreNames.contains(STORES.lexemes)
        ? transaction.objectStore(STORES.lexemes)
        : database.createObjectStore(STORES.lexemes, { keyPath: 'StableID' })
      if (!lexemes.indexNames.contains('Number')) lexemes.createIndex('Number', 'Number')

      const abilities = database.objectStoreNames.contains(STORES.abilities)
        ? transaction.objectStore(STORES.abilities)
        : database.createObjectStore(STORES.abilities, { keyPath: 'id' })
      if (!abilities.indexNames.contains('stableId')) {
        abilities.createIndex('stableId', 'stableId')
      }
      if (!abilities.indexNames.contains('type')) abilities.createIndex('type', 'type')

      const states = database.objectStoreNames.contains(STORES.fsrsStates)
        ? transaction.objectStore(STORES.fsrsStates)
        : database.createObjectStore(STORES.fsrsStates, { keyPath: 'abilityId' })
      if (!states.indexNames.contains('due')) states.createIndex('due', 'card.due')

      const events = database.objectStoreNames.contains(STORES.reviewEvents)
        ? transaction.objectStore(STORES.reviewEvents)
        : database.createObjectStore(STORES.reviewEvents, { keyPath: 'eventId' })
      if (!events.indexNames.contains('abilityId')) {
        events.createIndex('abilityId', 'abilityId')
      }
      if (!events.indexNames.contains('stableId')) {
        events.createIndex('stableId', 'lexemeStableId')
      }
      if (!events.indexNames.contains('gradedAt')) {
        events.createIndex('gradedAt', 'gradedAt')
      }

      const activations = database.objectStoreNames.contains(STORES.activations)
        ? transaction.objectStore(STORES.activations)
        : database.createObjectStore(STORES.activations, { keyPath: 'id' })
      if (!activations.indexNames.contains('stableId')) {
        activations.createIndex('stableId', 'stableId')
      }

      if (!database.objectStoreNames.contains(STORES.settings)) {
        database.createObjectStore(STORES.settings, { keyPath: 'id' })
      }
      if (!database.objectStoreNames.contains(STORES.migrations)) {
        database.createObjectStore(STORES.migrations, { keyPath: 'id' })
      }
      if (!database.objectStoreNames.contains(STORES.metadata)) {
        database.createObjectStore(STORES.metadata, { keyPath: 'id' })
      }

      const decks = database.objectStoreNames.contains(STORES.decks)
        ? transaction.objectStore(STORES.decks)
        : database.createObjectStore(STORES.decks, { keyPath: 'id' })
      if (!decks.indexNames.contains('name')) decks.createIndex('name', 'name')

      const noteTypes = database.objectStoreNames.contains(STORES.noteTypes)
        ? transaction.objectStore(STORES.noteTypes)
        : database.createObjectStore(STORES.noteTypes, { keyPath: 'id' })
      if (!noteTypes.indexNames.contains('name')) noteTypes.createIndex('name', 'name')

      const notes = database.objectStoreNames.contains(STORES.notes)
        ? transaction.objectStore(STORES.notes)
        : database.createObjectStore(STORES.notes, { keyPath: 'id' })
      if (!notes.indexNames.contains('noteTypeId')) notes.createIndex('noteTypeId', 'noteTypeId')
      if (!notes.indexNames.contains('stableId')) notes.createIndex('stableId', 'stableId')

      const cards = database.objectStoreNames.contains(STORES.cards)
        ? transaction.objectStore(STORES.cards)
        : database.createObjectStore(STORES.cards, { keyPath: 'id' })
      if (!cards.indexNames.contains('noteId')) cards.createIndex('noteId', 'noteId')
      if (!cards.indexNames.contains('deckId')) cards.createIndex('deckId', 'deckId')
      if (!cards.indexNames.contains('dueSort')) cards.createIndex('dueSort', 'dueSort')
      if (!cards.indexNames.contains('availability')) cards.createIndex('availability', 'availability')

      const mediaAssets = database.objectStoreNames.contains(STORES.mediaAssets)
        ? transaction.objectStore(STORES.mediaAssets)
        : database.createObjectStore(STORES.mediaAssets, { keyPath: 'id' })
      if (!mediaAssets.indexNames.contains('filename')) mediaAssets.createIndex('filename', 'filename', { unique: false })

      if (!database.objectStoreNames.contains(STORES.testCards)) {
        database.createObjectStore(STORES.testCards, { keyPath: 'id' })
      }
      if (!database.objectStoreNames.contains(STORES.testReviewEvents)) {
        database.createObjectStore(STORES.testReviewEvents, { keyPath: 'eventId' })
      }

      if (!database.objectStoreNames.contains(STORES.syncState)) {
        database.createObjectStore(STORES.syncState, { keyPath: 'id' })
      }
      const outbox = database.objectStoreNames.contains(STORES.syncOutbox)
        ? transaction.objectStore(STORES.syncOutbox)
        : database.createObjectStore(STORES.syncOutbox, { keyPath: 'mutationId' })
      if (!outbox.indexNames.contains('createdAt')) outbox.createIndex('createdAt', 'createdAt')
      const conflicts = database.objectStoreNames.contains(STORES.syncConflicts)
        ? transaction.objectStore(STORES.syncConflicts)
        : database.createObjectStore(STORES.syncConflicts, { keyPath: 'id' })
      if (!conflicts.indexNames.contains('createdAt')) conflicts.createIndex('createdAt', 'createdAt')

      if (!database.objectStoreNames.contains(STORES.collectionCache)) {
        database.createObjectStore(STORES.collectionCache, { keyPath: 'id' })
      }
      const mediaStage = database.objectStoreNames.contains(STORES.syncMediaStage)
        ? transaction.objectStore(STORES.syncMediaStage)
        : database.createObjectStore(STORES.syncMediaStage, { keyPath: 'id' })
      if (!mediaStage.indexNames.contains('ownerId')) mediaStage.createIndex('ownerId', 'ownerId')
      if (!mediaStage.indexNames.contains('collectionId')) mediaStage.createIndex('collectionId', 'collectionId')
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => {
      databasePromise = null
      reject(request.error ?? new Error('Unable to open IndexedDB.'))
    }
    request.onblocked = () => {
      databasePromise = null
      reject(new Error('Database upgrade is blocked by another open tutor tab.'))
    }
  })
  return databasePromise
}

export async function initializeDatabase(
  lexemes: CanonicalLexeme[],
  now = new Date(),
): Promise<void> {
  const database = await openDatabase()
  const transaction = database.transaction(
    [
      STORES.lexemes,
      STORES.abilities,
      STORES.fsrsStates,
      STORES.settings,
      STORES.migrations,
      STORES.metadata,
    ],
    'readwrite',
  )
  const metadata = transaction.objectStore(STORES.metadata)
  const canonical = (await requestResult(
    metadata.get('canonical'),
  )) as MetadataRecord | undefined
  const installation = (await requestResult(
    metadata.get('installation'),
  )) as MetadataRecord | undefined

  const canonicalValue = canonical?.value as
    | { sourceVersion?: string; sourceSha256?: string }
    | undefined
  if (
    canonicalValue?.sourceVersion !== CANONICAL_SOURCE_VERSION ||
    canonicalValue?.sourceSha256 !== CANONICAL_SOURCE_SHA256
  ) {
    const lexemeStore = transaction.objectStore(STORES.lexemes)
    lexemeStore.clear()
    lexemes.forEach((lexeme) => lexemeStore.put(lexeme))
    metadata.put({
      id: 'canonical',
      value: {
        sourceVersion: CANONICAL_SOURCE_VERSION,
        sourceSha256: CANONICAL_SOURCE_SHA256,
        lexemeCount: lexemes.length,
        lexicalSchemaVersion: 1,
      },
    } satisfies MetadataRecord)
    transaction.objectStore(STORES.migrations).put({
      id: `canonical-${CANONICAL_SOURCE_VERSION}`,
      appliedAt: now.toISOString(),
      fromVersion: canonical ? DATABASE_SCHEMA_VERSION : 0,
      toVersion: DATABASE_SCHEMA_VERSION,
      note: 'Seeded the canonical lexical store from the generated v2.3 asset.',
    } satisfies MigrationRecord)
  }

  if (!installation) {
    const abilities = createInitialAbilities(lexemes, now)
    const abilityStore = transaction.objectStore(STORES.abilities)
    const stateStore = transaction.objectStore(STORES.fsrsStates)
    for (const ability of abilities) {
      abilityStore.add(ability)
      stateStore.add(
        createSchedulerState(ability.id, new Date(ability.firstDueAt ?? now)),
      )
    }
    transaction.objectStore(STORES.settings).put({
      id: 'settings',
      requestedRetention: REQUESTED_RETENTION_DEFAULT,
      typingEnabled: true,
      updatedAt: now.toISOString(),
    } satisfies AppSettings)
    metadata.put({
      id: 'installation',
      value: {
        status: 'unmigrated',
        createdAt: now.toISOString(),
        databaseSchemaVersion: DATABASE_SCHEMA_VERSION,
      },
    } satisfies MetadataRecord)
    transaction.objectStore(STORES.migrations).put({
      id: 'database-1-initial',
      appliedAt: now.toISOString(),
      fromVersion: 0,
      toVersion: DATABASE_SCHEMA_VERSION,
      note: 'Created a fresh, explicitly unmigrated learner state.',
    } satisfies MigrationRecord)
  }
  await transactionComplete(transaction)
}

async function getAll<T>(store: StoreName): Promise<T[]> {
  const database = await openDatabase()
  const transaction = database.transaction(store, 'readonly')
  return requestResult(transaction.objectStore(store).getAll()) as Promise<T[]>
}

export async function getStudySnapshot(): Promise<{
  abilities: AbilityRecord[]
  states: FsrsStateRecord[]
  lexemes: CanonicalLexeme[]
}> {
  const [abilities, states, lexemes] = await Promise.all([
    getAll<AbilityRecord>(STORES.abilities),
    getAll<FsrsStateRecord>(STORES.fsrsStates),
    getAll<CanonicalLexeme>(STORES.lexemes),
  ])
  return { abilities, states, lexemes }
}

export async function getSettings(): Promise<AppSettings> {
  const database = await openDatabase()
  const transaction = database.transaction(STORES.settings, 'readonly')
  const settings = (await requestResult(
    transaction.objectStore(STORES.settings).get('settings'),
  )) as AppSettings | undefined
  if (!settings) throw new Error('Tutor settings are missing.')
  return settings
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  const database = await openDatabase()
  const transaction = database.transaction(STORES.settings, 'readwrite')
  transaction.objectStore(STORES.settings).put(settings)
  await transactionComplete(transaction)
}

export async function commitReview(
  event: ReviewEvent,
  stateAfter: FsrsStateRecord,
): Promise<void> {
  const database = await openDatabase()
  const transaction = database.transaction(
    [STORES.fsrsStates, STORES.reviewEvents],
    'readwrite',
  )
  const stateStore = transaction.objectStore(STORES.fsrsStates)
  const current = (await requestResult(
    stateStore.get(event.abilityId),
  )) as FsrsStateRecord | undefined
  if (!current) {
    transaction.abort()
    throw new Error('Scheduler state disappeared before grading.')
  }
  if (JSON.stringify(current.card) !== JSON.stringify(event.schedulerStateBefore)) {
    transaction.abort()
    throw new Error('Scheduler state changed in another tab; the review was not saved.')
  }
  stateStore.put(stateAfter)
  transaction.objectStore(STORES.reviewEvents).add(event)
  await transactionComplete(transaction)
}

export type ListeningActivationResult =
  | { status: 'activated'; ability: AbilityRecord }
  | { status: 'already_active'; ability: AbilityRecord }
  | { status: 'unavailable'; reason: string }

export async function activateListening(
  lexeme: CanonicalLexeme,
  availableMedia: ReadonlySet<string>,
  activatedAt = new Date(),
): Promise<ListeningActivationResult> {
  const database = await openDatabase()
  const transaction = database.transaction(
    [STORES.abilities, STORES.fsrsStates, STORES.activations],
    'readwrite',
  )
  const ability = createDynamicListeningAbility(lexeme, activatedAt)
  const abilityStore = transaction.objectStore(STORES.abilities)
  const existing = (await requestResult(
    abilityStore.get(ability.id),
  )) as AbilityRecord | undefined
  if (existing?.active) {
    await transactionComplete(transaction)
    return { status: 'already_active', ability: existing }
  }
  if (lexeme.ListeningDecision !== 'adaptive') {
    transaction.abort()
    return {
      status: 'unavailable',
      reason:
        lexeme.ListeningDecision === 'none'
          ? 'The canonical source marks a separate listening prompt as unsuitable.'
          : 'A canonical listening ability should already exist for this lexeme.',
    }
  }
  if (!lexeme.WordAudioFilename || !availableMedia.has(lexeme.WordAudioFilename)) {
    transaction.abort()
    return {
      status: 'unavailable',
      reason: `Canonical audio is unavailable: ${lexeme.WordAudioFilename || 'no filename'}`,
    }
  }

  abilityStore.put(ability)
  transaction
    .objectStore(STORES.fsrsStates)
    .put(createSchedulerState(ability.id, new Date(ability.firstDueAt!)))
  transaction.objectStore(STORES.activations).add({
    id: crypto.randomUUID(),
    stableId: lexeme.StableID,
    abilityId: ability.id,
    activatedAt: activatedAt.toISOString(),
    firstDueAt: ability.firstDueAt!,
    origin: 'manual_print_sound_need',
  } satisfies ListeningActivationRecord)
  await transactionComplete(transaction)
  return { status: 'activated', ability }
}

export async function exportLearnerBackup(): Promise<LearnerBackup> {
  const [abilities, fsrsStates, reviewEvents, activations, settings, migrations, metadata] =
    await Promise.all([
      getAll<AbilityRecord>(STORES.abilities),
      getAll<FsrsStateRecord>(STORES.fsrsStates),
      getAll<ReviewEvent>(STORES.reviewEvents),
      getAll<ListeningActivationRecord>(STORES.activations),
      getAll<AppSettings>(STORES.settings),
      getAll<MigrationRecord>(STORES.migrations),
      getAll<MetadataRecord>(STORES.metadata),
    ])
  return {
    format: 'japanese-lexical-tutor-backup',
    backupVersion: 1,
    databaseSchemaVersion: DATABASE_SCHEMA_VERSION,
    canonicalSourceVersion: CANONICAL_SOURCE_VERSION,
    exportedAt: new Date().toISOString(),
    learnerState: {
      abilities,
      fsrsStates,
      reviewEvents,
      activations,
      settings,
      migrations,
      installationMetadata: metadata.filter((record) => record.id === 'installation'),
    },
  }
}

export async function importLearnerBackup(backup: LearnerBackup): Promise<void> {
  const database = await openDatabase()
  const transaction = database.transaction(
    [
      STORES.abilities,
      STORES.fsrsStates,
      STORES.reviewEvents,
      STORES.activations,
      STORES.settings,
      STORES.migrations,
      STORES.metadata,
    ],
    'readwrite',
  )
  for (const storeName of [
    STORES.abilities,
    STORES.fsrsStates,
    STORES.reviewEvents,
    STORES.activations,
    STORES.settings,
    STORES.migrations,
  ]) {
    transaction.objectStore(storeName).clear()
  }
  transaction.objectStore(STORES.metadata).delete('installation')

  const dataByStore: [StoreName, unknown[]][] = [
    [STORES.abilities, backup.learnerState.abilities],
    [STORES.fsrsStates, backup.learnerState.fsrsStates],
    [STORES.reviewEvents, backup.learnerState.reviewEvents],
    [STORES.activations, backup.learnerState.activations],
    [STORES.settings, backup.learnerState.settings],
    [STORES.migrations, backup.learnerState.migrations],
    [STORES.metadata, backup.learnerState.installationMetadata],
  ]
  dataByStore.forEach(([storeName, records]) => {
    const store = transaction.objectStore(storeName)
    records.forEach((record) => store.add(record))
  })
  await transactionComplete(transaction)
}

export async function clearLocalDeviceData(): Promise<void> {
  const database = await databasePromise?.catch(() => null)
  database?.close()
  databasePromise = null
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DATABASE_NAME)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error('Local database deletion was blocked. Close other open tutor tabs and try again.'))
  })
}

export async function __resetDatabaseForTests(): Promise<void> {
  await clearLocalDeviceData()
}

export async function __closeDatabaseForTests(): Promise<void> {
  const database = await databasePromise?.catch(() => null)
  database?.close()
  databasePromise = null
}
