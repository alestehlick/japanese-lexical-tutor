import type { State } from 'ts-fsrs'

export interface CanonicalLexeme {
  Number: string
  StableID: string
  CorpusRank: string
  Target: string
  Reading: string
  PrintPrompt: string
  TargetDisplay: string
  POS: string
  LexicalUnitType: string
  English: string
  Cue: string
  ContextCue: string
  JapanesePhraseFrame: string
  PhraseEnglish: string
  ExampleJapaneseDisplay: string
  ExampleJapaneseTTS: string
  ExampleEnglish: string
  UsageNote: string
  ContrastSet: string
  ReadingClass: string
  ReadingMechanism: string
  Segmentation: string
  PrimaryReadingFamily: string
  FamilyStage: string
  SoundChange: string
  OrthographyStatus: string
  OrthographyVariants: string
  PitchAccent: string
  MakeReading: string
  MakeListening: string
  MakeProduction: string
  MakeMeaningRepair: string
  MakeOrthography: string
  ListeningDecision: 'word' | 'phrase' | 'adaptive' | 'none'
  ListeningMode: string
  WordAudio: string
  WordAudioFilename: string
  WordAudioText: string
  ListeningPromptText: string
  ListeningAudio: string
  ListeningAudioFilename: string
  PatternEligible: string
  PatternTriggerOrder: string
  ProductionDecision: 'yes' | 'candidate' | 'no'
  SourceRef: string
  ExtraTags: string
  QualityNote: string
  ListeningClozeFrame: string
  UsageContrastNote: string
}

export type AbilityType =
  | 'print_to_sound'
  | 'listening_to_lexeme'
  | 'anchored_production'

export type ListeningPromptMode = 'word' | 'phrase'
export type ActivationOrigin = 'canonical_initial' | 'manual_print_sound_need'

export interface AbilityRecord {
  id: string
  stableId: string
  type: AbilityType
  active: boolean
  createdAt: string
  activationOrigin: ActivationOrigin
  listeningPromptMode: ListeningPromptMode | null
  firstDueAt: string | null
}

export interface SerializedFsrsCard {
  due: string
  stability: number
  difficulty: number
  elapsed_days: number
  scheduled_days: number
  learning_steps: number
  reps: number
  lapses: number
  state: State
  last_review?: string
}

export interface FsrsStateRecord {
  abilityId: string
  card: SerializedFsrsCard
  updatedAt: string
}

export type ManualRating = 'Again' | 'Hard' | 'Good' | 'Easy'
export type TypedAssessmentKind =
  | 'not_used'
  | 'correct_reading'
  | 'correct_target'
  | 'phonological_only'
  | 'incorrect'

export interface TypedAssessment {
  kind: TypedAssessmentKind
  normalizedResponse: string
  message: string
}

export interface HintUse {
  type: 'first_kana'
  requestedAt: string
}

export type PromptModality =
  | 'visual_print'
  | 'audio_word'
  | 'audio_phrase'
  | 'english_anchor'

export interface ReviewEvent {
  eventId: string
  eventSchemaVersion: number
  lexemeStableId: string
  abilityId: string
  abilityType: AbilityType
  presentedAt: string
  answerRevealedAt: string
  schedulerReviewedAt: string
  gradedAt: string
  responseLatencyMs: number
  rating: ManualRating
  schedulerStateBefore: SerializedFsrsCard
  schedulerStateAfter: SerializedFsrsCard
  calculatedNextDueAt: string
  typingUsed: boolean
  typedResponse: string | null
  typedAssessment: TypedAssessment
  hintRequested: boolean
  hints: HintUse[]
  retrievalAssisted: boolean
  promptModality: PromptModality
  listeningPromptMode: ListeningPromptMode | null
  activationOrigin: ActivationOrigin
  appVersion: string
  appSchemaVersion: number
  canonicalSourceVersion: string
}

export interface ListeningActivationRecord {
  id: string
  stableId: string
  abilityId: string
  activatedAt: string
  firstDueAt: string
  origin: 'manual_print_sound_need'
}

export interface AppSettings {
  id: 'settings'
  requestedRetention: number
  typingEnabled: boolean
  updatedAt: string
}

export interface MetadataRecord {
  id: 'canonical' | 'installation'
  value: unknown
}

export interface MigrationRecord {
  id: string
  appliedAt: string
  fromVersion: number
  toVersion: number
  note: string
}

export interface LearnerBackup {
  format: 'japanese-lexical-tutor-backup'
  backupVersion: 1
  databaseSchemaVersion: number
  canonicalSourceVersion: string
  exportedAt: string
  learnerState: {
    abilities: AbilityRecord[]
    fsrsStates: FsrsStateRecord[]
    reviewEvents: ReviewEvent[]
    activations: ListeningActivationRecord[]
    settings: AppSettings[]
    migrations: MigrationRecord[]
    installationMetadata: MetadataRecord[]
  }
}

export interface ReviewContext {
  ability: AbilityRecord
  scheduler: FsrsStateRecord
  lexeme: CanonicalLexeme
}
