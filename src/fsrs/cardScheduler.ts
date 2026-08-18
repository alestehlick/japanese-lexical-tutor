import type { CardRecord } from '../collection/types'
import type { FsrsStateRecord, SerializedFsrsCard } from '../types'
import { applyReview, createSchedulerState, previewReview, type ReviewPreview, type SchedulerOptions } from './adapter'

function schedulerState(card: CardRecord): SerializedFsrsCard {
  if (card.fsrsState) return card.fsrsState
  const imported = card.importedScheduling
  if (!imported) return createSchedulerState(card.id, new Date(card.dueAt)).card
  return {
    due: card.dueAt,
    stability: imported.memoryState?.stability ?? Math.max(0, imported.intervalDays),
    difficulty: imported.memoryState?.difficulty ?? 0,
    elapsed_days: 0,
    scheduled_days: Math.max(0, imported.intervalDays),
    learning_steps: imported.remainingSteps % 1000,
    reps: imported.repetitions,
    lapses: imported.lapses,
    state: Math.min(3, Math.max(0, imported.cardType)) as SerializedFsrsCard['state'],
    ...(imported.lastReviewTimeSeconds ? { last_review: new Date(imported.lastReviewTimeSeconds * 1000).toISOString() } : {}),
  }
}

export function previewCardReview(card: CardRecord, reviewedAt: Date, requestedRetention: number, options: SchedulerOptions = {}): ReviewPreview {
  const state: FsrsStateRecord = { abilityId: card.id, card: schedulerState(card), updatedAt: card.modifiedAtSeconds ? new Date(card.modifiedAtSeconds * 1000).toISOString() : card.dueAt }
  return previewReview(state, reviewedAt, card.importedScheduling?.desiredRetention ?? requestedRetention, options)
}

export function applyCardReview(card: CardRecord, rating: 'Again' | 'Hard' | 'Good' | 'Easy', reviewedAt: Date, requestedRetention: number, options: SchedulerOptions = {}): CardRecord {
  const before: FsrsStateRecord = { abilityId: card.id, card: schedulerState(card), updatedAt: card.dueAt }
  const after = applyReview(before, rating, reviewedAt, card.importedScheduling?.desiredRetention ?? requestedRetention, options)
  return {
    ...card,
    state: after.card.state === 1 ? 'learning' : after.card.state === 2 ? 'review' : after.card.state === 3 ? 'relearning' : 'new',
    dueAt: after.card.due,
    dueSort: Date.parse(after.card.due),
    fsrsState: after.card,
    targetedInterventionDueAt: undefined,
  }
}

export function cardSchedulerState(card: CardRecord): SerializedFsrsCard {
  return structuredClone(schedulerState(card))
}
