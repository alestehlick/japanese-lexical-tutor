# Architecture

## Product boundary

The durable learning model is generic:

```text
Deck
Note Type → ordered Fields + ordered Templates + shared CSS
Note      → arbitrary field values + tags + source identity
Card      → Note + Template + Deck + independent FSRS state + operational overlays
```

`StableID` and the three Japanese learning roles are optional semantic annotations. They enable Vocabulary Japanese behavior without making arbitrary imported note types invalid.

The iPad reviewer is the primary runtime. Collection management is lazy-loaded; the reviewer, queue, scheduler, media playback, and offline commit path stay in the main bundle.

## Shared Cloudflare collection and offline cache

Cloudflare D1 is the canonical store. The requested no-login deployment has exactly one shared `jlt_collections` row. Revisioned JSON entities store notes, cards, FSRS state, settings, activation state, migration metadata, and content-addressed media metadata. Review rows are append-only. R2 contains media at `shared-cloudflare/collection/hash/id` paths.

IndexedDB is the complete offline working cache, not a second authority. Schema 6 stores each collection entity set as one coarse cache record, avoiding Safari's severe per-row write overhead while keeping review commits atomic. Sync state, the durable outbox, conflict quarantine, and resumable R2-media staging use separate stores.

On a fresh device, the app opens directly, downloads the complete authoritative snapshot, verifies every media byte count and SHA-256, validates the reconstructed collection, and atomically switches the local cache. Verified media batches are staged durably so a connection loss resumes rather than restarts the transfer.

Routine sync uses a lightweight collection identity check and incremental change cursor. A full snapshot is reserved for fresh-device bootstrap, missing-history recovery, and review-conflict rebase.

## Offline review transaction

A grade atomically compares the current cached card with the presented state, writes the next independent FSRS state, appends a unique immutable event, and updates collection metadata. The next sync derives an outbox mutation. The Cloudflare Worker uses a D1 transaction batch to compare the card revision, append all events, update the card, write change-log entries, and store an idempotency receipt.

If two devices review the same card, the losing mutation is quarantined. The client reloads the latest server card, replays the local ratings in timestamp order using the same FSRS configuration, and submits a new compare-and-swap batch. Neither review event is discarded. Ordinary entity conflicts are retried on the latest revision; rejected or structurally unresolvable conflicts remain visible and lock live study.

## APKG import and backup replacement

ZIP, zstd, protobuf, SQLite/WASM, and validation run locally. The importer creates an in-memory `CollectionSnapshot` and validates references, identities, field order, queue/due meaning, scheduler state, history chronology, FSRS parameters, media hashes, and live eligibility before writing.

Commit first downloads a safety backup, then replaces the coarse collection-cache records in one IndexedDB transaction. Parse, validation, or transaction failure leaves the installed collection unchanged. An empty Cloudflare project cannot be seeded from the bundled unmigrated starter; only an exact live APKG can create the canonical collection.

## Template and media isolation

Each card uses an iframe with `sandbox="allow-scripts"` and no same-origin, forms, navigation, downloads, or popup privileges. Its CSP blocks connections, frames, and unbound resources. Imported inline scripts are converted to data-source scripts so the parent application's CSP can continue to forbid inline execution; the iframe remains an opaque origin. Bound media becomes Blob URLs inside the sandbox.

The injected bridge accepts token-scoped template-ready, typed-answer, hint, audio, error, and HTTPS-link messages. Grading, scheduler state, navigation, IndexedDB, and cloud calls remain parent-owned. Programmatic template autoplay is suppressed; a persistent parent-owned audio element handles prompt and answer playback while the user's tap activation is valid.

## Queue and scheduling

Cards are ordered by actionability and due time. User suspension, imported burial, session burial, pedagogical dormancy, and missing prompt media are separate overlays and never overwrite the FSRS state. Immediate siblings are avoided when another due note exists. Adaptive Listening activation is idempotent and targets exactly +15 minutes; an already-active/mature or user-suspended sibling is not rescheduled.

The first native grade converts a preserved imported card to serialized `ts-fsrs` state using per-card/deck retention and compatible imported weights. Imported state remains unchanged before that grade. Production fuzz is enabled; deterministic tests explicitly disable it.

## PWA lifecycle

The service worker precaches the shell, lazy chunks, public artwork, default data, SQLite WASM, and icons. Personal media is never precached or published. Updates are checked on load, hourly, and foreground; a waiting worker is applied only after the learner exits the reviewer and taps the update prompt.
