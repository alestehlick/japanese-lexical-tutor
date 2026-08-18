import {
  Rating,
  createEmptyCard,
  fsrs,
  type Card,
  type Grade,
} from 'ts-fsrs'
import { FSRS_CONFIGURATION } from '../config'
import type {
  FsrsStateRecord,
  ManualRating,
  SerializedFsrsCard,
} from '../types'

export interface ReviewPreviewItem {
  rating: ManualRating
  card: SerializedFsrsCard
  dueAt: string
  intervalMs: number
}

export type ReviewPreview = Record<ManualRating, ReviewPreviewItem>

const ratingValues: Record<ManualRating, Grade> = {
  Again: Rating.Again,
  Hard: Rating.Hard,
  Good: Rating.Good,
  Easy: Rating.Easy,
}

export interface SchedulerOptions {
  enableFuzz?: boolean
  weights?: number[]
}

function scheduler(requestedRetention: number, options: SchedulerOptions = {}) {
  return fsrs({
    ...FSRS_CONFIGURATION,
    enable_fuzz: options.enableFuzz ?? FSRS_CONFIGURATION.enable_fuzz,
    request_retention: requestedRetention,
    ...(options.weights ? { w: options.weights } : {}),
    learning_steps: [...FSRS_CONFIGURATION.learning_steps],
    relearning_steps: [...FSRS_CONFIGURATION.relearning_steps],
  })
}

export function serializeCard(card: Card): SerializedFsrsCard {
  return {
    due: card.due.toISOString(),
    stability: card.stability,
    difficulty: card.difficulty,
    elapsed_days: card.elapsed_days,
    scheduled_days: card.scheduled_days,
    learning_steps: card.learning_steps,
    reps: card.reps,
    lapses: card.lapses,
    state: card.state,
    ...(card.last_review ? { last_review: card.last_review.toISOString() } : {}),
  }
}

export function deserializeCard(card: SerializedFsrsCard): Card {
  const { due, last_review, ...rest } = card
  return {
    ...rest,
    due: new Date(due),
    ...(last_review ? { last_review: new Date(last_review) } : {}),
  }
}

export function createSchedulerState(
  abilityId: string,
  dueAt: Date,
): FsrsStateRecord {
  const card = createEmptyCard(dueAt)
  return {
    abilityId,
    card: serializeCard(card),
    updatedAt: dueAt.toISOString(),
  }
}

export function previewReview(
  state: FsrsStateRecord,
  reviewedAt: Date,
  requestedRetention: number,
  options: SchedulerOptions = {},
): ReviewPreview {
  const preview = scheduler(requestedRetention, options).repeat(
    deserializeCard(state.card),
    reviewedAt,
  )
  return Object.fromEntries(
    (Object.entries(ratingValues) as [ManualRating, Grade][]).map(
      ([name, value]) => {
        const card = serializeCard(preview[value].card)
        return [
          name,
          {
            rating: name,
            card,
            dueAt: card.due,
            intervalMs: new Date(card.due).getTime() - reviewedAt.getTime(),
          },
        ]
      },
    ),
  ) as unknown as ReviewPreview
}

export function applyReview(
  state: FsrsStateRecord,
  rating: ManualRating,
  reviewedAt: Date,
  requestedRetention: number,
  options: SchedulerOptions = {},
): FsrsStateRecord {
  const result = scheduler(requestedRetention, options).next(
    deserializeCard(state.card),
    reviewedAt,
    ratingValues[rating],
  )
  return {
    abilityId: state.abilityId,
    card: serializeCard(result.card),
    updatedAt: reviewedAt.toISOString(),
  }
}

export function formatInterval(intervalMs: number): string {
  const minutes = Math.max(1, Math.round(intervalMs / 60_000))
  if (minutes < 60) return `${minutes}m`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.round(hours / 24)
  if (days < 30) return `${days}d`
  const months = Math.round(days / 30.4375)
  if (months < 12) return `${months}mo`
  const years = Math.round((days / 365.25) * 10) / 10
  return `${years}y`
}
