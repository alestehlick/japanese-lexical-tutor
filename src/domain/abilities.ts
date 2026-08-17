import { DYNAMIC_LISTENING_DELAY_MS } from '../config'
import type {
  AbilityRecord,
  AbilityType,
  CanonicalLexeme,
  ListeningPromptMode,
} from '../types'

export function abilityId(stableId: string, type: AbilityType): string {
  return `${stableId}:${type}`
}

function initialAbility(
  lexeme: CanonicalLexeme,
  type: AbilityType,
  createdAt: string,
  listeningPromptMode: ListeningPromptMode | null = null,
): AbilityRecord {
  return {
    id: abilityId(lexeme.StableID, type),
    stableId: lexeme.StableID,
    type,
    active: true,
    createdAt,
    activationOrigin: 'canonical_initial',
    listeningPromptMode,
    firstDueAt: createdAt,
  }
}

export function createInitialAbilities(
  lexemes: CanonicalLexeme[],
  now: Date,
): AbilityRecord[] {
  const createdAt = now.toISOString()
  const abilities: AbilityRecord[] = []
  for (const lexeme of lexemes) {
    if (lexeme.MakeReading === '1') {
      abilities.push(initialAbility(lexeme, 'print_to_sound', createdAt))
    }
    if (lexeme.MakeListening === '1') {
      abilities.push(
        initialAbility(
          lexeme,
          'listening_to_lexeme',
          createdAt,
          lexeme.ListeningDecision === 'phrase' ? 'phrase' : 'word',
        ),
      )
    }
    if (lexeme.MakeProduction === '1') {
      abilities.push(initialAbility(lexeme, 'anchored_production', createdAt))
    }
  }
  return abilities
}

export function createDynamicListeningAbility(
  lexeme: CanonicalLexeme,
  activatedAt: Date,
): AbilityRecord {
  const firstDueAt = new Date(
    activatedAt.getTime() + DYNAMIC_LISTENING_DELAY_MS,
  ).toISOString()
  return {
    id: abilityId(lexeme.StableID, 'listening_to_lexeme'),
    stableId: lexeme.StableID,
    type: 'listening_to_lexeme',
    active: true,
    createdAt: activatedAt.toISOString(),
    activationOrigin: 'manual_print_sound_need',
    listeningPromptMode: 'word',
    firstDueAt,
  }
}
