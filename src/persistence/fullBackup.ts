import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import type { CollectionSnapshot, MediaAssetRecord, ValidatedBackupRestore } from '../collection/types'
import { normalizeCardState } from '../collection/cardState'
import { applyMediaAvailability } from '../collection/media'
import { DATABASE_SCHEMA_VERSION } from '../config'
import { validateCollectionSnapshot } from '../import/validation'

interface BackupMediaManifest {
  id: string
  filename: string
  mimeType: string
  byteSize: number
  sha256: string
  importedAt: string
  provenance: MediaAssetRecord['provenance']
  bindings: MediaAssetRecord['bindings']
  path: string
}

interface FullBackupManifest {
  format: 'japanese-lexical-tutor-collection'
  version: 2
  exportedAt: string
  collection: Omit<CollectionSnapshot, 'media'>
  media: BackupMediaManifest[]
}

export async function createFullBackup(snapshot: CollectionSnapshot): Promise<Blob> {
  const files: Record<string, Uint8Array> = {}
  const media: BackupMediaManifest[] = []
  for (const [index, asset] of snapshot.media.entries()) {
    const path = `media/${String(index).padStart(6, '0')}`
    files[path] = new Uint8Array(await asset.blob.arrayBuffer())
    media.push({
      id: asset.id,
      filename: asset.filename,
      mimeType: asset.mimeType,
      byteSize: asset.byteSize,
      sha256: asset.sha256,
      importedAt: asset.importedAt,
      provenance: asset.provenance,
      bindings: asset.bindings,
      path,
    })
  }
  const manifest: FullBackupManifest = {
    format: 'japanese-lexical-tutor-collection',
    version: 2,
    exportedAt: new Date().toISOString(),
    collection: { ...snapshot, media: undefined } as unknown as Omit<CollectionSnapshot, 'media'>,
    media,
  }
  files['manifest.json'] = strToU8(`${JSON.stringify(manifest, null, 2)}\n`)
  const bytes = zipSync(files, { level: 6 })
  return new Blob([new Uint8Array(bytes)], { type: 'application/zip' })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export async function parseFullBackup(file: File | Uint8Array): Promise<ValidatedBackupRestore> {
  const bytes = file instanceof File ? new Uint8Array(await file.arrayBuffer()) : file
  let files: Record<string, Uint8Array>
  try {
    files = unzipSync(bytes)
  } catch {
    throw new Error('Backup is not a readable ZIP container.')
  }
  const rawManifest = files['manifest.json']
  if (!rawManifest) throw new Error('Backup manifest.json is missing.')
  let parsed: unknown
  try {
    parsed = JSON.parse(strFromU8(rawManifest))
  } catch {
    throw new Error('Backup manifest is not valid JSON.')
  }
  if (!isRecord(parsed) || parsed.format !== 'japanese-lexical-tutor-collection' || parsed.version !== 2) {
    throw new Error('Unsupported collection backup format or version.')
  }
  if (!isRecord(parsed.collection) || !Array.isArray(parsed.media)) throw new Error('Backup manifest has an invalid collection shape.')
  const media: MediaAssetRecord[] = parsed.media.map((value, index) => {
    if (!isRecord(value) || typeof value.path !== 'string' || typeof value.filename !== 'string' || typeof value.sha256 !== 'string') {
      throw new Error(`Backup media entry ${index + 1} is invalid.`)
    }
    const payload = files[value.path]
    if (!payload) throw new Error(`Backup media payload is missing: ${value.path}`)
    return {
      id: String(value.id),
      filename: value.filename,
      mimeType: String(value.mimeType || 'application/octet-stream'),
      byteSize: Number(value.byteSize),
      sha256: value.sha256,
      importedAt: String(value.importedAt),
      provenance: 'backup_restore',
      bindings: Array.isArray(value.bindings) ? value.bindings as MediaAssetRecord['bindings'] : [],
      blob: new Blob([new Uint8Array(payload)], { type: String(value.mimeType || 'application/octet-stream') }),
    }
  })
  const raw = { ...(parsed.collection as unknown as Omit<CollectionSnapshot, 'media'>), media }
  const now = new Date().toISOString()
  const snapshot: CollectionSnapshot = {
    ...raw,
    metadata: { ...raw.metadata, schemaVersion: DATABASE_SCHEMA_VERSION, updatedAt: now },
    cards: applyMediaAvailability({ cards: raw.cards.map((card) => normalizeCardState(card)), notes: raw.notes, noteTypes: raw.noteTypes, assets: media }),
  }
  const validation = await validateCollectionSnapshot(snapshot)
  return {
    snapshot,
    report: {
      kind: 'jlt_full_backup',
      filename: file instanceof File ? file.name : 'collection-backup.jlt.zip',
      decks: snapshot.decks.length,
      noteTypes: snapshot.noteTypes.length,
      notes: snapshot.notes.length,
      cards: snapshot.cards.length,
      reviewEvents: snapshot.reviewEvents.length,
      mediaFiles: snapshot.media.length,
      warnings: validation.warnings,
      errors: validation.errors,
      canCommit: validation.errors.length === 0,
    },
  }
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}

export function backupFilename(prefix = 'japanese-lexical-tutor'): string {
  return `${prefix}-${new Date().toISOString().replace(/[:.]/g, '-')}.jlt.zip`
}
