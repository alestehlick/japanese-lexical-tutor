# Anki migration and scheduling fidelity

The importer preserves Anki collection state, but preservation and a faithful live scheduling migration are different claims.

## Installation modes

- `unmigrated`: authoring/import/browse/backup are available; permanent Study is locked.
- `test`: cards and review events are copied to isolated disposable stores. Leaving Test deletes them.
- `live`: permanent review history is enabled only after the exact validation gate passes. It cannot be selected manually.

The public starter data has 500 notes and 918 cards but no personal audio or review history. It is useful for disposable reviewer testing, not as a mature learner migration, so it remains `unmigrated` and is never allowed to seed the shared Cloudflare collection.

## Fidelity report

Every APKG receives counts for decks, note types, notes, cards, reviews, media, suspended/new/learning/review cards, role assignments, reconstructed state, and inexact cards, plus warnings/errors. Scheduling is classified as:

- `exact`: ordered history exists; every imported card has representable Anki queue/due semantics and a valid retention/FSRS configuration. Modern decks may use Anki's legitimate default-parameter state (all FSRS parameter vectors empty), or a compatible FSRS-4/5/6 vector. Every mature card additionally has finite/range-valid stability and difficulty, a sensible last-review timestamp (taken from card data when present, otherwise recovered from the latest scheduling-affecting revlog entry), and non-negative counters/interval. Filtered-deck cards cannot pass this gate because filtered-deck scheduling is not reproduced;
- `preserved_initial_state`: due/history data is preserved but exact continuation is not proven;
- `approximate`: one or more mature cards lack representable memory state;
- `absent`: no review history was included.

Only `exact` can enter live mode. All classifications preserve imported raw scheduling values for audit. The importer does not fabricate history or reschedule mature cards to new. A browser collection imported by an older build before queue-aware due interpretation is automatically returned to `unmigrated`; re-importing the current APKG is required before permanent Study can resume.

## First web review

Before the first web grade, the imported queue/type, raw `due`, new-card position or scheduler-day value, interval, repetitions/lapses, memory state, and other scheduling fields remain preserved. Queue semantics determine how Anki `due` is interpreted: new position (`queue=0`), Unix timestamp (`queue=1`), or scheduler day (`queue=2/3`); negative queues retain the underlying due semantics while suspension/burial remains an overlay. At the first grade, the app constructs the compatible FSRS card, uses per-card or deck requested retention and imported deck weights when present, previews all outcomes, and persists the chosen native state with an immutable event.

## Operational safety

Parsing and validation are local and non-mutating. Replacement begins with a downloadable full safety backup and then uses one coarse-cache IndexedDB transaction. The first exact live import creates the account's canonical collection; immutable cloud history cannot be erased by restoring an older backup. Keep the original APKG and safety backup until due dates and representative mature cards have been compared with the live Anki profile and the physical-iPad gate has passed.

Packages using unsupported scheduler/config encodings may still be imported for authoring and Test mode, but they will not pass the live gate. See [Anki compatibility](ANKI_COMPATIBILITY.md) for the format boundary.

Use `pnpm test:apkg -- --file /path/to/deck.apkg` for a content-free migration summary. Use `pnpm audit:apkg -- --file /path/to/deck.apkg --card-id 123` to compare selected cards' raw Anki type/queue/due with due kind, effective due/new position, interpreted due, interval, counters, memory state, retention/parameter status, imported burial, and app state. These commands do not commit the package.
