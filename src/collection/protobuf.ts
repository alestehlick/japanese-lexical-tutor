export type ProtoValue = bigint | Uint8Array
export type ProtoFields = Map<number, ProtoValue[]>

function readVarint(bytes: Uint8Array, start: number): { value: bigint; next: number } {
  let value = 0n
  let shift = 0n
  let index = start
  while (index < bytes.length && shift <= 63n) {
    const byte = bytes[index++]!
    value |= BigInt(byte & 0x7f) << shift
    if ((byte & 0x80) === 0) return { value, next: index }
    shift += 7n
  }
  throw new Error('Invalid or truncated protobuf varint.')
}

export function decodeProto(bytes: Uint8Array): ProtoFields {
  const fields: ProtoFields = new Map()
  let index = 0
  while (index < bytes.length) {
    const tag = readVarint(bytes, index)
    index = tag.next
    const field = Number(tag.value >> 3n)
    const wire = Number(tag.value & 7n)
    let value: ProtoValue
    if (wire === 0) {
      const decoded = readVarint(bytes, index)
      value = decoded.value
      index = decoded.next
    } else if (wire === 1) {
      if (index + 8 > bytes.length) throw new Error('Truncated 64-bit protobuf field.')
      value = bytes.slice(index, index + 8)
      index += 8
    } else if (wire === 2) {
      const length = readVarint(bytes, index)
      index = length.next
      const size = Number(length.value)
      if (!Number.isSafeInteger(size) || index + size > bytes.length) {
        throw new Error('Invalid protobuf length-delimited field.')
      }
      value = bytes.slice(index, index + size)
      index += size
    } else if (wire === 5) {
      if (index + 4 > bytes.length) throw new Error('Truncated 32-bit protobuf field.')
      value = bytes.slice(index, index + 4)
      index += 4
    } else {
      throw new Error(`Unsupported protobuf wire type ${wire}.`)
    }
    const values = fields.get(field) ?? []
    values.push(value)
    fields.set(field, values)
  }
  return fields
}

export function protoVarint(fields: ProtoFields, field: number, fallback = 0): number {
  const value = fields.get(field)?.[0]
  return typeof value === 'bigint' ? Number(value) : fallback
}

export function protoBytes(fields: ProtoFields, field: number): Uint8Array | undefined {
  const value = fields.get(field)?.[0]
  return value instanceof Uint8Array ? value : undefined
}

export function protoString(fields: ProtoFields, field: number, fallback = ''): string {
  const value = protoBytes(fields, field)
  return value ? new TextDecoder().decode(value) : fallback
}

export function protoMessages(fields: ProtoFields, field: number): ProtoFields[] {
  return (fields.get(field) ?? [])
    .filter((value): value is Uint8Array => value instanceof Uint8Array)
    .map(decodeProto)
}

export function protoFloat32(fields: ProtoFields, field: number): number | undefined {
  const value = fields.get(field)?.[0]
  if (!(value instanceof Uint8Array) || value.byteLength !== 4) return undefined
  return new DataView(value.buffer, value.byteOffset, value.byteLength).getFloat32(0, true)
}

export function protoPackedFloat32(fields: ProtoFields, field: number): number[] {
  const output: number[] = []
  for (const value of fields.get(field) ?? []) {
    if (!(value instanceof Uint8Array) || value.byteLength % 4 !== 0) continue
    const view = new DataView(value.buffer, value.byteOffset, value.byteLength)
    for (let offset = 0; offset < value.byteLength; offset += 4) output.push(view.getFloat32(offset, true))
  }
  return output
}

export interface ModernMediaEntry {
  archiveIndex: number
  name: string
  byteSize: number
  sha1?: Uint8Array
}

export function decodeModernMediaManifest(bytes: Uint8Array): ModernMediaEntry[] {
  return protoMessages(decodeProto(bytes), 1).map((entry, index) => ({
    archiveIndex: protoVarint(entry, 255, index),
    name: protoString(entry, 1),
    byteSize: protoVarint(entry, 2),
    sha1: protoBytes(entry, 3),
  }))
}
