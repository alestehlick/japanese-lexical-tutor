import { beforeEach, describe, expect, it } from 'vitest'
import lexemeData from '../data/lexemes.json'
import { parseBackup, validateBackup } from '../persistence/backup'
import {
  __resetDatabaseForTests,
  exportLearnerBackup,
  importLearnerBackup,
  initializeDatabase,
} from '../persistence/db'
import type { CanonicalLexeme } from '../types'

const lexemes = lexemeData as CanonicalLexeme[]

describe('backup safety', () => {
  beforeEach(async () => {
    await __resetDatabaseForTests()
  })

  it('round-trips all learner state identically', async () => {
    await initializeDatabase(lexemes, new Date('2026-08-17T12:00:00Z'))
    const before = await exportLearnerBackup()
    await importLearnerBackup(before)
    const after = await exportLearnerBackup()
    expect(after.learnerState).toEqual(before.learnerState)
  })

  it('rejects corrupt and incompatible backups before replacement', async () => {
    expect(() => parseBackup('{not json')).toThrow('not valid JSON')
    await initializeDatabase(lexemes, new Date('2026-08-17T12:00:00Z'))
    const backup = await exportLearnerBackup()
    expect(() =>
      validateBackup({ ...backup, databaseSchemaVersion: 999 }),
    ).toThrow('incompatible')
    expect(() =>
      validateBackup({
        ...backup,
        learnerState: { ...backup.learnerState, settings: [] },
      }),
    ).toThrow('one settings')
  })
})
