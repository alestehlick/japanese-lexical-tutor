import { mediaAssetId, normalizeFilename, sha256 } from './ids'
import { renderAnkiTemplate } from './template'
import type {
  CardRecord,
  MediaAssetRecord,
  MediaBinding,
  NoteRecord,
  NoteTypeRecord,
} from './types'

const AUDIO_EXTENSIONS = new Set(['mp3', 'm4a', 'aac', 'ogg', 'oga', 'wav', 'webm', 'flac'])

export function isAudioFilename(filename: string): boolean {
  return AUDIO_EXTENSIONS.has(filename.split('.').pop()?.toLowerCase() ?? '')
}

export function mimeForFilename(filename: string, supplied = ''): string {
  if (supplied) return supplied
  const extension = filename.split('.').pop()?.toLowerCase()
  return ({ mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', oga: 'audio/ogg', wav: 'audio/wav', webm: 'audio/webm', flac: 'audio/flac' } as Record<string, string>)[extension ?? ''] ?? 'application/octet-stream'
}

export function extractMediaFilenames(html: string): string[] {
  const names = new Set<string>()
  for (const match of html.matchAll(/\[sound:([^\]]+)]/gi)) {
    const filename = match[1]
    if (filename) names.add(filename.trim())
  }
  for (const match of html.matchAll(/(?:src|href)\s*=\s*["']([^"']+)["']/gi)) {
    const rawCandidate = match[1]
    if (!rawCandidate) continue
    const candidate = rawCandidate.trim()
    if (!/^(?:https?:|data:|blob:|#)/i.test(candidate)) names.add(candidate)
  }
  return [...names]
}

function noteValue(note: NoteRecord, noteType: NoteTypeRecord, fieldName: string): string {
  const field = noteType.fields.find((candidate) => candidate.name === fieldName)
  return field ? note.fields[field.ordinal] ?? '' : ''
}

export interface CardMediaRequirements {
  promptRequiredMedia: string[]
  supplementaryMedia: string[]
}

export function mediaRequirementsForCard(card: CardRecord, note: NoteRecord, noteType: NoteTypeRecord): CardMediaRequirements {
  const template = noteType.templates.find((candidate) => candidate.id === card.templateId)
  if (!template) return { promptRequiredMedia: [], supplementaryMedia: [] }
  const front = renderAnkiTemplate({ note, noteType, template, card, side: 'front' })
  const back = renderAnkiTemplate({ note, noteType, template, card, side: 'back', frontHtml: front.html })
  const prompt = new Set(extractMediaFilenames(front.html))
  if (card.learningRole === 'listening_to_lexeme') {
    const listening = noteValue(note, noteType, 'ListeningAudioFilename').trim()
    if (listening) prompt.add(listening)
  }
  const supplementary = new Set(extractMediaFilenames(back.html))
  if (card.learningRole === 'print_to_sound' || card.learningRole === 'anchored_production' || card.learningRole === 'listening_to_lexeme') {
    const word = noteValue(note, noteType, 'WordAudioFilename').trim()
    if (word) supplementary.add(word)
  }
  for (const filename of prompt) supplementary.delete(filename)
  return {
    promptRequiredMedia: [...prompt],
    supplementaryMedia: [...supplementary],
  }
}

export function replayMediaCandidates(card: CardRecord, side: 'front' | 'back'): string[] {
  if (side === 'front') return [...card.promptRequiredMedia]
  return card.supplementaryMedia.length ? [...card.supplementaryMedia] : [...card.promptRequiredMedia]
}

/**
 * Media that must be embedded into a rendered template side. Direct template
 * references always win; declared prompt/supplementary media is otherwise
 * loaded only on the side that can actually use it. This keeps Print and
 * Production fronts from waiting on answer-only audio before they can render.
 */
export function templateMediaCandidates(card: CardRecord, side: 'front' | 'back', renderedHtml: string): string[] {
  const candidates = new Set(extractMediaFilenames(renderedHtml))
  const declared = side === 'front'
    ? card.promptRequiredMedia
    : card.supplementaryMedia.length ? card.supplementaryMedia : card.promptRequiredMedia
  for (const filename of declared) candidates.add(filename)
  return [...candidates]
}

export interface MediaMatchReport {
  assets: MediaAssetRecord[]
  exact: number
  stableId: number
  cardId: number
  unmatched: string[]
  ambiguous: string[]
  collisions: string[]
}

export async function matchMediaFiles(input: {
  files: Array<{ filename: string; bytes: Uint8Array; mimeType?: string }>
  notes: NoteRecord[]
  noteTypes: NoteTypeRecord[]
  cards: CardRecord[]
  existingAssets?: MediaAssetRecord[]
  namingRules?: string[]
  now?: Date
}): Promise<MediaMatchReport> {
  const now = input.now ?? new Date()
  const noteTypeById = new Map(input.noteTypes.map((noteType) => [noteType.id, noteType]))
  const existingNames = new Set((input.existingAssets ?? []).map((asset) => normalizeFilename(asset.filename)))
  const seen = new Set<string>()
  const report: MediaMatchReport = { assets: [], exact: 0, stableId: 0, cardId: 0, unmatched: [], ambiguous: [], collisions: [] }

  for (const file of input.files) {
    const normalized = normalizeFilename(file.filename)
    if (seen.has(normalized) || existingNames.has(normalized)) report.collisions.push(file.filename)
    seen.add(normalized)
    const candidates: MediaBinding[] = []
    for (const note of input.notes) {
      const noteType = noteTypeById.get(note.noteTypeId)
      if (!noteType) continue
      for (const field of noteType.fields) {
        const value = note.fields[field.ordinal] ?? ''
        if (normalizeFilename(value.replace(/^\[sound:|]$/g, '')) === normalized) {
          candidates.push({ noteId: note.id, fieldName: field.name, kind: field.name.toLowerCase().includes('listening') ? 'listening' : 'word', matchedBy: 'exact_field' })
        }
      }
    }
    let bindings = candidates
    if (bindings.length === 0) {
      const extension = normalized.split('.').pop() ?? ''
      const stableRules = input.namingRules?.filter((rule) => rule.includes('{stableId}')) ?? ['{stableId}_word.{ext}', '{stableId}_listening.{ext}']
      const matches = input.notes.filter((note) => note.stableId && stableRules.some((rule) => normalizeFilename(rule
        .replaceAll('{stableId}', note.stableId!)
        .replaceAll('{ext}', extension)) === normalized))
      if (matches.length === 1) {
        const note = matches[0]!
        const matchingRule = stableRules.find((rule) => normalizeFilename(rule.replaceAll('{stableId}', note.stableId!).replaceAll('{ext}', extension)) === normalized) ?? ''
        bindings = [{ noteId: note.id, kind: matchingRule.toLowerCase().includes('listening') ? 'listening' : 'word', matchedBy: 'stable_id' }]
      } else if (matches.length > 1) {
        report.ambiguous.push(file.filename)
      } else {
        const convention = normalized.match(/^(.+?)_(word|listening)\.[^.]+$/i)
        if (convention) {
          const stablePart = convention[1]
          const kind = convention[2]
          if (!stablePart || !kind) continue
          const conventionalMatches = input.notes.filter((note) => note.stableId?.toLocaleLowerCase('en-US') === stablePart.toLocaleLowerCase('en-US'))
          if (conventionalMatches.length === 1) {
            const note = conventionalMatches[0]!
            bindings = [{ noteId: note.id, kind: kind.toLowerCase() === 'word' ? 'word' : 'listening', matchedBy: 'stable_id' }]
          } else if (conventionalMatches.length > 1) {
            report.ambiguous.push(file.filename)
          }
        }
      }
    }
    if (bindings.length === 0 && !report.ambiguous.includes(file.filename)) {
      const extension = normalized.split('.').pop() ?? ''
      const cardRules = input.namingRules?.filter((rule) => rule.includes('{cardId}')) ?? ['{cardId}.{ext}']
      const matchingCards = input.cards.filter((card) => card.ankiId && cardRules.some((rule) => normalizeFilename(rule.replaceAll('{cardId}', card.ankiId!).replaceAll('{ext}', extension)) === normalized))
      if (matchingCards.length === 1) {
        const card = matchingCards[0]!
        bindings = [{ noteId: card.noteId, cardId: card.id, kind: 'manual', matchedBy: 'card_id' }]
      } else if (matchingCards.length > 1) report.ambiguous.push(file.filename)
    }
    if (bindings.length > 1 && new Set(bindings.map((binding) => binding.noteId)).size > 1) {
      report.ambiguous.push(file.filename)
      bindings = []
    }
    if (bindings.some((binding) => binding.matchedBy === 'exact_field')) report.exact += 1
    else if (bindings.some((binding) => binding.matchedBy === 'stable_id')) report.stableId += 1
    else if (bindings.some((binding) => binding.matchedBy === 'card_id')) report.cardId += 1
    else if (!report.ambiguous.includes(file.filename)) report.unmatched.push(file.filename)
    const digest = await sha256(file.bytes)
    report.assets.push({
      id: mediaAssetId(file.filename, digest),
      filename: file.filename,
      mimeType: mimeForFilename(file.filename, file.mimeType),
      byteSize: file.bytes.byteLength,
      sha256: digest,
      blob: new Blob([new Uint8Array(file.bytes)], { type: mimeForFilename(file.filename, file.mimeType) }),
      importedAt: now.toISOString(),
      provenance: 'audio_import',
      bindings,
    })
  }
  return report
}

export function applyMediaAvailability(input: {
  cards: CardRecord[]
  notes: NoteRecord[]
  noteTypes: NoteTypeRecord[]
  assets: MediaAssetRecord[]
}): CardRecord[] {
  const noteById = new Map(input.notes.map((note) => [note.id, note]))
  const noteTypeById = new Map(input.noteTypes.map((noteType) => [noteType.id, noteType]))
  const available = new Set(input.assets.map((asset) => normalizeFilename(asset.filename)))
  return input.cards.map((card) => {
    const note = noteById.get(card.noteId)
    const noteType = note ? noteTypeById.get(note.noteTypeId) : undefined
    if (!note || !noteType) return card
    const requirements = mediaRequirementsForCard(card, note, noteType)
    const missing = requirements.promptRequiredMedia.filter((filename) => !available.has(normalizeFilename(filename)))
    return {
      ...card,
      ...requirements,
      // Media is an operational overlay only. Supplying/removing it never mutates
      // suspension, dormancy, due state, memory state, or review history.
      promptRequiredMedia: requirements.promptRequiredMedia,
      missingPromptMedia: missing,
      supplementaryMedia: requirements.supplementaryMedia,
    }
  })
}

export function missingPromptMedia(card: CardRecord, assets: MediaAssetRecord[]): string[] {
  const available = new Set(assets.map((asset) => normalizeFilename(asset.filename)))
  return card.promptRequiredMedia.filter((filename) => !available.has(normalizeFilename(filename)))
}
