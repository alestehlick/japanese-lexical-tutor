import { importedDayCardIsDue } from './ankiScheduling'
import type { CardOperationalStatus, CardRecord } from './types'

interface LegacyCardState {
  availability?: 'active' | 'suspended' | 'buried_session' | 'blocked_missing_media'
  requiredMedia?: string[]
}

export function normalizeCardState(card: CardRecord | (Omit<CardRecord, 'userSuspended' | 'sessionBuried' | 'dormantByPedagogy' | 'promptRequiredMedia' | 'missingPromptMedia' | 'supplementaryMedia'> & LegacyCardState)): CardRecord {
  const legacy = card as typeof card & LegacyCardState
  const rest = { ...legacy }
  delete rest.availability
  delete rest.requiredMedia
  const importedBuried = 'importedBuried' in card && typeof card.importedBuried === 'boolean'
    ? card.importedBuried
    : card.source === 'anki_import' && (card.importedScheduling?.queue === -2 || card.importedScheduling?.queue === -3)
  const sessionBuried = importedBuried
    ? false
    : 'sessionBuried' in card ? Boolean(card.sessionBuried) : legacy.availability === 'buried_session'
  return {
    ...rest,
    userSuspended: 'userSuspended' in card ? Boolean(card.userSuspended) : legacy.availability === 'suspended',
    sessionBuried,
    importedBuried,
    dormantByPedagogy: 'dormantByPedagogy' in card ? Boolean(card.dormantByPedagogy) : false,
    promptRequiredMedia: 'promptRequiredMedia' in card && Array.isArray(card.promptRequiredMedia)
      ? card.promptRequiredMedia
      : legacy.requiredMedia ?? [],
    missingPromptMedia: 'missingPromptMedia' in card && Array.isArray(card.missingPromptMedia)
      ? card.missingPromptMedia
      : legacy.availability === 'blocked_missing_media' ? legacy.requiredMedia ?? [] : [],
    supplementaryMedia: 'supplementaryMedia' in card && Array.isArray(card.supplementaryMedia)
      ? card.supplementaryMedia
      : [],
  } as CardRecord
}

export function cardOperationalStatus(card: CardRecord): CardOperationalStatus {
  if (card.archivedAt) return 'archived'
  if (card.userSuspended) return 'suspended_by_user'
  if (card.importedBuried) return 'buried_import'
  if (card.sessionBuried) return 'buried_session'
  if (card.dormantByPedagogy) return 'dormant_by_pedagogy'
  if (card.missingPromptMedia.length) return 'blocked_missing_media'
  return 'active'
}

export function isCardActionable(card: CardRecord, now: Date): boolean {
  if (cardOperationalStatus(card) !== 'active') return false
  if (!card.fsrsState && !card.manualDueOverrideAt && card.importedScheduling?.dueKind === 'day') {
    const importedDue = importedDayCardIsDue(card.importedScheduling, now)
    if (importedDue !== undefined) return importedDue
  }
  return card.dueSort <= now.getTime()
}
