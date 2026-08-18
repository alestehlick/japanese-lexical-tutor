import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

const args = process.argv.slice(2).filter((value) => value !== '--')
const fileIndex = args.indexOf('--file')
const filename = fileIndex >= 0 ? args[fileIndex + 1] : undefined
const cardIds = args.flatMap((value, index) => value === '--card-id' && args[index + 1] ? [args[index + 1]] : [])
if (!filename || !existsSync(resolve(filename))) {
  console.error('Usage: pnpm audit:apkg -- --file /path/to/deck.apkg --card-id 123 [--card-id 456]')
  process.exit(2)
}
const result = spawnSync(process.execPath, [resolve('node_modules/vitest/vitest.mjs'), 'run', '--disableConsoleIntercept', 'src/test/collection-foundation.test.ts'], {
  stdio: 'inherit',
  env: { ...process.env, JLT_CANONICAL_APKG: resolve(filename), JLT_MIGRATION_AUDIT: '1', JLT_AUDIT_CARD_IDS: cardIds.join(',') },
})
process.exit(result.status ?? 1)
