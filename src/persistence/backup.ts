import {
  CANONICAL_SOURCE_VERSION,
  DATABASE_SCHEMA_VERSION,
} from '../config'
import type { LearnerBackup } from '../types'

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isIsoDate(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value))
}

export function validateBackup(value: unknown): LearnerBackup {
  if (!isObject(value)) throw new Error('Backup root must be an object.')
  if (value.format !== 'japanese-lexical-tutor-backup' || value.backupVersion !== 1) {
    throw new Error('This is not a supported Japanese Lexical Tutor backup.')
  }
  if (value.databaseSchemaVersion !== DATABASE_SCHEMA_VERSION) {
    throw new Error(
      `Backup database schema ${String(value.databaseSchemaVersion)} is incompatible with schema ${DATABASE_SCHEMA_VERSION}.`,
    )
  }
  if (value.canonicalSourceVersion !== CANONICAL_SOURCE_VERSION) {
    throw new Error(
      `Backup lexical source ${String(value.canonicalSourceVersion)} does not match ${CANONICAL_SOURCE_VERSION}.`,
    )
  }
  if (!isIsoDate(value.exportedAt) || !isObject(value.learnerState)) {
    throw new Error('Backup metadata is malformed.')
  }
  const state = value.learnerState
  const requiredArrays = [
    'abilities',
    'fsrsStates',
    'reviewEvents',
    'activations',
    'settings',
    'migrations',
    'installationMetadata',
  ]
  for (const name of requiredArrays) {
    if (!Array.isArray(state[name])) throw new Error(`Backup ${name} must be an array.`)
  }
  const abilities = state.abilities as unknown[]
  const fsrsStates = state.fsrsStates as unknown[]
  const reviewEvents = state.reviewEvents as unknown[]
  const settings = state.settings as unknown[]
  if (settings.length !== 1) throw new Error('Backup must contain one settings record.')

  const abilityIds = new Set<string>()
  for (const raw of abilities) {
    if (!isObject(raw) || typeof raw.id !== 'string' || typeof raw.stableId !== 'string') {
      throw new Error('Backup contains a malformed ability.')
    }
    if (abilityIds.has(raw.id)) throw new Error(`Duplicate ability ${raw.id} in backup.`)
    abilityIds.add(raw.id)
  }
  const stateIds = new Set<string>()
  for (const raw of fsrsStates) {
    if (!isObject(raw) || typeof raw.abilityId !== 'string' || !isObject(raw.card)) {
      throw new Error('Backup contains a malformed FSRS state.')
    }
    if (!abilityIds.has(raw.abilityId) || stateIds.has(raw.abilityId)) {
      throw new Error(`Invalid or duplicate FSRS state ${raw.abilityId}.`)
    }
    if (!isIsoDate(raw.card.due)) throw new Error('FSRS state has an invalid due date.')
    stateIds.add(raw.abilityId)
  }
  if (stateIds.size !== abilityIds.size) {
    throw new Error('Every backed-up ability must have exactly one FSRS state.')
  }
  for (const raw of reviewEvents) {
    if (
      !isObject(raw) ||
      typeof raw.eventId !== 'string' ||
      typeof raw.abilityId !== 'string' ||
      !abilityIds.has(raw.abilityId) ||
      !isIsoDate(raw.gradedAt)
    ) {
      throw new Error('Backup contains a malformed review event.')
    }
  }
  return value as unknown as LearnerBackup
}

export function parseBackup(text: string): LearnerBackup {
  try {
    return validateBackup(JSON.parse(text) as unknown)
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new Error('Backup is not valid JSON.', { cause: error })
    }
    throw error
  }
}
