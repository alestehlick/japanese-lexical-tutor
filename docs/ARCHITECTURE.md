# Architecture

## Collection boundary

The durable model is generic:

```text
Deck
Note Type → ordered Fields + ordered Card Templates + shared CSS
Note      → arbitrary field values + tags + source identity
Card      → Note + Template + Deck + independent scheduler state + orthogonal operational overlays
```

`StableID` and the Japanese learning roles are optional semantic annotations. They activate Vocabulary Japanese behaviors without becoming requirements for arbitrary note types.

The application separates five concerns: collection persistence and schema migration; APKG/backup decoding and validation; Anki-like template rendering inside an opaque-origin sandbox; due-card selection and explicit interventions; and FSRS preview/application plus immutable review events.

## Import and replacement

APKG ZIP, zstd, protobuf, and SQLite decoding all run in the browser. The importer creates an in-memory `CollectionSnapshot`, validates references, identities, field counts/order, due/scheduler state, review chronology, media hashes, and missing-media state, and produces a visible report. It never writes incrementally.

Commit starts by downloading a full safety backup, then clears and writes all collection stores in one IndexedDB transaction. A parse, validation, or transaction failure leaves the installed collection intact.

## Template isolation

Raw front/back HTML and shared CSS remain editable strings. Rendering supports ordinary fields, conditional/inverse blocks, `FrontSide`, special fields, `text:`, basic `type:`, and basic cloze substitution. Unsupported filters are visible rather than silently rewritten.

Each rendered card uses an iframe with `sandbox="allow-scripts"` and no `allow-same-origin` or popup escape rights. Its CSP blocks network connections and frames; media is resolved to Blob URLs. Imported JavaScript can manipulate its document but cannot read parent DOM, parent IndexedDB, application state, or arbitrary network APIs. HTTPS link clicks are sent through the narrow bridge and validated/opened by the parent.

The injected bridge accepts only token-scoped template-ready, typed-answer, hint, audio, and error events. Grading, scheduler state, navigation, and IndexedDB remain app-owned.

## Queue and scheduler

Cards are ordered by due time. There is no arbitrary Print/Listening/Production rotation. Immediate siblings are avoided when another due note exists. A dormant Listening card can receive an explicit +15-minute target and is promoted once due; one unrelated card can interpose to avoid an immediate sibling. An already-active or mature Listening card is a no-op, and a user-suspended sibling is never silently activated. User suspension, imported Anki burial, app-session burial, pedagogical dormancy, and missing prompt media are independent non-actionable overlays. Session cleanup clears only app-session burial; imported burial remains until explicitly unburied.

FSRS remains the scheduling kernel. Production fuzz is enabled; deterministic tests inject `enableFuzz: false`. Before the first web grade, Anki queue/due semantics remain explicit: new positions, intraday timestamps, and scheduler-day due values are kept distinct, with scheduler-day actionability recomputed from Anki's collection timing rather than frozen into an import-time timestamp. Filtered-deck state is preserved for audit but is not accepted as exact migration. Imported due/memory state remains untouched before the first web grade. That grade transitions the card to native serialized `ts-fsrs` state using imported retention/weights when available.

## Offline deployment

The main study path is compact; Browse, import, media, note editing, note types, backup, and settings are lazy chunks. The service worker precaches application assets, default collection data, media, SQLite WebAssembly, and PWA icons. Private state stays in IndexedDB; no server or account is required.
