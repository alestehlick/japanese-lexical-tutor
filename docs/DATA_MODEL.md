# Data model

## IndexedDB schema 3

| Store | Key | Purpose |
| --- | --- | --- |
| `decks` | app deck ID | Name, description, Anki identity, raw deck data, imported FSRS config |
| `noteTypes` | app note-type ID | Ordered durable fields/templates, raw HTML/CSS/config, optional learning roles |
| `notes` | app note ID | Arbitrary HTML-preserving fields, tags, GUID/Anki ID, StableID when present |
| `cards` | app card ID | Note/template/deck reference, Anki ID, independent due/FSRS state plus separate user suspension, imported Anki burial, app-session burial, pedagogical dormancy, and prompt-media overlays |
| `reviewEvents` | event ID | Ordered imported reviews and immutable native reviews with distinct provenance |
| `activations` | activation ID | Auditable targeted Listening requests and +15-minute due time |
| `mediaAssets` | content hash ID | Filename, MIME, byte size, SHA-256, Blob, provenance, match bindings |
| `settings` | `settings` | Retention, typing, naming rules, fuzz declaration, installation mode |
| `metadata` | `collection` | Schema/collection identity and source-package fidelity |
| `migrations` | migration ID | Applied schema transitions and preservation notes |
| `testCards` | card ID | Disposable copy of cards used only in Test mode |
| `testReviewEvents` | event ID | Disposable Test-mode reviews |

The Phase 1 stores remain readable during migration so their scheduler states and review events can be mapped into generic cards. They are not silently discarded.

## Identity and generation

Imported Anki note/card IDs and GUIDs are retained as strings. App IDs are namespaced to avoid collisions. User-created card IDs are deterministic from note ID plus durable template ID; template rename, reorder, note edits, field reorder, and CSS edits therefore preserve card identity. Removing a reviewed template or note archives the necessary note/template/card identities. It disappears from active study while immutable review events retain valid references.

Prompt-required and supplementary media are stored separately. Only absent prompt media blocks actionability. The missing-media list is an operational overlay and never replaces due, interval, memory, repetitions, lapses, suspension, burial, or dormancy.

Vocabulary Japanese uses optional `StableID` plus `print_to_sound`, `listening_to_lexeme`, and `anchored_production` template roles. Each generated card stores its own due and FSRS state; there is no note-level strength.

Normal edits preserve schedules by durable identity. Materially changing what an existing template asks is a user decision: the app does not attempt semantic analysis, so the author should deliberately use Browse's reset operation when the retrieval task has genuinely changed.

## Scheduling and review history

An imported card retains queue/type, raw due value, interval, ease, repetitions, lapses, remaining steps, original deck/due, flags, raw card data, memory stability/difficulty, desired retention, decay, last-review time, and custom data when present. If an older/current package has valid FSRS memory state but omits card-data `lrt`, the effective last-review time is recovered from the latest rated revlog entry that affects scheduling; manual/reschedule and non-rescheduling cram rows are not treated as reviews. Native FSRS state is added only after a web review.

Anki `queue` determines the storage meaning of `due`: new-card position for queue 0, Unix timestamp for queue 1, and scheduler-day number for queues 2/3. Card `type` is used with the queue to validate the state, and negative queues retain the underlying semantics inferred from type/due while suspension or imported burial remains an overlay. The raw due/effective due and scheduler timing metadata are retained until the first native review; new-card positions are kept as positions rather than fabricated timestamps. Filtered-deck `odid`/`odue` is retained but blocks exact live migration.

Imported review rows retain Anki review IDs and remain distinguishable from `web_live`, `web_test`, and migrated Phase 1 events. Native events store note/type/template/card identities, presentation/reveal/grade timestamps, scheduler before/after, next due, rating, typing assessment, hints, assistance, modality, and learning role.

Test mode copies scheduling cards and writes reviewer grades/activations only to disposable test stores. Note/note-type authoring, deck assignment, and flags remain explicit persistent collection edits; persistent scheduling mutations (suspend/bury/due/forget) are rejected while Test mode is active.

## Full backup version 2

The backup is a ZIP containing `manifest.json` and numbered media payloads. The manifest includes all collection stores listed above, including raw authoring source, scheduler state, review history, settings, semantic roles, activations, and migration metadata. Each media payload is checked against filename, byte size, and SHA-256 before a validated atomic restore.
