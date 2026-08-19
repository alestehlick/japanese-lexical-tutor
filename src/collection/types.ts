import type { SerializedFsrsCard, TypedAssessment } from '../types'
import type { MigrationRecord } from '../types'

export type InstallationMode = 'unmigrated' | 'test' | 'live'
export type LearningRole =
  | 'generic'
  | 'print_to_sound'
  | 'listening_to_lexeme'
  | 'anchored_production'
export type CardState = 'new' | 'learning' | 'review' | 'relearning'
export type FsrsParameterSource = 'fsrs6' | 'fsrs5' | 'fsrs4' | 'anki_default' | 'invalid'
export type CardOperationalStatus =
  | 'active'
  | 'suspended_by_user'
  | 'buried_session'
  | 'buried_import'
  | 'dormant_by_pedagogy'
  | 'blocked_missing_media'
  | 'archived'

export interface AnkiIdentity {
  ankiId?: string
  modifiedAtSeconds?: number
  updateSequenceNumber?: number
}

export interface DeckRecord extends AnkiIdentity {
  id: string
  name: string
  descriptionHtml: string
  rawCommonBase64?: string
  rawKindBase64?: string
  importedConfig?: {
    desiredRetention?: number
    fsrsParameters?: number[]
    fsrsParameterSource?: FsrsParameterSource
    raw?: unknown
  }
}

export interface FieldDefinition {
  id: string
  name: string
  ordinal: number
  isSortField: boolean
  unique?: boolean
  rawConfigBase64?: string
}

export interface CardTemplate {
  id: string
  name: string
  ordinal: number
  frontHtml: string
  backHtml: string
  browserFrontHtml?: string
  browserBackHtml?: string
  learningRole: LearningRole
  modifiedAtSeconds?: number
  rawConfigBase64?: string
  archivedAt?: string
}

export interface NoteTypeRecord extends AnkiIdentity {
  id: string
  name: string
  kind: 'standard' | 'cloze'
  fields: FieldDefinition[]
  templates: CardTemplate[]
  css: string
  sortFieldOrdinal: number
  source: 'default' | 'anki_import' | 'user'
  rawConfigBase64?: string
  archivedAt?: string
}

export interface NoteRecord extends AnkiIdentity {
  id: string
  ankiGuid?: string
  noteTypeId: string
  fields: string[]
  tags: string[]
  sortField: string
  stableId?: string
  checksum?: number
  flags: number
  source: 'default' | 'anki_import' | 'user' | 'phase1_migration'
  rawData?: string
  archivedAt?: string
}

export interface ImportedSchedulingState {
  dueKind?: 'new_position' | 'unix_timestamp' | 'day' | 'unsupported'
  effectiveDue?: number
  newPosition?: number
  dueInterpretationExact?: boolean
  dueInterpretationReason?: string
  timing?: {
    creationSeconds: number
    schedulerVersion: number
    creationOffsetMinutesWest?: number
    rolloverHour: number
  }
  cardType: number
  queue: number
  due: number
  intervalDays: number
  easeFactorPermille: number
  repetitions: number
  lapses: number
  remainingSteps: number
  originalDue: number
  originalDeckId?: string
  rawData: string
  memoryState?: { stability: number; difficulty: number }
  desiredRetention?: number
  decay?: number
  lastReviewTimeSeconds?: number
  lastReviewTimeSource?: 'card_data' | 'revlog'
  customData?: string
}

export interface CardRecord extends AnkiIdentity {
  id: string
  noteId: string
  deckId: string
  templateId: string
  templateOrdinal: number
  learningRole: LearningRole
  state: CardState
  userSuspended: boolean
  sessionBuried: boolean
  importedBuried?: boolean
  dormantByPedagogy: boolean
  dueAt: string
  dueSort: number
  flags: number
  importedScheduling?: ImportedSchedulingState
  fsrsState?: SerializedFsrsCard
  targetedInterventionDueAt?: string
  activationRequestedAt?: string
  promptRequiredMedia: string[]
  missingPromptMedia: string[]
  supplementaryMedia: string[]
  manualDueOverrideAt?: string
  archivedAt?: string
  generationFingerprint: string
  source: 'default' | 'anki_import' | 'user' | 'phase1_migration'
}

