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
} as const

export type StoreName = (typeof STORES)[keyof typeof STORES]
