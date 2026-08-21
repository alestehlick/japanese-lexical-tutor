# Anki compatibility matrix

“Supported” means the feature is preserved and usable in the local application. “Partial” means a documented subset is implemented or the source is preserved but not fully executed.

| Feature | Supported | Partially supported | Unsupported | Notes |
| --- | :---: | :---: | :---: | --- |
| Modern APKG import | ✓ |  |  | Metadata v3, zstd `collection.anki21b`, protobuf media manifest, compressed media members |
| Legacy APKG import | ✓ |  |  | Metadata-free `collection.anki21` and `collection.anki2`, JSON models/decks/media map |
| Scheduling history | ✓ |  |  | Revlog order and raw IDs are preserved; live use still depends on fidelity gate |
| Note IDs and GUIDs | ✓ |  |  | Preserved as string identities alongside namespaced app IDs |
| Card IDs | ✓ |  |  | Preserved; user card IDs are deterministic from note/template IDs |
| Arbitrary note fields | ✓ |  |  | Ordered values and raw HTML are retained and editable |
| Tags | ✓ |  |  | Preserved and searchable |
| Note types | ✓ |  |  | Ordered fields/templates, sort field, CSS, raw config blobs |
| Basic templates | ✓ |  |  | Front/back source and `FrontSide` |
| Conditional fields | ✓ |  |  | `{{#Field}}` and `{{^Field}}`, including nested passes |
| HTML | ✓ |  |  | Raw source retained; rendered in sandbox |
| CSS | ✓ |  |  | Shared note-type CSS retained and editable |
| JavaScript | ✓ |  |  | Runs only inside an opaque-origin `allow-scripts` iframe; network/parent/application-state access is blocked |
| Media | ✓ |  |  | APKG/user raw bytes in the IndexedDB offline cache and Cloudflare R2; Blob URLs only at runtime; hash/size validation |
| Cloze |  | ✓ |  | Basic `{{cloze:Field}}`/`cN` display; full Anki cloze semantics are not reproduced |
| Typed-answer constructs |  | ✓ |  | Basic `{{type:Field}}` input/result and bridge; full Anki comparison UI is not reproduced |
| Field filters |  | ✓ |  | `text:` and `cloze:` supported; unknown filters are shown visibly |
| Card suspension | ✓ |  |  | User suspension is an overlay; underlying Anki due state is preserved |
| Buried cards | ✓ |  |  | Imported burial is retained as a durable non-actionable overlay; app-created session burial is separate and clears at session cleanup |
| Flags | ✓ |  |  | Imported and editable |
| Deck assignment | ✓ |  |  | Preserved and editable per card/note authoring flow |
| Review logs | ✓ |  |  | Imported/native provenance is distinct; raw Anki row values retained |
| FSRS state |  | ✓ |  | Direct memory state, card/deck desired retention (including modern per-deck override), Anki's default FSRS parameters, and compatible FSRS-4/5/6 weight vectors are supported; unsupported/invalid state cannot pass live gate |
| Template preview | ✓ |  |  | Uses actual note fields, CSS, media, and the same sandbox renderer |
| Browser front/back templates | ✓ |  |  | Preserved as authoring source; study uses normal front/back templates |
| External links |  | ✓ |  | HTTPS clicks are parent-mediated and protocol-validated; device popup behavior still requires Safari confirmation |
| LaTeX rendering |  |  | ✓ | Source remains text but no LaTeX rendering pipeline is bundled |
| Anki add-ons |  |  | ✓ | Add-on APIs are outside scope |
| AnkiWeb sync |  |  | ✓ | AnkiWeb protocol is not implemented; the shared no-login Cloudflare D1/R2 sync protocol is used instead |
| Filtered-deck scheduling |  |  | ✓ | Raw `odid`/`odue` state is retained for audit, but filtered-deck behavior is not recreated and such cards cannot pass the exact live gate |

Unsupported template constructs are never silently normalized into a claimed equivalent. The renderer displays a compatibility warning while the original template source remains editable and included in backups.

## iPad and Safari media notes

Study begins from an explicit user gesture and attempts to prime the browser audio context. Template media uses local Blob URLs and every rejected `play()` call or media element error is reported through the sandbox bridge. A visible Replay audio control retries from the beginning without grading or advancing the card.

Safari can still revoke autoplay permission after backgrounding, device audio-route changes, Low Power Mode transitions, or a long inactive period. In those cases the learner must tap Replay; the application does not silently substitute speech synthesis or mark the review complete. First-time offline use must finish loading the app and its default assets while online so the service worker can cache them.
