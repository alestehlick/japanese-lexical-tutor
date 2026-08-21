# Japanese Lexical Tutor

Version 3 is an iPad-first, offline-capable Japanese lexical tutor with one private canonical cloud collection and an IndexedDB working cache on every device. The learning architecture remains Anki-shaped—Deck → Note Type → Note → Card—and Print → Sound, Listening → Lexeme, and Anchored Production retain independent FSRS schedules.

The production frontend is designed for GitHub Pages. Supabase provides passwordless authentication, PostgreSQL transactions and row-level security, immutable review history, and private content-addressed media storage. The public build contains no personal APKG, history, or lexical audio.

Production remains locked until the deployment and physical-iPad gates in [the release audit](docs/RELEASE_AUDIT.md) are signed off.

## Core behavior

- modern `collection.anki21b` and legacy `collection.anki21`/`collection.anki2` APKG import, decoded locally;
- exact preservation of Anki identities, raw fields/templates/CSS, deck configuration, queue/due semantics, suspension/burial, FSRS memory state, and ordered review rows;
- a live-study gate that accepts only exact, current-compatible scheduling migrations;
- independent FSRS-6 state per generated card, production fuzz, imported retention and compatible Anki FSRS parameters;
- immutable live reviews, disposable Test-mode cards/history, and idempotent +15-minute adaptive Listening activation;
- transactional offline review writes followed by a durable outbox, mutation receipts, compare-and-swap revisions, and automatic same-card review rebasing;
- resumable, SHA-256-verified private media bootstrap and a coarse IndexedDB collection cache optimized for Safari;
- sandboxed Anki template JavaScript with no same-origin or network capability;
- full versioned backup/restore with validated media bytes;
- prompt-style PWA updates that are deferred until the reviewer is exited.

## First production migration

1. Deploy the Supabase schema and configure authentication using [Supabase setup](docs/SUPABASE_SETUP.md).
2. Configure GitHub Pages secrets and deploy using [deployment and migration](docs/DEPLOYMENT.md).
3. Sign in on the first trusted device. An unmigrated starter collection is never uploaded.
4. Import the real APKG. Confirm `Scheduling fidelity: exact` and `Live gate: Passed` before replacement.
5. Keep the downloaded safety backup. Let the first cloud upload finish before locking the device.
6. Sign in on the iPad and wait for the complete private collection/media bootstrap.
7. Complete every mandatory item in [the physical iPad checklist](docs/IPAD_ACCEPTANCE.md) before switching away from Anki.

Do not review the same due cards in Anki after starting live reviews here. Keep Anki and the APKG as a rollback source until the acceptance period is complete.

## Local development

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

Inspect selected card IDs without printing note content:

```text
pnpm audit:apkg -- --file "C:/private/path/collection.apkg" --card-id 123
```

Local-only UI testing uses `VITE_E2E_LOCAL_ONLY=true`. A production build without valid Supabase settings intentionally shows a locked setup screen rather than creating a second local-only collection.

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Data model](docs/DATA_MODEL.md)
- [Security and synchronization](docs/SECURITY_SYNC.md)
- [Supabase setup](docs/SUPABASE_SETUP.md)
- [Deployment and migration](docs/DEPLOYMENT.md)
- [Anki compatibility](docs/ANKI_COMPATIBILITY.md)
- [Anki migration](docs/ANKI_MIGRATION.md)
- [Physical iPad acceptance](docs/IPAD_ACCEPTANCE.md)
- [Release audit](docs/RELEASE_AUDIT.md)
