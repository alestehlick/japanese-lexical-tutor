import provenance from './data/provenance.json'

export const APP_VERSION = '1.0.0'
export const DATABASE_SCHEMA_VERSION = 1
export const REVIEW_EVENT_SCHEMA_VERSION = 1
export const CANONICAL_SOURCE_VERSION = provenance.canonicalSourceVersion
export const CANONICAL_SOURCE_SHA256 = provenance.sourceSha256
export const REQUESTED_RETENTION_DEFAULT = 0.9
export const DYNAMIC_LISTENING_DELAY_MS = 15 * 60 * 1000

export const FSRS_CONFIGURATION = {
  request_retention: REQUESTED_RETENTION_DEFAULT,
  maximum_interval: 36500,
  enable_fuzz: false,
  enable_short_term: true,
  learning_steps: ['1m', '10m'] as const,
  relearning_steps: ['10m'] as const,
}

export const SHIRAKAWA_BASE =
  'https://alestehlick.github.io/shirakawa-dictionary/entries/'
