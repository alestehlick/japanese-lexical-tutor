import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { unzipSync, strFromU8 } from 'fflate'

const sourceIndex = process.argv.indexOf('--source')
if (sourceIndex < 0 || !process.argv[sourceIndex + 1]) {
  throw new Error('Usage: node scripts/build-default-collection.mjs --source /path/to/Vocabulary_Japanese_Source.zip')
}

const sourcePath = path.resolve(process.argv[sourceIndex + 1])
const outer = unzipSync(fs.readFileSync(sourcePath))
const find = (suffix) => {
  const key = Object.keys(outer).find((name) => name.endsWith(suffix))
  if (!key) throw new Error(`Source archive is missing ${suffix}.`)
  return outer[key]
}
const template = (filename) => strFromU8(find(`/anki/templates/${filename}`))
const shared = template('shared.js')
const injectShared = (source) => source.replace('/*__JFREQ_SHARED_JS__*/', shared)
const lexemes = JSON.parse(fs.readFileSync('src/data/lexemes.json', 'utf8'))
const available = JSON.parse(fs.readFileSync('src/data/available-media.json', 'utf8')).available
const fieldNames = Object.keys(lexemes[0])
const noteTypeId = 'notetype:default:vocabulary-japanese-v2.3'
const deckId = 'deck:default:vocabulary-japanese'
const templates = [
  { id: 'template:default:print-to-sound', name: 'Print → Sound', ordinal: 0, frontHtml: injectShared(template('print_front.html')), backHtml: injectShared(template('print_back.html')), learningRole: 'print_to_sound' },
  { id: 'template:default:listening-to-lexeme', name: 'Listening → Lexeme', ordinal: 1, frontHtml: injectShared(template('listening_front.html')), backHtml: injectShared(template('listening_back.html')), learningRole: 'listening_to_lexeme' },
  { id: 'template:default:anchored-production', name: 'Anchored Production', ordinal: 2, frontHtml: injectShared(template('production_front.html')), backHtml: injectShared(template('production_back.html')), learningRole: 'anchored_production' },
]
const noteTypes = [{
  id: noteTypeId,
  name: 'Vocabulary Japanese v2.3',
  kind: 'standard',
  fields: fieldNames.map((name, ordinal) => ({ id: `field:default:${name}`, name, ordinal, isSortField: name === 'Target', ...(name === 'StableID' ? { unique: true } : {}) })),
  templates,
  css: template('style.css'),
  sortFieldOrdinal: fieldNames.indexOf('Target'),
  source: 'default',
}]
const notes = lexemes.map((lexeme) => ({
  id: `note:default:${lexeme.StableID}`,
  noteTypeId,
  fields: fieldNames.map((name) => String(lexeme[name] ?? '')),
  tags: String(lexeme.ExtraTags || '').trim().split(/\s+/).filter(Boolean),
  sortField: lexeme.Target,
  stableId: lexeme.StableID,
  flags: 0,
  source: 'default',
}))
const due = '2026-08-12T00:00:00.000Z'
const cards = []
for (const lexeme of lexemes) {
  const noteId = `note:default:${lexeme.StableID}`
  const definitions = [
    ['MakeReading', templates[0]],
    ['MakeListening', templates[1]],
    ['MakeProduction', templates[2]],
  ]
  for (const [flag, cardTemplate] of definitions) {
    if (lexeme[flag] !== '1') continue
    const id = `card:default:${lexeme.StableID}:${cardTemplate.ordinal}`
    const promptRequiredMedia = cardTemplate.learningRole === 'listening_to_lexeme' && lexeme.ListeningAudioFilename ? [lexeme.ListeningAudioFilename] : []
    const missingPromptMedia = promptRequiredMedia.filter((filename) => !available.some((candidate) => candidate.toLowerCase() === filename.toLowerCase()))
    const supplementaryMedia = cardTemplate.learningRole === 'listening_to_lexeme'
      ? (lexeme.WordAudioFilename && lexeme.WordAudioFilename !== lexeme.ListeningAudioFilename ? [lexeme.WordAudioFilename] : [])
      : (lexeme.WordAudioFilename ? [lexeme.WordAudioFilename] : [])
    cards.push({
      id,
      noteId,
      deckId,
      templateId: cardTemplate.id,
      templateOrdinal: cardTemplate.ordinal,
      learningRole: cardTemplate.learningRole,
      state: 'new',
      userSuspended: false,
      sessionBuried: false,
      dormantByPedagogy: cardTemplate.learningRole === 'listening_to_lexeme' && lexeme.ListeningDecision === 'adaptive',
      dueAt: due,
      dueSort: Date.parse(due),
      flags: 0,
      fsrsState: { due, stability: 0, difficulty: 0, elapsed_days: 0, scheduled_days: 0, learning_steps: 0, reps: 0, lapses: 0, state: 0 },
      promptRequiredMedia,
      missingPromptMedia,
      supplementaryMedia,
      generationFingerprint: `${noteId}::${cardTemplate.id}`,
      source: 'default',
    })
  }
}
const seed = {
  decks: [{ id: deckId, name: 'Vocabulary Japanese', descriptionHtml: 'Canonical v2.3 development/default collection.', source: 'default' }],
  noteTypes,
  notes,
  cards,
  // Lexical audio is private learner data and is imported into private cloud
  // storage. The public seed deliberately contains no audio payloads.
  // Public artwork is loaded directly by the shell. Personal study media is
  // imported from the user's APKG and kept in IndexedDB/private cloud storage.
  mediaFilenames: [],
}
fs.mkdirSync('public/data', { recursive: true })
fs.writeFileSync('public/data/default-collection.json', `${JSON.stringify(seed)}\n`)
console.log(`Wrote public/data/default-collection.json: ${notes.length} notes, ${cards.length} cards, ${available.length} media assets.`)
