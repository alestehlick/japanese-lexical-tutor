export const DATABASE_NAME = 'japanese-lexical-tutor'

export const STORES = {
  lexemes: 'lexemes',
  abilities: 'abilities',
  fsrsStates: 'fsrsStates',
  reviewEvents: 'reviewEvents',
  activations: 'activations',
  settings: 'settings',
  migrations: 'migrations',
  metadata: 'metadata',
  decks: 'decks',
  noteTypes: 'noteTypes',
  notes: 'notes',
  cards: 'cards',
  mediaAssets: 'mediaAssets',
  testCards: 'testCards',
  testReviewEvents: 'testReviewEvents',
  syncState: 'syncState',
  syncOutbox: 'syncOutbox',
  syncConflicts: 'syncConflicts',
  collectionCache: 'collectionCache',
  syncMediaStage: 'syncMediaStage',
} as const

export type StoreName = (typeof STORES)[keyof typeof STORES]
