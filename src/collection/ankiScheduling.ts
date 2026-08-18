import type { CardRecord, ImportedSchedulingState } from './types'

const DAY_MS = 86_400_000
const UNIX_TIMESTAMP_FLOOR = 1_000_000_000
const DAY_DUE_CEILING = 365_000

export interface AnkiTimingSource {
  creationSeconds: number
  schedulerVersion: number
  creationOffsetMinutesWest?: number
  rolloverHour: number
}

export interface AnkiTimingToday {
  daysElapsed: number
  nextDayAt: Date
  exact: boolean
}

export type AnkiDueKind = 'new_position' | 'unix_timestamp' | 'day' | 'unsupported'

export interface AnkiDueInterpretation {
  dueKind: AnkiDueKind
  effectiveDue: number
  dueAt: Date
  newPosition?: number
  exact: boolean
  reason?: string
}

function boundedMinutesWest(minutesWest: number): number {
  return Math.max(-23 * 60, Math.min(23 * 60, Math.trunc(minutesWest)))
}

function wallDateParts(stamp: Date, minutesWest: number): { year: number; month: number; day: number; hour: number; minute: number; second: number } {
  const shifted = new Date(stamp.getTime() - boundedMinutesWest(minutesWest) * 60_000)
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth(),
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    second: shifted.getUTCSeconds(),
  }
}

function dayOrdinal(parts: Pick<ReturnType<typeof wallDateParts>, 'year' | 'month' | 'day'>): number {
  return Math.floor(Date.UTC(parts.year, parts.month, parts.day) / DAY_MS)
}

function fixedWallTimeToEpoch(parts: Pick<ReturnType<typeof wallDateParts>, 'year' | 'month' | 'day'>, hour: number, minutesWest: number): number {
  return Date.UTC(parts.year, parts.month, parts.day, hour) + boundedMinutesWest(minutesWest) * 60_000
}

function nextRollover(now: Date, rolloverHour: number, currentMinutesWest: number): Date {
  const parts = wallDateParts(now, currentMinutesWest)
  const rolloverPassed = parts.hour > rolloverHour
    || (parts.hour === rolloverHour && (parts.minute > 0 || parts.second > 0 || now.getUTCMilliseconds() > 0))
    || (parts.hour === rolloverHour && parts.minute === 0 && parts.second === 0 && now.getUTCMilliseconds() === 0)
  const base = fixedWallTimeToEpoch(parts, rolloverHour, currentMinutesWest)
  return new Date(base + (rolloverPassed ? DAY_MS : 0))
}

/** Mirrors Anki's sched_timing_today() variants closely enough to preserve day-number due semantics. */
export function ankiTimingToday(source: AnkiTimingSource, now = new Date()): AnkiTimingToday {
  const creationSeconds = source.creationSeconds
  const rolloverHour = Math.trunc(source.rolloverHour)
  if (!Number.isFinite(creationSeconds) || creationSeconds <= 0 || !Number.isInteger(rolloverHour) || rolloverHour < 0 || rolloverHour > 23) {
    return { daysElapsed: 0, nextDayAt: new Date(now.getTime() + DAY_MS), exact: false }
  }

  if (source.schedulerVersion === 1) {
    const elapsed = Math.max(0, Math.trunc((now.getTime() / 1000 - creationSeconds) / 86_400))
    return {
      daysElapsed: elapsed,
      nextDayAt: new Date((creationSeconds + (elapsed + 1) * 86_400) * 1000),
      exact: true,
    }
  }

  if (source.schedulerVersion !== 2) {
    return { daysElapsed: 0, nextDayAt: new Date(now.getTime() + DAY_MS), exact: false }
  }

  const currentMinutesWest = now.getTimezoneOffset()
  const nextDayAt = nextRollover(now, rolloverHour, currentMinutesWest)
  if (Number.isFinite(source.creationOffsetMinutesWest)) {
    const created = wallDateParts(new Date(creationSeconds * 1000), source.creationOffsetMinutesWest!)
    const current = wallDateParts(now, currentMinutesWest)
    const rolloverPassed = current.hour >= rolloverHour
    const elapsed = Math.max(0, dayOrdinal(current) - dayOrdinal(created) - (rolloverPassed ? 0 : 1))
    return { daysElapsed: elapsed, nextDayAt, exact: true }
  }

  // Anki's v2 legacy cutoff handling reinterprets the collection creation stamp
  // in the current fixed UTC offset before counting 24-hour scheduler days.
  const createdCurrentWall = wallDateParts(new Date(creationSeconds * 1000), currentMinutesWest)
  const creationAtRollover = fixedWallTimeToEpoch(createdCurrentWall, rolloverHour, currentMinutesWest)
  const elapsed = Math.max(0, Math.trunc((now.getTime() - creationAtRollover) / DAY_MS))
  return { daysElapsed: elapsed, nextDayAt, exact: true }
}

