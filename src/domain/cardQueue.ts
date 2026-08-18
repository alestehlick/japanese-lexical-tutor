import type { CardRecord, NoteRecord } from '../collection/types'
import { isCardActionable } from '../collection/cardState'

export interface QueueSelection {
  card: CardRecord | null
  pendingTargetCardId: string | null
}

function actionable(card: CardRecord, now: Date): boolean {
  return isCardActionable(card, now)
}

export function dueCardCount(cards: CardRecord[], now: Date): number {
  return cards.filter((card) => actionable(card, now)).length
}

export function selectNextCard(input: {
  cards: CardRecord[]
  notes: NoteRecord[]
  now: Date
  lastNoteId?: string | null
  pendingTargetCardId?: string | null
  excludedCardIds?: ReadonlySet<string>
}): QueueSelection {
  const excluded = input.excludedCardIds ?? new Set<string>()
  const due = input.cards
    .filter((card) => actionable(card, input.now) && !excluded.has(card.id))
    .sort((left, right) => left.dueSort - right.dueSort || left.id.localeCompare(right.id))
  if (!due.length) return { card: null, pendingTargetCardId: null }
  if (input.pendingTargetCardId) {
    const pending = due.find((card) => card.id === input.pendingTargetCardId)
    if (pending) return { card: pending, pendingTargetCardId: null }
  }
  const targeted = due.find((card) => card.targetedInterventionDueAt && Date.parse(card.targetedInterventionDueAt) <= input.now.getTime())
  if (targeted) {
    if (targeted.noteId === input.lastNoteId) {
      const interposer = due.find((card) => card.noteId !== targeted.noteId && card.id !== targeted.id)
      if (interposer) return { card: interposer, pendingTargetCardId: targeted.id }
    }
    return { card: targeted, pendingTargetCardId: null }
  }
  const unrelated = due.find((card) => card.noteId !== input.lastNoteId)
  return { card: unrelated ?? due[0]!, pendingTargetCardId: null }
}
