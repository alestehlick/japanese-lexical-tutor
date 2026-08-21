import { access, cp, mkdir, readdir, rm } from 'node:fs/promises'
import { resolve } from 'node:path'

const root = process.cwd()
const dist = resolve(root, 'dist')
if (process.env.VITE_E2E_LOCAL_ONLY === 'true') process.exit(0)
const entries = await readdir(dist, { withFileTypes: true })
let source
for (const entry of entries) {
  if (!entry.isDirectory() || ['client', 'server', '.openai'].includes(entry.name)) continue
  const candidate = resolve(dist, entry.name)
  try {
    await access(resolve(candidate, 'index.js'))
    source = candidate
    break
  } catch {
    // Public asset directories are not Worker output.
  }
}
if (!source) throw new Error('Cloudflare Worker build output was not found.')
const server = resolve(dist, 'server')
await rm(server, { recursive: true, force: true })
await cp(source, server, { recursive: true })

const metadata = resolve(dist, '.openai')
await mkdir(metadata, { recursive: true })
await cp(resolve(root, '.openai', 'hosting.json'), resolve(metadata, 'hosting.json'))
try {
  await cp(resolve(root, 'drizzle'), resolve(metadata, 'drizzle'), { recursive: true })
} catch (error) {
  if (error?.code !== 'ENOENT') throw error
}
