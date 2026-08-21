export interface CloudConfiguration {
  url: string
  publishableKey: string
}

export function cloudConfiguration(): CloudConfiguration | null {
  const url = String(import.meta.env.VITE_SUPABASE_URL ?? '').trim()
  const publishableKey = String(import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? '').trim()
  if (!url || !publishableKey) return null
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:') return null
  } catch {
    return null
  }
  return { url, publishableKey }
}

export function cloudIsConfigured(): boolean {
  return cloudConfiguration() !== null
}
