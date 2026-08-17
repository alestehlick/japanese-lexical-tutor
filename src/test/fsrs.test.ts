import { beforeEach, describe, expect, it } from 'vitest'
import { Rating, fsrs } from 'ts-fsrs'
import lexemeData from '../data/lexemes.json'
import { FSRS_CONFIGURATION } from '../config'
import { createReviewEvent } from '../domain/review'
import {
  applyReview,
  createSchedulerState,
  deserializeCard,
  previewReview,
} from '../fsrs/adapter'
import {
  __closeDatabaseForTests,
  __resetDatabaseForTests,
  commitReview,
  exportLearnerBackup,
  getStudySnapshot,
  initializeDatabase,
} from '../persistence/db'
import type { CanonicalLexeme, ReviewContext } from '../types'

const lexemes = lexemeData as CanonicalLexeme[]

describe('FSRS adapter', () => {
  beforeEach(async () => {
    await __resetDatabaseForTests()
  })

  it('uses ts-fsrs preview results for all four manual grades', () => {
    const reviewedAt = new Date('2026-08-17T12:00:00Z')
    const state = createSchedulerState('KF00001:print_to_sound', reviewedAt)
    const adapter = previewReview(state, reviewedAt, 0.9)
    const direct = fsrs({
      ...FSRS_CONFIGURATION,
      learning_steps: [...FSRS_CONFIGURATION.learning_steps],
      relearning_steps: [...FSRS_CONFIGURATION.relearning_steps],
    }).repeat(deserializeCard(state.card), reviewedAt)

    expect(adapter.Again.dueAt).toBe(direct[Rating.Again].card.due.toISOString())
    expect(adapter.Hard.dueAt).toBe(direct[Rating.Hard].card.due.toISOString())
    expect(adapter.Good.dueAt).toBe(direct[Rating.Good].card.due.toISOString())
    expect(adapter.Easy.dueAt).toBe(direct[Rating.Easy].card.due.toISOString())
  })

  it('atomically persists coherent before/after state and survives reopening', async () => {
    const now = new Date('2026-08-17T12:00:00Z')
    await initializeDatabase(lexemes, now)
    const snapshot = await getStudySnapshot()
    const print = snapshot.abilities.find(
      (ability) => ability.type === 'print_to_sound',
    )!
    const production = snapshot.abilities.find(
      (ability) =>
        ability.stableId === print.stableId &&
        ability.type === 'anchored_production',
    )!
    const scheduler = snapshot.states.find(
      (state) => state.abilityId === print.id,
    )!
    const productionStateBefore = snapshot.states.find(
      (state) => state.abilityId === production.id,
    )!
    const context: ReviewContext = {
      ability: print,
      scheduler,
      lexeme: snapshot.lexemes.find(
        (lexeme) => lexeme.StableID === print.stableId,
      )!,
    }
    const reviewedAt = new Date('2026-08-17T12:01:00Z')
    const stateAfter = applyReview(scheduler, 'Good', reviewedAt, 0.9)
    const event = createReviewEvent({
      context,
      presentedAt: now,
      answerRevealedAt: reviewedAt,
      schedulerReviewedAt: reviewedAt,
      gradedAt: new Date('2026-08-17T12:01:03Z'),
      rating: 'Good',
      schedulerStateAfter: stateAfter.card,
      typedResponse: '',
      typedAssessment: { kind: 'not_used', normalizedResponse: '', message: '' },
      hints: [],
    })
    await commitReview(event, stateAfter)
    await __closeDatabaseForTests()

    const reopened = await getStudySnapshot()
    expect(
      reopened.states.find((state) => state.abilityId === print.id)?.card,
    ).toEqual(stateAfter.card)
    expect(
      reopened.states.find((state) => state.abilityId === production.id)?.card,
    ).toEqual(productionStateBefore.card)
    const backup = await exportLearnerBackup()
    expect(backup.learnerState.reviewEvents[0]?.schedulerStateBefore).toEqual(
      scheduler.card,
    )
    expect(backup.learnerState.reviewEvents[0]?.schedulerStateAfter).toEqual(
      stateAfter.card,
    )
  })
})
