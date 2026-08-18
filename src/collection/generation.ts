import { createSchedulerState } from '../fsrs/adapter'
import { deterministicCardId } from './ids'
import { frontProducesCard } from './template'
import type { CardRecord, DeckRecord, NoteRecord, NoteTypeRecord } from './types'

export function generationFingerprint(noteId: string, templateId: string): string {
  return `${noteId}::${templateId}`
}

export function reconcileGeneratedCards(input: {
  notes: NoteRecord[]
  noteTypes: NoteTypeRecord[]
  decks: DeckRecord[]
  existingCards: CardRecord[]
  defaultDeckId: string
  now?: Date
}): CardRecord[] {
  const now = input.now ?? new Date()
  const noteTypeById = new Map(input.noteTypes.map((noteType) => [noteType.id, noteType]))
  const existingByFingerprint = new Map(input.existingCards.map((card) => [card.generationFingerprint, card]))
  const output: CardRecord[] = []
  for (const note of input.notes) {
    if (note.archivedAt) continue
    const noteType = noteTypeById.get(note.noteTypeId)
    if (!noteType) continue
    for (const template of noteType.templates.filter((candidate) => !candidate.archivedAt)) {
      const fingerprint = generationFingerprint(note.id, template.id)
      const existing = existingByFingerprint.get(fingerprint)
      if (!frontProducesCard({ note, noteType, template })) continue
      if (existing) {
        output.push({ ...existing, archivedAt: undefined, templateOrdinal: template.ordinal, learningRole: template.learningRole })
        continue
      }
      const id = deterministicCardId(note.id, template.id)
      output.push({
        id,
        noteId: note.id,
        deckId: input.defaultDeckId,
        templateId: template.id,
        templateOrdinal: template.ordinal,
        learningRole: template.learningRole,
        state: 'new',
        userSuspended: false,
        sessionBuried: false,
        dormantByPedagogy: false,
        dueAt: now.toISOString(),
        dueSort: now.getTime(),
        flags: 0,
        fsrsState: createSchedulerState(id, now).card,
        promptRequiredMedia: [],
        missingPromptMedia: [],
        supplementaryMedia: [],
        generationFingerprint: fingerprint,
        source: note.source === 'anki_import' ? 'anki_import' : note.source === 'phase1_migration' ? 'phase1_migration' : 'user',
      })
    }
  }
  return output
}
