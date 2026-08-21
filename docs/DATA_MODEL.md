# Data model

## IndexedDB schema 6

| Store | Key | Purpose |
| --- | --- | --- |
| `collectionCache` | collection store name | Coarse arrays for decks, note types, notes, cards, media bytes, history, activations, settings, metadata, migrations, and disposable Test state |
| `syncState` | `cloud` | Cloudflare collection/device identity, incremental cursor, entity revisions/hashes, known immutable event IDs |
| `syncOutbox` | mutation UUID | Durable ordered entity, history, or atomic card+review mutations |
| `syncConflicts` | conflict ID | Preserved local/server payloads and review events awaiting automatic or operator resolution |
| `syncMediaStage` | collection/batch ID | Verified raw media bytes for resumable fresh-device bootstrap |

The older entity-per-row and Phase 1 stores remain in the database only as migration sources. Schema 5 packs an existing collection into the coarse cache without changing any entity. Schema 6 adds resumable R2-media staging. Media bytes are persisted as `ArrayBuffer` and reconstructed as `Blob` at the application boundary because WebKit cannot reliably clone `Blob` into IndexedDB.

## Cloudflare schema

| Table | Key | Purpose |
| --- | --- | --- |
| `jlt_collections` | collection UUID | Singleton canonical identity, bootstrap completion, generation |
| `jlt_entities` | collection/type/entity ID | JSON payload, tombstone, monotonically increasing revision |
| `jlt_review_events` | collection/event ID | Immutable review payload and indexed card/time |
| `jlt_changes` | global sequence | Incremental entity/review feed |
| `jlt_mutation_receipts` | collection/mutation ID | Idempotent result for every applied, conflicted, or rejected mutation |

The `FILES` R2 binding stores content-addressed objects beneath `shared-cloudflare/<collection>/<sha256>/<media-id>`. The Worker validates collection identity, MIME type, size, and digest path and does not expose update/delete routes.

## Identity and independent schedules

Imported Anki note/card IDs and GUIDs are retained as strings. User-created card IDs are deterministic from note ID plus durable template ID. Template rename/reorder, note edits, field reorder, and CSS edits preserve card identity. Removing notes or templates archives entities so existing immutable review references remain valid.

Every card has its own due time and FSRS state. `print_to_sound`, `listening_to_lexeme`, and `anchored_production` siblings never share a note-level strength. Operational overlays are independent:

- `userSuspended` — explicit learner control;
- `importedBuried` — Anki burial retained for audit/actionability;
- `sessionBuried` — temporary app sibling control;
- `dormantByPedagogy` — adaptive Listening not yet activated;
- `missingPromptMedia` — required prompt cannot be presented;
- `supplementaryMedia` — answer/reinforcement media, never a prompt blocker.

## Scheduling and history

Imported cards retain type, queue, raw/effective due, interval, ease, repetitions, lapses, remaining steps, original deck/due, flags, raw card data, stability, difficulty, desired retention, decay, last-review time, and custom data. New positions, intraday timestamps, and scheduler-day values remain distinct. Filtered-deck state is preserved but cannot pass the exact live gate.

Imported history stays distinguishable from `web_live`, `web_test`, and `phase1_migration`. A native event records card/note/type/template identity, learning role, presentation/reveal/grade timestamps, latency, rating, scheduler before/after, next due, typed assessment, hints, assistance, and modality.

Test mode copies only scheduling cards into disposable cache arrays. Test events never enter the outbox or cloud. Persistent scheduling mutation is rejected while Test mode is active.

## Full backup version 2

The ZIP backup contains `manifest.json` plus numbered media members. It includes raw authoring source, schedules, immutable history, settings, semantic roles, activations, and migrations. Restore validates all references, byte sizes, and SHA-256 hashes before atomic replacement. Cloud history remains append-only: restoring an older backup cannot erase later canonical review events, which are recovered on the next full reconciliation.
