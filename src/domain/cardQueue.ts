import type { CardRecord, NoteRecord } from '../collection/types'
import { isCardActionable } from '../collection/cardState'
import { importedDayDueNumber, importedNewPosition } from '../collection/ankiScheduling'

export interface QueueSelection {
  card: CardRecord | null
  pendingTargetCardId: string | null
}

function actionable(card: CardRecord, now: Date): boolean {
  return isCardActionable(card, now)
}

function compareDue(left: CardRecord, right: CardRecord): number {
  const time = left.dueSort - right.dueSort
  if (time) return time
  const leftDay = importedDayDueNumber(left)
  const rightDay = importedDayDueNumber(right)
  if (leftDay !== undefined && rightDay !== undefined && leftDay !== rightDay) return leftDay - rightDay
  const leftPosition = importedNewPosition(left)
  const rightPosition = importedNewPosition(right)
  if (leftPosition !== undefined && rightPosition !== undefined && leftPosition !== rightPosition) return leftPosition - rightPosition
  return left.id.localeCompare(right.id)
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
    .sort(compareDue)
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
