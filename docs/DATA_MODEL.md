# Data model

## Canonical records

`CanonicalLexeme` retains the 49 canonical release fields exactly as strings, including lexical identity, prompts, display forms, selection decisions, listening fields, audio filenames, usage metadata, and authoring metadata. `StableID` is the key. A generated provenance record binds the asset to source version 2.3 and its TSV SHA-256.

Canonical content is public application data. Learner state is private device data.

## IndexedDB stores

| Store | Key | Purpose |
| --- | --- | --- |
| `lexemes` | `StableID` | Canonical lexical snapshot and schema boundary |
| `abilities` | deterministic ability ID | Activation, type, prompt mode, origin, first due |
| `fsrsStates` | ability ID | One serialized FSRS card per ability |
| `reviewEvents` | UUID | Append-only review history |
| `activations` | UUID | Dynamic listening activation audit |
| `settings` | `settings` | Requested retention and restrained preferences |
| `migrations` | migration ID | Applied database/canonical migrations |
| `metadata` | `canonical` / `installation` | Source binding and `unmigrated` installation state |

The database schema begins at version 1. Canonical reseeding and database initialization both leave migration records.

## Review event

Every grade appends one event containing:

- event, lexeme, and ability identity;
- ability type, prompt modality, listening prompt mode, and activation origin;
- presented, answer-revealed, scheduler-reviewed, and graded timestamps;
- response latency;
- explicit manual rating;
- full scheduler state before and after plus calculated next due;
- typing use, raw response, normalized comparison result, and feedback class;
- hint type/time, hint requested flag, and assisted-retrieval flag;
- application, event-schema, database-schema, and canonical-source versions.

Events are never edited when current state changes.

## Backup format

Backup version 1 is JSON with a fixed format marker, database schema version, canonical source version, export time, and all learner stores needed for exact restoration. Canonical lexemes are not duplicated because the import is rejected unless the installed canonical source version matches.

Validation occurs before replacement. Import then clears and restores learner stores in one IndexedDB transaction. The UI first downloads a safety backup of existing local state.
