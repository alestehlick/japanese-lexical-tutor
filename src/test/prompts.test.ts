import { describe, expect, it } from 'vitest'
import lexemeData from '../data/lexemes.json'
import { createInitialAbilities } from '../domain/abilities'
import { buildFrontPrompt, isAudioAvailable } from '../domain/prompts'
import type { CanonicalLexeme } from '../types'

const lexemes = lexemeData as CanonicalLexeme[]
const abilities = createInitialAbilities(lexemes, new Date('2026-08-17T12:00:00Z'))

describe('front prompt boundary', () => {
  it('does not leak answer-side fields on Print → Sound', () => {
    const lexeme = lexemes.find(
      (item) =>
        !item.PrintPrompt.includes(item.Reading) &&
        !item.PrintPrompt.includes(item.English),
    )!
    const ability = abilities.find(
      (item) => item.stableId === lexeme.StableID && item.type === 'print_to_sound',
    )!
    const prompt = JSON.stringify(buildFrontPrompt(lexeme, ability))
    expect(prompt).not.toContain(lexeme.Reading)
    expect(prompt).not.toContain(lexeme.TargetDisplay)
    expect(buildFrontPrompt(lexeme, ability).secondaryText).toBe(
      lexeme.ContextCue || null,
    )
  })

  it('keeps listening and production fronts direction-correct', () => {
    const listeningAbility = abilities.find(
      (item) => item.type === 'listening_to_lexeme' && item.listeningPromptMode === 'word',
    )!
    const listeningLexeme = lexemes.find(
      (item) => item.StableID === listeningAbility.stableId,
    )!
    const listening = JSON.stringify(
      buildFrontPrompt(listeningLexeme, listeningAbility),
    )
    expect(listening).not.toContain(listeningLexeme.Target)
    expect(listening).not.toContain(listeningLexeme.Reading)
    expect(listening).not.toContain(listeningLexeme.English)

    const productionAbility = abilities.find(
      (item) => item.type === 'anchored_production',
    )!
    const productionLexeme = lexemes.find(
      (item) => item.StableID === productionAbility.stableId,
    )!
    const production = JSON.stringify(
      buildFrontPrompt(productionLexeme, productionAbility),
    )
    expect(production).not.toContain(productionLexeme.Target)
    expect(production).not.toContain(productionLexeme.Reading)
    expect(production).not.toContain(productionLexeme.WordAudioFilename)
  })

  it('treats absent media as a recoverable state', () => {
    expect(isAudioAvailable('missing.mp3', new Set())).toBe(false)
    expect(isAudioAvailable('present.mp3', new Set(['present.mp3']))).toBe(true)
  })
})
