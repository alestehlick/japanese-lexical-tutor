import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

const args = process.argv.slice(2).filter((value) => value !== '--')
const fileIndex = args.indexOf('--file')
const filename = fileIndex >= 0 ? args[fileIndex + 1] : undefined

if (!filename) {
  console.error('Usage: pnpm test:apkg -- --file /path/to/deck.apkg')
  process.exit(2)
}

const absolute = resolve(filename)
if (!existsSync(absolute)) {
  console.error(`APKG fixture not found: ${absolute}`)
  process.exit(2)
}

const result = spawnSync(
  process.execPath,
  [resolve('node_modules/vitest/vitest.mjs'), 'run', '--disableConsoleIntercept', 'src/test/collection-foundation.test.ts'],
  { stdio: 'inherit', env: { ...process.env, JLT_CANONICAL_APKG: absolute, JLT_MIGRATION_AUDIT: '1' } },
)
process.exit(result.status ?? 1)
