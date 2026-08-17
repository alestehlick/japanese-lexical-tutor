import { describe, expect, it } from 'vitest'
import lexemeData from '../data/lexemes.json'
import { assessTypedAnswer, normalizeJapaneseInput } from '../domain/answer'
import { createInitialAbilities } from '../domain/abilities'
import { firstKana } from '../domain/hints'
import { createReviewEvent } from '../domain/review'
import { applyReview, createSchedulerState } from '../fsrs/adapter'
import type { CanonicalLexeme, ReviewContext } from '../types'

const lexeme = (lexemeData as CanonicalLexeme[])[0]!

describe('Japanese answer comparison', () => {
  it('normalizes harmless Unicode, whitespace, and kana-script differences', () => {
    expect(normalizeJapaneseInput('  ｶﾀｶﾅ　')).toBe('かたかな')
    expect(normalizeJapaneseInput('がく せい')).toBe('がくせい')
  })

  it('keeps grading direction-sensitive and does not use fuzzy matching', () => {
    expect(assessTypedAnswer(lexeme.Reading, lexeme, 'print_to_sound').kind).toBe(
      'correct_reading',
    )
    expect(assessTypedAnswer(lexeme.Target, lexeme, 'print_to_sound').kind).toBe(
      'correct_target',
    )
    expect(
      assessTypedAnswer(lexeme.Reading, lexeme, 'listening_to_lexeme').kind,
    ).toBe('phonological_only')
    expect(assessTypedAnswer(`${lexeme.Reading}ね`, lexeme, 'print_to_sound').kind).toBe(
      'incorrect',
    )
  })
})

describe('first-kana hint', () => {
  it('reveals exactly one first kana character', () => {
    expect(firstKana('〜ばん')).toBe('ば')
    expect(firstKana('ガクセイ')).toBe('ガ')
    expect(Array.from(firstKana('がくせい'))).toHaveLength(1)
  })

  it('preserves hint timing and assisted retrieval in immutable history', () => {
    const now = new Date('2026-08-17T12:00:00Z')
    const ability = createInitialAbilities([lexeme], now).find(
      (item) => item.type === 'print_to_sound',
    )!
    const scheduler = createSchedulerState(ability.id, now)
    const context: ReviewContext = { ability, scheduler, lexeme }
    const reviewedAt = new Date('2026-08-17T12:00:12Z')
    const after = applyReview(scheduler, 'Good', reviewedAt, 0.9)
    const event = createReviewEvent({
      context,
      presentedAt: now,
      answerRevealedAt: reviewedAt,
      schedulerReviewedAt: reviewedAt,
      gradedAt: new Date('2026-08-17T12:00:15Z'),
      rating: 'Good',
      schedulerStateAfter: after.card,
      typedResponse: '',
      typedAssessment: { kind: 'not_used', normalizedResponse: '', message: '' },
      hints: [{ type: 'first_kana', requestedAt: '2026-08-17T12:00:05.000Z' }],
    })
    expect(event.hintRequested).toBe(true)
    expect(event.retrievalAssisted).toBe(true)
    expect(event.hints).toEqual([
      { type: 'first_kana', requestedAt: '2026-08-17T12:00:05.000Z' },
    ])
    expect(event.rating).toBe('Good')
  })
})