function dueKindForUnavailable(cardType: number, effectiveDue: number): AnkiDueKind {
  if (cardType === 0) return 'new_position'
  if (cardType === 2) return 'day'
  if (cardType === 1 || cardType === 3) {
    if (effectiveDue > UNIX_TIMESTAMP_FLOOR) return 'unix_timestamp'
    if (effectiveDue <= DAY_DUE_CEILING) return 'day'
  }
  return 'unsupported'
}

export function interpretAnkiDue(input: {
  cardType: number
  queue: number
  due: number
  originalDue: number
  originalDeckId?: string
  timing: AnkiTimingSource
  now: Date
}): AnkiDueInterpretation {
  const filtered = Boolean(input.originalDeckId && input.originalDeckId !== '0')
  const effectiveDue = filtered && input.originalDue !== 0 ? input.originalDue : input.due
  let dueKind: AnkiDueKind

  if (input.queue < 0) dueKind = dueKindForUnavailable(input.cardType, effectiveDue)
  else if (input.queue === 0) dueKind = 'new_position'
  else if (input.queue === 1) dueKind = 'unix_timestamp'
  else if (input.queue === 2 || input.queue === 3) dueKind = 'day'
  else dueKind = 'unsupported'

  if (dueKind === 'new_position') {
    const validPosition = Number.isInteger(effectiveDue) && effectiveDue >= 0
    const compatible = input.cardType === 0 && (input.queue === 0 || input.queue < 0)
    return {
      dueKind,
      effectiveDue,
      ...(validPosition ? { newPosition: effectiveDue } : {}),
      dueAt: input.now,
      exact: validPosition && compatible && !filtered,
      ...(!validPosition ? { reason: 'Anki new-card position is invalid.' } : !compatible ? { reason: 'Anki queue/type combination is not compatible with a new-card position.' } : filtered ? { reason: 'Filtered-deck new-card scheduling is not migrated exactly.' } : {}),
    }
  }

  if (dueKind === 'unix_timestamp') {
    const valid = Number.isFinite(effectiveDue) && effectiveDue > UNIX_TIMESTAMP_FLOOR
    const compatible = input.queue < 0
      ? input.cardType === 1 || input.cardType === 3
      : input.queue === 1 && (input.cardType === 1 || input.cardType === 3)
    return {
      dueKind,
      effectiveDue,
      dueAt: valid ? new Date(effectiveDue * 1000) : input.now,
      exact: valid && compatible && !filtered,
      ...(!compatible ? { reason: 'Anki queue/type combination is not representable as an intraday learning timestamp.' } : filtered ? { reason: 'Filtered-deck scheduling is not migrated exactly.' } : {}),
    }
  }

  if (dueKind === 'day') {
    const timingToday = ankiTimingToday(input.timing, input.now)
    const dayDistance = effectiveDue - timingToday.daysElapsed
    // Anki's browser converts a scheduler-day due value to a display timestamp
    // by adding the signed day difference to `now`. Actionability still uses the
    // raw scheduler-day number below, so the app does not confuse clock time with
    // Anki's day boundary.
    const dueAt = new Date(input.now.getTime() + dayDistance * DAY_MS)
    const compatible = input.queue < 0
      ? input.cardType === 1 || input.cardType === 2 || input.cardType === 3
      : input.queue === 2
        ? input.cardType === 2
        : input.queue === 3 && (input.cardType === 1 || input.cardType === 3)
    return {
      dueKind,
      effectiveDue,
      dueAt,
      exact: timingToday.exact && compatible && !filtered && Number.isInteger(effectiveDue) && effectiveDue >= 0,
      ...(!compatible ? { reason: 'Anki queue/type combination is not compatible with a scheduler-day due value.' } : filtered ? { reason: 'Filtered-deck scheduling is not migrated exactly.' } : !timingToday.exact ? { reason: 'Anki scheduler timing could not be reconstructed exactly.' } : {}),
    }
  }

  return {
    dueKind: 'unsupported',
    effectiveDue,
    dueAt: input.now,
    exact: false,
    reason: 'Unsupported Anki queue/due semantics.',
  }
}

export function importedDayCardIsDue(imported: ImportedSchedulingState, now: Date): boolean | undefined {
  if (imported.dueKind !== 'day' || !imported.timing || !Number.isFinite(imported.effectiveDue)) return undefined
  const timing = ankiTimingToday(imported.timing, now)
  if (!timing.exact) return undefined
  return imported.effectiveDue! <= timing.daysElapsed
}

export function importedNewPosition(card: CardRecord): number | undefined {
  const imported = card.importedScheduling
  return imported?.dueKind === 'new_position' && Number.isFinite(imported.newPosition) ? imported.newPosition : undefined
}

export function importedDayDueNumber(card: CardRecord): number | undefined {
  const imported = card.importedScheduling
  return imported?.dueKind === 'day' && Number.isFinite(imported.effectiveDue) ? imported.effectiveDue : undefined
}
