import {
  APP_VERSION,
  CANONICAL_SOURCE_VERSION,
  DATABASE_SCHEMA_VERSION,
  REVIEW_EVENT_SCHEMA_VERSION,
} from '../config'
import type {
  HintUse,
  ManualRating,
  ReviewContext,
  ReviewEvent,
  SerializedFsrsCard,
  TypedAssessment,
} from '../types'
import { buildFrontPrompt } from './prompts'

interface ReviewEventInput {
  context: ReviewContext
  presentedAt: Date
  answerRevealedAt: Date
  schedulerReviewedAt: Date
  gradedAt: Date
  rating: ManualRating
  schedulerStateAfter: SerializedFsrsCard
  typedResponse: string
  typedAssessment: TypedAssessment
  hints: HintUse[]
}

export function createReviewEvent(input: ReviewEventInput): ReviewEvent {
  const { context } = input
  const prompt = buildFrontPrompt(context.lexeme, context.ability)
  return {
    eventId: crypto.randomUUID(),
    eventSchemaVersion: REVIEW_EVENT_SCHEMA_VERSION,
    lexemeStableId: context.lexeme.StableID,
    abilityId: context.ability.id,
    abilityType: context.ability.type,
    presentedAt: input.presentedAt.toISOString(),
    answerRevealedAt: input.answerRevealedAt.toISOString(),
    schedulerReviewedAt: input.schedulerReviewedAt.toISOString(),
    gradedAt: input.gradedAt.toISOString(),
    responseLatencyMs: Math.max(
      0,
      input.answerRevealedAt.getTime() - input.presentedAt.getTime(),
    ),
    rating: input.rating,
    schedulerStateBefore: structuredClone(context.scheduler.card),
    schedulerStateAfter: structuredClone(input.schedulerStateAfter),
    calculatedNextDueAt: input.schedulerStateAfter.due,
    typingUsed: Boolean(input.typedResponse.trim()),
    typedResponse: input.typedResponse.trim() || null,
    typedAssessment: input.typedAssessment,
    hintRequested: input.hints.length > 0,
    hints: structuredClone(input.hints),
    retrievalAssisted: input.hints.length > 0,
    promptModality: prompt.modality,
    listeningPromptMode: context.ability.listeningPromptMode,
    activationOrigin: context.ability.activationOrigin,
    appVersion: APP_VERSION,
    appSchemaVersion: DATABASE_SCHEMA_VERSION,
    canonicalSourceVersion: CANONICAL_SOURCE_VERSION,
  }
}
