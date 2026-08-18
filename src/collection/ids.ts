export function appId(prefix: string, importedId?: string | number): string {
  return importedId === undefined
    ? `${prefix}:${crypto.randomUUID()}`
    : `${prefix}:anki:${String(importedId)}`
}

export function deterministicCardId(noteId: string, templateId: string): string {
  return `card:generated:${encodeURIComponent(noteId)}:${encodeURIComponent(templateId)}`
}

export function normalizeFilename(value: string): string {
  return value.trim().replace(/\\/g, '/').split('/').pop()!.toLocaleLowerCase('en-US')
}

export function mediaAssetId(filename: string, digest: string): string {
  return `media:${digest}:${encodeURIComponent(normalizeFilename(filename))}`
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk))
  }
  return btoa(binary)
}

export function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value)
  return Uint8Array.from(binary, (character) => character.charCodeAt(0))
}

export async function sha256(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes).buffer
  const digest = await crypto.subtle.digest('SHA-256', copy)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}