export interface ImportedReviewRecord {
  eventId: string
  cardId: string
  noteId: string
  noteTypeId: string
  templateId: string
  stableId?: string
  learningRole?: LearningRole
  reviewedAt: string
  rating: 0 | 1 | 2 | 3 | 4
  interval: number
  previousInterval: number
  easeFactorPermille: number
  responseTimeMs: number
  reviewKind: number
  source: 'anki_import'
  rawAnkiReviewId: string
}

export interface NativeReviewRecord {
  eventId: string
  cardId: string
  noteId: string
  noteTypeId: string
  templateId: string
  stableId?: string
  learningRole?: LearningRole
  presentedAt: string
  answerRevealedAt: string
  gradedAt: string
  responseLatencyMs: number
  rating: 'Again' | 'Hard' | 'Good' | 'Easy'
  schedulerStateBefore: SerializedFsrsCard
  schedulerStateAfter: SerializedFsrsCard
  nextDueAt: string
  typedResponse: string | null
  typedAssessment: TypedAssessment
  hintEvents: Array<{ type: string; at: string }>
  assistedRetrieval: boolean
  promptModality: string
  source: 'web_live' | 'web_test' | 'phase1_migration'
}

export type CollectionReviewRecord = ImportedReviewRecord | NativeReviewRecord

export interface MediaBinding {
  noteId: string
  fieldName?: string
  cardId?: string
  kind: 'template_reference' | 'word' | 'listening' | 'manual'
  matchedBy: 'exact_field' | 'stable_id' | 'card_id' | 'manual'
}

export interface MediaAssetRecord {
  id: string
  filename: string
  mimeType: string
  byteSize: number
  sha256: string
  blob: Blob
  importedAt: string
  provenance: 'anki_import' | 'audio_import' | 'default' | 'backup_restore'
  bindings: MediaBinding[]
}

export interface ListeningActivation {
  id: string
  noteId: string
  stableId?: string
  cardId: string
  requestedAt: string
  targetDueAt: string
  source: 'manual_print_sound_need'
}

export interface CollectionSettings {
  id: 'settings'
  requestedRetention: number
  typingEnabled: boolean
  productionFuzzEnabled: boolean
  mediaNamingRules: string[]
  installationMode: InstallationMode
  installationReason: string
  preTestInstallationMode?: Exclude<InstallationMode, 'test'>
  preTestInstallationReason?: string
  updatedAt: string
}

export interface CollectionMetadata {
  id: 'collection'
  schemaVersion: number
  collectionId: string
  createdAt: string
  updatedAt: string
  sourcePackage?: {
    filename: string
    packageVersion: string
    importedAt: string
    schedulingFidelity: 'exact' | 'preserved_initial_state' | 'approximate' | 'absent'
  }
}

export interface CollectionSnapshot {
  metadata: CollectionMetadata
  settings: CollectionSettings
  decks: DeckRecord[]
  noteTypes: NoteTypeRecord[]
  notes: NoteRecord[]
  cards: CardRecord[]
  reviewEvents: CollectionReviewRecord[]
  activations: ListeningActivation[]
  migrations: MigrationRecord[]
  media: MediaAssetRecord[]
}

export interface ImportValidationReport {
  filename: string
  packageVersion: 'modern-21b' | 'legacy-21' | 'legacy-2'
  detectedCollectionFilename: string
  decks: number
  noteTypes: number
  notes: number
  cards: number
  reviewLogEntries: number
  mediaFiles: number
  suspendedCards: number
  buriedCards: number
  newCards: number
  learningCards: number
  reviewCards: number
  reconstructedCards: number
  inexactCards: number
  exactMatureCards: number
  missingMemoryStateCards: number
  invalidParameterCards: number
  relearningCards: number
  dueStateSummary: Record<string, number>
  schedulingHistoryIncluded: boolean
  schedulingFidelity: 'exact' | 'preserved_initial_state' | 'approximate' | 'absent'
  warnings: string[]
  errors: string[]
  roleAssignments: Record<LearningRole, number>
  canCommit: boolean
  canEnterLive: boolean
}

export interface ValidatedCollectionImport {
  snapshot: CollectionSnapshot
  report: ImportValidationReport
}

export interface BackupRestoreReport {
  kind: 'jlt_full_backup'
  filename: string
  decks: number
  noteTypes: number
  notes: number
  cards: number
  reviewEvents: number
  mediaFiles: number
  warnings: string[]
  errors: string[]
  canCommit: boolean
}

export interface ValidatedBackupRestore {
  snapshot: CollectionSnapshot
  report: BackupRestoreReport
}
