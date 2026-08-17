import { createHash } from 'node:crypto'
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDirectory = dirname(fileURLToPath(import.meta.url))
const projectDirectory = resolve(scriptDirectory, '..')
const releaseFilename = 'Japanese_Frequency_001-500_v2_3.tsv'

function argument(name) {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : undefined
}

function parseTsv(text) {
  const records = []
  let record = []
  let field = ''
  let quoted = false

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]
    const next = text[index + 1]
    if (quoted) {
      if (character === '"' && next === '"') {
        field += '"'
        index += 1
      } else if (character === '"') {
        quoted = false
      } else {
        field += character
      }
    } else if (character === '"') {
      quoted = true
    } else if (character === '\t') {
      record.push(field)
      field = ''
    } else if (character === '\n') {
      record.push(field.endsWith('\r') ? field.slice(0, -1) : field)
      records.push(record)
      record = []
      field = ''
    } else {
      field += character
    }
  }

  if (field || record.length) {
    record.push(field.endsWith('\r') ? field.slice(0, -1) : field)
    records.push(record)
  }

  const [rawHeader, ...rows] = records
  if (!rawHeader) throw new Error('The canonical TSV is empty.')
  const header = rawHeader.map((name, index) =>
    index === 0 ? name.replace(/^\uFEFF/, '') : name,
  )
  return rows
    .filter((row) => row.some((value) => value !== ''))
    .map((row, rowIndex) => {
      if (row.length !== header.length) {
        throw new Error(
          `Row ${rowIndex + 2} has ${row.length} fields; expected ${header.length}.`,
        )
      }
      return Object.fromEntries(header.map((name, index) => [name, row[index] ?? '']))
    })
}

function count(rows, predicate) {
  return rows.filter(predicate).length
}

function validate(rows) {
  if (rows.length !== 500) throw new Error(`Expected 500 lexemes; found ${rows.length}.`)
  const ids = new Set(rows.map((row) => row.StableID))
  if (ids.size !== rows.length) throw new Error('StableIDs are not unique.')
  if ([...ids].some((id) => !/^KF\d{5}$/.test(id))) {
    throw new Error('At least one StableID does not match the canonical KF00000 form.')
  }

  const counts = {
    lexemes: rows.length,
    printToSound: count(rows, (row) => row.MakeReading === '1'),
    listeningToLexeme: count(rows, (row) => row.MakeListening === '1'),
    anchoredProduction: count(rows, (row) => row.MakeProduction === '1'),
    listeningWord: count(rows, (row) => row.ListeningDecision === 'word'),
    listeningPhrase: count(rows, (row) => row.ListeningDecision === 'phrase'),
    listeningAdaptive: count(rows, (row) => row.ListeningDecision === 'adaptive'),
    listeningNone: count(rows, (row) => row.ListeningDecision === 'none'),
  }

  const expected = {
    printToSound: 500,
    listeningToLexeme: 243,
    anchoredProduction: 175,
    listeningWord: 229,
    listeningPhrase: 14,
    listeningAdaptive: 162,
    listeningNone: 95,
  }
  for (const [key, value] of Object.entries(expected)) {
    if (counts[key] !== value) {
      throw new Error(`Expected ${value} for ${key}; found ${counts[key]}.`)
    }
  }

  return counts
}

const sourceArgument = argument('--source')
if (!sourceArgument) {
  throw new Error('Usage: pnpm import-data -- --source <v2.3 source directory or release TSV>')
}

const sourcePath = resolve(sourceArgument)
const tsvPath = statSync(sourcePath).isDirectory()
  ? join(sourcePath, 'release', releaseFilename)
  : sourcePath
const sourceBytes = readFileSync(tsvPath)
const sourceHash = createHash('sha256').update(sourceBytes).digest('hex')
const rows = parseTsv(sourceBytes.toString('utf8'))
const counts = validate(rows)
const outputPath = join(projectDirectory, 'src', 'data', 'lexemes.json')
const provenancePath = join(projectDirectory, 'src', 'data', 'provenance.json')

writeFileSync(outputPath, `${JSON.stringify(rows, null, 2)}\n`, 'utf8')
writeFileSync(
  provenancePath,
  `${JSON.stringify(
    {
      canonicalSourceVersion: '2.3',
      sourceFilename: releaseFilename,
      sourceSha256: sourceHash,
      fieldNames: Object.keys(rows[0] ?? {}),
      counts,
    },
    null,
    2,
  )}\n`,
  'utf8',
)

console.log(`Imported ${counts.lexemes} canonical lexemes from ${tsvPath}.`)
