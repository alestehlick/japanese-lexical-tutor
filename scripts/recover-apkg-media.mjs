import { createHash } from 'node:crypto'
import { zstdDecompressSync } from 'node:zlib'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { unzipSync } from 'fflate'

const scriptDirectory = dirname(fileURLToPath(import.meta.url))
const projectDirectory = resolve(scriptDirectory, '..')

function argument(name) {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : undefined
}

function readVarint(buffer, start) {
  let value = 0
  let shift = 0
  let offset = start
  while (offset < buffer.length) {
    const byte = buffer[offset]
    if (byte === undefined) throw new Error('Unexpected end of protobuf varint.')
    value += (byte & 0x7f) * 2 ** shift
    offset += 1
    if ((byte & 0x80) === 0) return { value, offset }
    shift += 7
  }
  throw new Error('Unterminated protobuf varint.')
}

function parseFields(buffer) {
  const fields = []
  let offset = 0
  while (offset < buffer.length) {
    const tag = readVarint(buffer, offset)
    offset = tag.offset
    const fieldNumber = tag.value >>> 3
    const wireType = tag.value & 7
    if (wireType === 0) {
      const decoded = readVarint(buffer, offset)
      fields.push({ fieldNumber, wireType, value: decoded.value })
      offset = decoded.offset
    } else if (wireType === 2) {
      const length = readVarint(buffer, offset)
      offset = length.offset
      const end = offset + length.value
      if (end > buffer.length) throw new Error('Invalid protobuf field length.')
      fields.push({ fieldNumber, wireType, value: buffer.subarray(offset, end) })
      offset = end
    } else {
      throw new Error(`Unsupported protobuf wire type ${wireType}.`)
    }
  }
  return fields
}

function parseMediaMapping(buffer) {
  return parseFields(buffer)
    .filter((field) => field.fieldNumber === 1 && field.wireType === 2)
    .map((field) => {
      const entryFields = parseFields(field.value)
      const filenameField = entryFields.find((item) => item.fieldNumber === 1)
      const sizeField = entryFields.find((item) => item.fieldNumber === 2)
      const hashField = entryFields.find((item) => item.fieldNumber === 3)
      if (!filenameField || !sizeField || !hashField) {
        throw new Error('Malformed APKG media entry.')
      }
      return {
        filename: Buffer.from(filenameField.value).toString('utf8'),
        size: Number(sizeField.value),
        sha1: Buffer.from(hashField.value).toString('hex'),
      }
    })
}

const apkgArgument = argument('--apkg')
if (!apkgArgument) {
  throw new Error('Usage: pnpm recover-media -- --apkg <canonical v2.3 APKG>')
}

const archive = unzipSync(new Uint8Array(readFileSync(resolve(apkgArgument))))
const compressedMapping = archive.media
if (!compressedMapping) throw new Error('The APKG has no media mapping.')
const mapping = parseMediaMapping(zstdDecompressSync(compressedMapping))
const mediaDirectory = join(projectDirectory, 'public', 'media')
mkdirSync(mediaDirectory, { recursive: true })

const available = []
for (const [index, entry] of mapping.entries()) {
  if (basename(entry.filename) !== entry.filename) {
    throw new Error(`Unsafe media filename: ${entry.filename}`)
  }
  const compressedAsset = archive[String(index)]
  if (!compressedAsset) throw new Error(`Missing APKG media payload ${index}.`)
  const asset = zstdDecompressSync(compressedAsset)
  const actualHash = createHash('sha1').update(asset).digest('hex')
  if (asset.length !== entry.size || actualHash !== entry.sha1) {
    throw new Error(`Integrity check failed for ${entry.filename}.`)
  }
  writeFileSync(join(mediaDirectory, entry.filename), asset)
  available.push(entry.filename)
}

available.sort((left, right) => left.localeCompare(right))
writeFileSync(
  join(projectDirectory, 'src', 'data', 'available-media.json'),
  `${JSON.stringify({ available, recoveredFrom: 'canonical-v2.3-apkg' }, null, 2)}\n`,
  'utf8',
)
console.log(`Recovered and verified ${available.length} canonical media assets.`)
