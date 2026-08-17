import { beforeEach, describe, expect, it } from 'vitest'
import lexemeData from '../data/lexemes.json'
import mediaData from '../data/available-media.json'
import { DYNAMIC_LISTENING_DELAY_MS } from '../config'
import { selectNextReview } from '../domain/queue'
import {
  __resetDatabaseForTests,
  activateListening,
  getStudySnapshot,
  initializeDatabase,
} from '../persistence/db'
import type { CanonicalLexeme } from '../types'

const lexemes = lexemeData as CanonicalLexeme[]
const media = new Set(mediaData.available)

describe('dynamic listening activation', () => {
  beforeEach(async () => {
    await __resetDatabaseForTests()
  })

  it('is idempotent and schedules first appearance exactly 15 minutes later', async () => {
    const activatedAt = new Date('2026-08-17T12:00:00Z')
    await initializeDatabase(lexemes, activatedAt)
    const lexeme = lexemes.find(
      (item) =>
        item.ListeningDecision === 'adaptive' && media.has(item.WordAudioFilename),
    )
    expect(lexeme, 'The canonical APKG should contain at least one adaptive word audio.').toBeTruthy()

    const first = await activateListening(lexeme!, media, activatedAt)
    const second = await activateListening(
      lexeme!,
      media,
      new Date(activatedAt.getTime() + 1000),
    )
    expect(first.status).toBe('activated')
    expect(second.status).toBe('already_active')

    const snapshot = await getStudySnapshot()
    const listening = snapshot.abilities.filter(
      (ability) =>
        ability.stableId === lexeme!.StableID &&
        ability.type === 'listening_to_lexeme',
    )
    expect(listening).toHaveLength(1)
    const state = snapshot.states.find(
      (item) => item.abilityId === listening[0]!.id,
    )!
    expect(new Date(state.card.due).getTime() - activatedAt.getTime()).toBe(
      DYNAMIC_LISTENING_DELAY_MS,
    )

    const lexemeById = new Map(
      snapshot.lexemes.map((item) => [item.StableID, item]),
    )
    expect(
      selectNextReview(
        [listening[0]!],
        [state],
        lexemeById,
        new Date(activatedAt.getTime() + DYNAMIC_LISTENING_DELAY_MS - 1),
        null,
      ),
    ).toBeNull()
    expect(
      selectNextReview(
        [listening[0]!],
        [state],
        lexemeById,
        new Date(activatedAt.getTime() + DYNAMIC_LISTENING_DELAY_MS),
        null,
      )?.ability.id,
    ).toBe(listening[0]!.id)
  })

  it('does not create a prompt when canonical audio is unavailable', async () => {
    const now = new Date('2026-08-17T12:00:00Z')
    await initializeDatabase(lexemes, now)
    const lexeme = lexemes.find(
      (item) =>
        item.ListeningDecision === 'adaptive' && !media.has(item.WordAudioFilename),
    )!
    const result = await activateListening(lexeme, media, now)
    expect(result.status).toBe('unavailable')
    const snapshot = await getStudySnapshot()
    expect(
      snapshot.abilities.some(
        (ability) =>
          ability.stableId === lexeme.StableID &&
          ability.type === 'listening_to_lexeme',
      ),
    ).toBe(false)
  })
})
