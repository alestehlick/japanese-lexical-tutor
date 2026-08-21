# Japanese Lexical Tutor

Japanese Lexical Tutor is an iPad-first, offline-capable tutor with one canonical collection in Cloudflare D1 and content-addressed media in Cloudflare R2. It opens directly with no app login. IndexedDB is a durable offline cache/outbox so an interrupted or offline review is never the only transient in-memory copy; it synchronizes automatically when the device reconnects.

Production: <https://japanese-lexical-tutor.alestehlick.chatgpt.site>

The Anki-shaped learning architecture—Deck → Note Type → Note → Card—is preserved. Print → Sound, Listening → Lexeme, and Anchored Production keep independent FSRS schedules.

## Guarantees

- modern `collection.anki21b` and legacy `collection.anki21`/`collection.anki2` APKG import;
- exact preservation of Anki identities, templates/CSS, deck configuration, queue/due state, FSRS memory state, suspension/burial, and ordered review rows;
- a live-study gate that accepts only exact, current-compatible scheduling migrations;
- immutable Cloudflare review history and idempotent offline/reconnect delivery;
- automatic fresh-device bootstrap, conflict quarantine, and SHA-256 verified R2 media;
- disposable Test mode that never uploads;
- full versioned backup/restore;
- sandboxed card templates and reviewer-safe PWA updates;
- no personal APKG, history, or audio committed to the public repository.

The deliberately public/no-login API means anyone who discovers the API can read or alter its one shared collection. That is the requested operating mode, not private multi-user security. See [security and sync](docs/SECURITY_SYNC.md).

## Development and verification

Node 22.15+ and pnpm are required.

```text
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm test
pnpm exec playwright install chromium webkit
pnpm test:e2e
pnpm build
```

Run the real-package acceptance test without copying or committing the package:

```text
pnpm test:apkg -- --file "C:/private/path/collection.apkg"
```

The Cloudflare Sites build contains `dist/client`, `dist/server/index.js`, `.openai/hosting.json`, and the D1 migrations. `VITE_E2E_LOCAL_ONLY=true` exists only for the isolated browser-test server.

## Release

Follow [Cloudflare setup and deployment](docs/CLOUDFLARE_SETUP.md), [migration](docs/DEPLOYMENT.md), and the mandatory [physical iPad checklist](docs/IPAD_ACCEPTANCE.md). The [release audit](docs/RELEASE_AUDIT.md) is the authority for whether it is safe to switch from Anki.

Additional design references: [architecture](docs/ARCHITECTURE.md), [data model](docs/DATA_MODEL.md), [Anki compatibility](docs/ANKI_COMPATIBILITY.md), and [Anki migration](docs/ANKI_MIGRATION.md).
