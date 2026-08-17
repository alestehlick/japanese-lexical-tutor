import type {
  AbilityRecord,
  AbilityType,
  FsrsStateRecord,
  ReviewContext,
} from '../types'

const DYNAMIC_PRIORITY_GRACE_MS = 5 * 60 * 1000

export function selectNextReview(
  abilities: AbilityRecord[],
  states: FsrsStateRecord[],
  lexemeById: Map<string, ReviewContext['lexeme']>,
  now: Date,
  lastStableId: string | null,
  excludedAbilityIds: ReadonlySet<string> = new Set(),
  preferredType: AbilityType | null = null,
): ReviewContext | null {
  const abilityById = new Map(abilities.map((ability) => [ability.id, ability]))
  const due = states
    .filter((state) => {
      const ability = abilityById.get(state.abilityId)
      return (
        ability?.active &&
        !excludedAbilityIds.has(state.abilityId) &&
        new Date(state.card.due).getTime() <= now.getTime()
      )
    })
    .map((scheduler) => ({ scheduler, ability: abilityById.get(scheduler.abilityId)! }))
    .sort((left, right) => {
      const leftDynamic =
        left.ability.activationOrigin === 'manual_print_sound_need' &&
        left.scheduler.card.reps === 0 &&
        now.getTime() - new Date(left.scheduler.card.due).getTime() <=
          DYNAMIC_PRIORITY_GRACE_MS
      const rightDynamic =
        right.ability.activationOrigin === 'manual_print_sound_need' &&
        right.scheduler.card.reps === 0 &&
        now.getTime() - new Date(right.scheduler.card.due).getTime() <=
          DYNAMIC_PRIORITY_GRACE_MS
      if (leftDynamic !== rightDynamic) return leftDynamic ? -1 : 1
      return (
        new Date(left.scheduler.card.due).getTime() -
        new Date(right.scheduler.card.due).getTime()
      )
    })

  if (!due.length) return null
  const unrelated = due.filter(
    (item) => item.ability.stableId !== lastStableId,
  )
  const urgentDynamic = unrelated.find(
    (item) =>
      item.ability.activationOrigin === 'manual_print_sound_need' &&
      item.scheduler.card.reps === 0 &&
      now.getTime() - new Date(item.scheduler.card.due).getTime() <=
        DYNAMIC_PRIORITY_GRACE_MS,
  )
  const selected =
    urgentDynamic ??
    unrelated.find((item) => item.ability.type === preferredType) ??
    unrelated[0] ??
    due.find((item) => item.ability.type === preferredType) ??
    due[0]
  if (!selected) return null
  const lexeme = lexemeById.get(selected.ability.stableId)
  if (!lexeme) throw new Error(`Lexeme ${selected.ability.stableId} is missing.`)
  return { ...selected, lexeme }
}

export function dueCount(
  abilities: AbilityRecord[],
  states: FsrsStateRecord[],
  now: Date,
): number {
  const active = new Set(
    abilities.filter((ability) => ability.active).map((ability) => ability.id),
  )
  return states.filter(
    (state) =>
      active.has(state.abilityId) &&
      new Date(state.card.due).getTime() <= now.getTime(),
  ).length
}
