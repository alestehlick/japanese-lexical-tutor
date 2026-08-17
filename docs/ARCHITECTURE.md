# Architecture

## Boundaries

The application has four deliberately narrow layers:

1. **Canonical data**: a generated, immutable v2.3 lexical dataset seeded into IndexedDB.
2. **Pedagogical selection**: ability initialization, due-ability queue selection, hint metadata, and manual dynamic listening activation.
3. **Scheduling adapter**: the only module that calls `ts-fsrs`; it previews and applies ratings without UI knowledge.
4. **Persistence and UI**: IndexedDB transactions store state and append events; React renders prompts and collects explicit learner actions.

The UI does not modify FSRS mathematics. The scheduler does not decide which lexical direction should be trained.

## Lexeme and ability identity

`StableID` is the durable lexeme key. Ability identity is deterministic:

```text
<StableID>:<ability_type>
```

Supported Phase 1 types are `print_to_sound`, `listening_to_lexeme`, and `anchored_production`. Every ability owns one independent serialized FSRS card. A rating in one direction cannot mutate its siblings.

Adaptive listening uses the same deterministic identity. Activation is therefore idempotent even across two nearly simultaneous requests.

## FSRS adapter

`src/fsrs/adapter.ts` pins the application contract to `ts-fsrs` 5.4.1, which reports `v5.4.1 using FSRS-6.0`.

Configuration:

| Setting | Value |
| --- | --- |
| Requested retention | 0.90 |
| Maximum interval | 36,500 days |
| Fuzz | false |
| Short-term scheduling | true |
| Learning steps | 1m, 10m |
| Relearning steps | 10m |
| Weights | package FSRS-6 defaults |

The answer buttons use the actual `repeat()` preview. Grading uses `next()` with the same frozen scheduler review timestamp, and the application refuses persistence if the resulting card differs from the previewed card. The event still records presentation, reveal, and click/grade timestamps separately.

## Queue behavior

The queue joins active abilities to their own FSRS due time. Due abilities are ordered by due time, with a narrow priority for a newly activated listening ability once its 15-minute first due time arrives. If unrelated due material exists, the queue avoids an immediate sibling of the last lexeme. It does not bury siblings to another day and never changes an FSRS due date.

Missing-audio listening prompts can be skipped for the current in-memory session without altering scheduling state.

## Persistence and atomicity

IndexedDB schema version 1 separates canonical lexemes, ability records, FSRS states, review events, activations, settings, migration records, and metadata. A grade uses one read-write transaction across FSRS state and review events:

- verify the persisted pre-state still equals the presented pre-state;
- update the ability's FSRS card;
- append the immutable review event;
- advance only after the transaction completes.

Another-tab changes or storage failures therefore leave the review on screen with an error.

## Offline and static deployment

Vite emits a project-subpath-safe bundle. `vite-plugin-pwa` generates a service worker that precaches application code, canonical data, artwork, and recovered media. IndexedDB holds private state. No server, account, API key, AI service, or personal data is required.

## Extension seams

`src/domain/future.ts` defines inactive Phase 1 contracts for `DiagnosticSignal`, `LearnerProfile`, `InterventionRequest`, `GeneratedExercise`, and `EvidenceRule`. Later diagnostic or exercise systems may consume immutable review events but must not become dependencies of the review/scheduling core.
