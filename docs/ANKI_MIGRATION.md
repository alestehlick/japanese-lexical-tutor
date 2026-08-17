# Live Anki migration boundary

The canonical v2.3 APKG is a release source with zero personal review history. The web installation is therefore marked `unmigrated`. Fresh FSRS cards are suitable for testing the application, but they are not a truthful replacement for mature live scheduling state.

**Do not permanently abandon the live Anki deck until a live-collection migration has been validated.**

## Data required from the live collection

A lossless migration stage needs an export from the actual Anki profile, normally the relevant records from `collection.anki2` plus collection/deck configuration:

- notes: note ID, model ID, field values, tags, modification time, and `StableID`;
- cards: card ID, note ID, template ordinal, deck ID, queue/type, due, interval, factor, repetitions, lapses, remaining steps, flags, and modification time;
- revlog: review ID/time, card ID, ease/rating, interval before/after where available, last interval, factor, taken time, and review type;
- FSRS configuration: desired retention, parameters/weights, rescheduling setting, learning/relearning steps, and relevant deck-option history;
- any Anki-native FSRS memory state fields available in the installed Anki version;
- media availability for every mapped listening prompt.

The migration tool must be version-aware: Anki storage fields and FSRS capabilities vary across releases.

## Direction mapping

`StableID` maps the note to one web lexeme. The canonical template ordinals map directions:

| Anki ordinal | Web ability |
| --- | --- |
| 0 | `print_to_sound` |
| 1 | `listening_to_lexeme` |
| 2 | `anchored_production` |

The deterministic web key is `<StableID>:<ability_type>`. Mapping must reject missing or duplicate StableIDs rather than guess.

A listening prompt-mode change is material. Word and phrase review histories must not be combined merely because they share a StableID and ordinal. Dynamic listening activations need an explicit origin and first due date.

## Migration interface

The future importer should produce a validated learner-state package at the persistence boundary—not write IndexedDB piecemeal from UI code. For each mapped ability it must provide:

- current serialized FSRS card or enough ordered history to reconstruct it with the pinned scheduler;
- immutable historical review events with provenance indicating `anki_import`;
- source Anki card/note identifiers for audit;
- mapping result and any exclusion/error reason.

If direct state conversion is not exact, the importer should replay ordered review history through an explicitly selected compatible FSRS configuration and report the difference. It must not fabricate reviews, collapse directions, or label a lossy conversion complete.

## Validation gates

Before changing installation status from `unmigrated`:

1. every imported card maps to exactly one StableID and direction;
2. duplicate and orphan records are zero or explicitly resolved;
3. review ordering and timestamps are preserved;
4. sampled due dates, repetitions, lapses, states, and retrievability are compared with live Anki;
5. mature items are demonstrably not reset to new;
6. a pre-import tutor backup and the original Anki export are retained;
7. rollback and repeat-import behavior are tested.

Phase 1 intentionally stops at this boundary.
