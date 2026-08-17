import type {
  AbilityType,
  CanonicalLexeme,
  TypedAssessment,
} from '../types'

function katakanaToHiragana(value: string): string {
  return Array.from(value)
    .map((character) => {
      const codePoint = character.codePointAt(0)
      if (codePoint && codePoint >= 0x30a1 && codePoint <= 0x30f6) {
        return String.fromCodePoint(codePoint - 0x60)
      }
      return character
    })
    .join('')
}

export function normalizeJapaneseInput(value: string): string {
  return katakanaToHiragana(value.normalize('NFKC').trim().replace(/\s+/gu, ''))
}

function withoutAffixMarker(value: string): string {
  return value.replace(/[〜～]/gu, '')
}

export function assessTypedAnswer(
  response: string,
  lexeme: CanonicalLexeme,
  abilityType: AbilityType,
): TypedAssessment {
  const normalizedResponse = normalizeJapaneseInput(response)
  if (!normalizedResponse) {
    return { kind: 'not_used', normalizedResponse: '', message: '' }
  }
  const reading = normalizeJapaneseInput(lexeme.Reading)
  const target = normalizeJapaneseInput(lexeme.Target)
  const targetMatches =
    normalizedResponse === target ||
    withoutAffixMarker(normalizedResponse) === withoutAffixMarker(target)

  if (abilityType === 'print_to_sound') {
    if (normalizedResponse === reading) {
      return {
        kind: 'correct_reading',
        normalizedResponse,
        message: 'Reading matches.',
      }
    }
    if (targetMatches) {
      return {
        kind: 'correct_target',
        normalizedResponse,
        message: 'Accepted written form from IME conversion.',
      }
    }
  } else {
    if (targetMatches) {
      return {
        kind: 'correct_target',
        normalizedResponse,
        message: 'Lexical form matches.',
      }
    }
    if (normalizedResponse === reading) {
      return {
        kind: 'phonological_only',
        normalizedResponse,
        message:
          abilityType === 'listening_to_lexeme'
            ? 'Sound identified; spelling not verified.'
            : 'Pronunciation retrieved; orthography incomplete.',
      }
    }
  }

  return {
    kind: 'incorrect',
    normalizedResponse,
    message: 'Response does not match the canonical reading or target.',
  }
}
