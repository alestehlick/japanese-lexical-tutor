import { normalizeFilename, sha256 } from '../collection/ids'
import type { CollectionSnapshot } from '../collection/types'
import { renderAnkiTemplate } from '../collection/template'

export interface CollectionValidationResult {
  errors: string[]
  warnings: string[]
}

function duplicates(values: string[]): string[] {
  const seen = new Set<string>()
  const duplicate = new Set<string>()
  for (const value of values) {
    if (seen.has(value)) duplicate.add(value)
    else seen.add(value)
  }
  return [...duplicate]
}

function validIso(value: string): boolean {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
}

export async function validateCollectionSnapshot(snapshot: CollectionSnapshot): Promise<CollectionValidationResult> {
  const errors: string[] = []
  const warnings: string[] = []
  if (!snapshot || typeof snapshot !== 'object') return { errors: ['Collection root is not an object.'], warnings }
  const root = snapshot as unknown as Record<string, unknown>
  for (const key of ['decks', 'noteTypes', 'notes', 'cards', 'reviewEvents', 'activations', 'migrations', 'media']) {
    if (!Array.isArray(root[key])) errors.push(`Collection ${key} must be an array.`)
  }
  if (!root.metadata || typeof root.metadata !== 'object') errors.push('Collection metadata is missing or invalid.')
  if (!root.settings || typeof root.settings !== 'object') errors.push('Collection settings are missing or invalid.')
  if (errors.length) return { errors, warnings }
  const noteTypeIds = new Set(snapshot.noteTypes.map((value) => value.id))
  const noteIds = new Set(snapshot.notes.map((value) => value.id))
  const deckIds = new Set(snapshot.decks.map((value) => value.id))
  const cardIds = new Set(snapshot.cards.map((value) => value.id))
  const templateIdValues = snapshot.noteTypes.flatMap((value) => value.templates.map((template) => template.id))
  const templateIds = new Set(templateIdValues)
  for (const id of duplicates(snapshot.decks.map((value) => value.id))) errors.push(`Duplicate deck ID: ${id}`)
  for (const id of duplicates(snapshot.noteTypes.map((value) => value.id))) errors.push(`Duplicate note-type ID: ${id}`)
  for (const id of duplicates(templateIdValues)) errors.push(`Duplicate template ID: ${id}`)
  for (const id of duplicates(snapshot.notes.map((value) => value.id))) errors.push(`Duplicate note ID: ${id}`)
  for (const id of duplicates(snapshot.cards.map((value) => value.id))) errors.push(`Duplicate card ID: ${id}`)
  for (const id of duplicates(snapshot.reviewEvents.map((value) => value.eventId))) errors.push(`Duplicate review-event ID: ${id}`)
  for (const id of duplicates(snapshot.media.map((value) => value.id))) errors.push(`Duplicate media ID: ${id}`)
  for (const note of snapshot.notes) {
    if (!note.id || !note.noteTypeId || !Array.isArray(note.fields) || !note.fields.every((value) => typeof value === 'string')) {
      errors.push('A note has invalid identity, note-type reference, or field values.')
      continue
    }
    const noteType = snapshot.noteTypes.find((candidate) => candidate.id === note.noteTypeId)
    if (!noteTypeIds.has(note.noteTypeId) || !noteType) {
      errors.push(`Note ${note.id} references missing note type ${note.noteTypeId}.`)
      continue
    }
    if (note.fields.length !== noteType.fields.length) errors.push(`Note ${note.id} has ${note.fields.length} fields; note type ${noteType.name} requires ${noteType.fields.length}.`)
  }
  for (const noteType of snapshot.noteTypes) {
    if (!noteType.id || !noteType.name || !Array.isArray(noteType.fields) || !Array.isArray(noteType.templates)) {
      errors.push('A note type has invalid identity or authoring arrays.')
      continue
    }
    const ordinals = noteType.fields.map((field) => field.ordinal).sort((a, b) => a - b)
    if (ordinals.some((ordinal, index) => ordinal !== index)) errors.push(`Note type ${noteType.name} has invalid field ordering.`)
    const names = noteType.fields.map((field) => field.name.trim())
    if (names.some((name) => !name)) errors.push(`Note type ${noteType.name} has an empty field name.`)
    for (const name of duplicates(names.map((value) => value.toLocaleLowerCase()))) errors.push(`Note type ${noteType.name} has duplicate field name ${name}.`)
    const sortFields = noteType.fields.filter((field) => field.isSortField)
    if (sortFields.length !== 1 || sortFields[0]?.ordinal !== noteType.sortFieldOrdinal) errors.push(`Note type ${noteType.name} has incoherent sort-field identity.`)
    const templateOrdinals = noteType.templates.filter((template) => !template.archivedAt).map((template) => template.ordinal).sort((a, b) => a - b)
    if (templateOrdinals.some((ordinal, index) => ordinal !== index)) errors.push(`Note type ${noteType.name} has invalid template ordering.`)
    const semantic = noteType.templates.some((template) => !template.archivedAt && template.learningRole !== 'generic')
    const stableField = noteType.fields.find((field) => field.name === 'StableID')
    const participating = snapshot.notes.filter((note) => !note.archivedAt && note.noteTypeId === noteType.id)
    if (semantic && !stableField) {
      errors.push(`Semantic note type ${noteType.name} requires a StableID field.`)
    } else if (stableField && (semantic || stableField.unique)) {
      if (semantic) for (const note of participating) if (!note.fields[stableField.ordinal]?.trim()) errors.push(`Vocabulary note ${note.id} requires a non-empty StableID for semantic-role mapping.`)
      const stableIds = participating.map((note) => note.fields[stableField.ordinal]?.trim()).filter(Boolean) as string[]
      const duplicateIds = duplicates(stableIds.map((value) => value.toLocaleLowerCase('en-US')))
      for (const id of duplicateIds) errors.push(`Duplicate StableID ${id} in ${noteType.name}.`)
    }
    const sample = snapshot.notes.find((note) => note.noteTypeId === noteType.id)
    if (sample) for (const template of noteType.templates.filter((value) => !value.archivedAt)) {
      for (const side of ['front', 'back'] as const) {
        const rendered = renderAnkiTemplate({ note: sample, noteType, template, side })
        for (const feature of rendered.unsupported.filter((value) => value.startsWith('unknown-field:'))) warnings.push(`${noteType.name} / ${template.name} ${side} references removed or renamed field ${feature.slice(14)}.`)
      }
    }
  }
  let inexactImportedDueCards = 0
  for (const card of snapshot.cards) {
    if (!card.id || !card.noteId || !card.deckId || !card.templateId || !Array.isArray(card.promptRequiredMedia) || !Array.isArray(card.missingPromptMedia) || !Array.isArray(card.supplementaryMedia)) {
      errors.push('A card has invalid identity, references, or media-requirement data.')
      continue
    }
    if (!noteIds.has(card.noteId)) errors.push(`Card ${card.id} references missing note ${card.noteId}.`)
    if (!deckIds.has(card.deckId)) errors.push(`Card ${card.id} references missing deck ${card.deckId}.`)
    if (!templateIds.has(card.templateId)) errors.push(`Card ${card.id} references missing template ${card.templateId}.`)
    if (!validIso(card.dueAt) || !Number.isFinite(card.dueSort)) errors.push(`Card ${card.id} has invalid due state.`)
    if (card.fsrsState) {
      const state = card.fsrsState
      if (!validIso(state.due) || state.due !== card.dueAt || !Number.isFinite(state.stability) || state.stability < 0 || !Number.isFinite(state.difficulty) || state.difficulty < 0 || state.difficulty > 10 || !Number.isInteger(state.reps) || state.reps < 0 || !Number.isInteger(state.lapses) || state.lapses < 0 || !Number.isFinite(state.scheduled_days) || state.scheduled_days < 0 || (state.last_review && !validIso(state.last_review))) {
        errors.push(`Card ${card.id} has an invalid FSRS state.`)
      }
    }
    const imported = card.importedScheduling
    if (imported && (!Number.isInteger(imported.repetitions) || imported.repetitions < 0 || !Number.isInteger(imported.lapses) || imported.lapses < 0 || !Number.isFinite(imported.intervalDays) || imported.intervalDays < 0)) errors.push(`Card ${card.id} has invalid imported scheduler counters.`)
    if (imported?.dueKind) {
      if (!['new_position', 'unix_timestamp', 'day', 'unsupported'].includes(imported.dueKind)) errors.push(`Card ${card.id} has an invalid imported due kind.`)
      if (!Number.isFinite(imported.effectiveDue)) errors.push(`Card ${card.id} has an invalid imported effective due value.`)
      if (imported.dueKind === 'new_position' && (!Number.isInteger(imported.newPosition) || imported.newPosition! < 0)) errors.push(`Card ${card.id} has an invalid imported new-card position.`)
      if (imported.timing && (
        !Number.isFinite(imported.timing.creationSeconds) || imported.timing.creationSeconds <= 0
        || ![1, 2].includes(imported.timing.schedulerVersion)
        || !Number.isInteger(imported.timing.rolloverHour) || imported.timing.rolloverHour < 0 || imported.timing.rolloverHour > 23
        || (imported.timing.creationOffsetMinutesWest !== undefined && !Number.isFinite(imported.timing.creationOffsetMinutesWest))
      )) errors.push(`Card ${card.id} has invalid imported scheduler timing metadata.`)
      if (imported.dueInterpretationExact === false) inexactImportedDueCards += 1
    }
  }
  if (inexactImportedDueCards) warnings.push(`${inexactImportedDueCards} imported card(s) have due/queue semantics that are preserved for inspection but cannot enter exact live migration.`)
  for (const review of snapshot.reviewEvents) {
    if (!cardIds.has(review.cardId)) errors.push(`Review ${review.eventId} references missing card ${review.cardId}.`)
    if (!noteIds.has(review.noteId)) errors.push(`Review ${review.eventId} references missing note ${review.noteId}.`)
    if (!noteTypeIds.has(review.noteTypeId) || !templateIds.has(review.templateId)) errors.push(`Review ${review.eventId} has an invalid note-type/template reference.`)
    const at = review.source === 'anki_import' ? review.reviewedAt : review.gradedAt
    if (!validIso(at)) errors.push(`Review ${review.eventId} has an invalid timestamp.`)
    if (review.source !== 'anki_import' && (
      Date.parse(review.presentedAt) > Date.parse(review.answerRevealedAt)
      || Date.parse(review.answerRevealedAt) > Date.parse(review.gradedAt)
    )) {
      errors.push(`Review ${review.eventId} has chronologically inconsistent timestamps.`)
    }
  }
  const importedTimes = snapshot.reviewEvents
    .filter((review) => review.source === 'anki_import')
    .map((review) => Date.parse(review.reviewedAt))
  if (importedTimes.some((value, index) => index > 0 && value < importedTimes[index - 1]!)) errors.push('Imported review history is not chronological.')
  for (const activation of snapshot.activations) {
    if (!noteIds.has(activation.noteId) || !cardIds.has(activation.cardId)) errors.push(`Activation ${activation.id} has invalid references.`)
    if (!validIso(activation.requestedAt) || !validIso(activation.targetDueAt) || Date.parse(activation.targetDueAt) < Date.parse(activation.requestedAt)) {
      errors.push(`Activation ${activation.id} has invalid timing.`)
    }
  }
  const normalizedNames = snapshot.media.map((asset) => normalizeFilename(asset.filename))
  for (const filename of duplicates(normalizedNames)) errors.push(`Case-insensitive media filename collision: ${filename}`)
  for (const asset of snapshot.media) {
    if (!(asset.blob instanceof Blob)) errors.push(`Media ${asset.filename} is missing Blob data.`)
    else {
      if (asset.byteSize !== asset.blob.size) errors.push(`Media ${asset.filename} has an incorrect byte size.`)
      const digest = await sha256(new Uint8Array(await asset.blob.arrayBuffer()))
      if (digest !== asset.sha256) errors.push(`Media ${asset.filename} failed its SHA-256 check.`)
    }
    for (const binding of asset.bindings) {
      if (!noteIds.has(binding.noteId)) errors.push(`Media ${asset.filename} binds to missing note ${binding.noteId}.`)
      if (binding.cardId && !cardIds.has(binding.cardId)) errors.push(`Media ${asset.filename} binds to missing card ${binding.cardId}.`)
    }
  }
  const availableMedia = new Set(normalizedNames)
  let missingSupplementaryCards = 0
  for (const card of snapshot.cards) {
    const missing = card.promptRequiredMedia.filter((filename) => !availableMedia.has(normalizeFilename(filename)))
    if (JSON.stringify([...missing].sort()) !== JSON.stringify([...card.missingPromptMedia].sort())) errors.push(`Card ${card.id} has stale prompt-media blocking state.`)
    const missingSupplementary = card.supplementaryMedia.filter((filename) => !availableMedia.has(normalizeFilename(filename)))
    if (missingSupplementary.length) missingSupplementaryCards += 1
  }
  if (missingSupplementaryCards) warnings.push(`${missingSupplementaryCards} card(s) are missing supplementary answer media; they remain actionable when their prompts are otherwise available.`)
  if (!['unmigrated', 'test', 'live'].includes(snapshot.settings.installationMode)) errors.push('Installation mode is invalid.')
  if (snapshot.settings.installationMode === 'live' && snapshot.metadata.sourcePackage?.schedulingFidelity !== 'exact') errors.push('Live mode requires an exact validated scheduling migration.')
  if (snapshot.settings.installationMode === 'live' && snapshot.cards.some((card) => card.source === 'anki_import' && card.importedScheduling && card.importedScheduling.dueInterpretationExact !== true)) errors.push('Live mode requires queue-aware exact due interpretation for every imported card; re-import the APKG.')
  if (snapshot.settings.installationMode !== 'test' && snapshot.reviewEvents.some((event) => event.source === 'web_test')) errors.push('Disposable test review events are present outside Test mode.')
  return { errors, warnings }
}
