# Japanese Lexical Tutor

Revision 2 is an offline-first, browser-local Japanese lexical tutor with an Anki-shaped collection foundation: Note Type → Note → Card. It can import modern and legacy APKG files without uploading learner data, preserve authoring source and Anki identities, manage media in IndexedDB, and study independently scheduled retrieval directions with FSRS.

The bundled Vocabulary Japanese v2.3 content is a default collection, not a hard-coded runtime schema. Its 500 notes generate 918 cards across Print → Sound, Listening → Lexeme, and Anchored Production roles. Arbitrary note types, fields, templates, decks, tags, and notes can be imported or authored.

The bundled release APKG contains no personal review history. The default installation is therefore deliberately `unmigrated`: permanent Study is locked, while disposable Test mode is available. A package enters `live` only when its stored review history, per-card memory state, desired retention, and compatible FSRS parameters pass validation. See [Anki migration](docs/ANKI_MIGRATION.md).

## Implemented surface

- modern `collection.anki21b` APKG import (zstd collection, protobuf media map, compressed media members)
- legacy `collection.anki21` and `collection.anki2` import
- preservation of note/card IDs, GUIDs, raw fields/HTML, tags, templates, CSS, deck state, suspension, flags, due state, repetitions/lapses, FSRS memory data, and ordered review logs
- local Note Type manager, note editor, Browse, template preview, suspend/bury/forget operations with schedule-preserving state overlays
- sandboxed template JavaScript with a narrow postMessage bridge and no parent origin access
- deterministic card generation with independent card schedules
- IndexedDB media library, multi-file/ZIP audio import, automatic/manual matching, SHA-256 checks, and prompt-only media blocking; missing answer media is diagnostic
- idempotent Listening activation at +15 minutes with explicit backlog priority
- versioned full-collection ZIP backup/restore, including authoring data, schedules, history, migrations, and media bytes
- installable GitHub Pages PWA with explicit audio failure/replay handling

The exact supported/partial/unsupported boundary is documented in [Anki compatibility](docs/ANKI_COMPATIBILITY.md).

## Scheduling

`ts-fsrs` 5.4.1 (FSRS-6) is pinned. Production scheduling enables interval fuzz, uses a 0.90 fallback requested retention, 36,500-day maximum interval, 1m/10m learning steps, and a 10m relearning step. Imported card retention, deck retention, and compatible Anki FSRS-4/5/6 parameter vectors take precedence when present. A modern Anki deck with all stored FSRS parameter vectors empty is treated as Anki's legitimate default-parameter state, so `ts-fsrs` uses its FSRS-6 defaults rather than receiving an invalid empty custom vector. Automated tests explicitly disable fuzz where exact repeatability is required.

Imported due and memory state are not changed until the learner grades that card in the web reviewer. Every card—including sibling directions from one note—owns its own scheduler state.

## Local development

Node 22.15 or newer and pnpm are required.

```text
pnpm install
pnpm dev
```

Quality gate:

```text
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

Run the real-package integration check without committing the package:

```text
pnpm test:apkg -- --file /path/to/deck.apkg
```

The same command accepts the supplied source ZIP and discovers its nested APKG. The Vite production base is `/japanese-lexical-tutor/`; pushes to `main` deploy `dist/` through GitHub Pages Actions.

Inspect selected source card IDs without logging note content:

```text
pnpm audit:apkg -- --file /path/to/deck.apkg --card-id 123 --card-id 456
```

## Privacy

Personal packages, notes, media, schedules, review history, and backups remain in the browser unless the learner explicitly downloads a backup. APKG parsing is local. No personal APKG or learner history is part of the repository or Pages build.

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Data model](docs/DATA_MODEL.md)
- [Anki compatibility](docs/ANKI_COMPATIBILITY.md)
- [Anki migration and fidelity gates](docs/ANKI_MIGRATION.md)
- [Evidence policy](docs/EVIDENCE_POLICY.md)
- [Roadmap](docs/ROADMAP.md)
- [iPad/PWA acceptance checklist](docs/IPAD_ACCEPTANCE.md)
