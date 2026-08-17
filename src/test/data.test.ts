import { describe, expect, it } from 'vitest'
import lexemeData from '../data/lexemes.json'
import { createInitialAbilities } from '../domain/abilities'
import type { CanonicalLexeme } from '../types'

const lexemes = lexemeData as CanonicalLexeme[]

describe('canonical data import', () => {
  it('preserves the v2.3 corpus and expected initial ability totals', () => {
    expect(lexemes).toHaveLength(500)
    expect(new Set(lexemes.map((lexeme) => lexeme.StableID)).size).toBe(500)

    const abilities = createInitialAbilities(lexemes, new Date('2026-08-17T12:00:00Z'))
    expect(abilities.filter((ability) => ability.type === 'print_to_sound')).toHaveLength(500)
    expect(
      abilities.filter((ability) => ability.type === 'listening_to_lexeme'),
    ).toHaveLength(243)
    expect(
      abilities.filter((ability) => ability.type === 'anchored_production'),
    ).toHaveLength(175)
    expect(new Set(abilities.map((ability) => ability.id)).size).toBe(abilities.length)
  })

  it('retains adaptive listening capability without pre-creating that ability', () => {
    const adaptive = lexemes.filter(
      (lexeme) => lexeme.ListeningDecision === 'adaptive',
    )
    expect(adaptive).toHaveLength(162)
    const abilities = createInitialAbilities(lexemes, new Date())
    for (const lexeme of adaptive) {
      expect(
        abilities.some(
          (ability) =>
            ability.stableId === lexeme.StableID &&
            ability.type === 'listening_to_lexeme',
        ),
      ).toBe(false)
    }
  })
})
