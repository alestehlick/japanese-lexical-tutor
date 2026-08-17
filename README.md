# Japanese Lexical Tutor

Phase 1 is a static, offline-first Japanese lexical tutor built from the authoritative Vocabulary Japanese Source v2.3 release. The stored learning object is a lexeme with independent ability and FSRS state for each retrieval direction—not a global-strength flashcard.

The installation begins in an explicitly `unmigrated` state. It contains no fabricated Anki review history. **Do not permanently abandon the live Anki deck until a migration of the personal collection has been validated.** See [Anki migration](docs/ANKI_MIGRATION.md).

## Implemented Phase 1 surface

- 500 Print → Sound abilities
- 243 initial Listening → Lexeme abilities: 229 word and 14 phrase
- 175 initial Anchored Production abilities
- independent scheduler state and immutable review history per ability
- first-kana Print → Sound hint with assisted-retrieval logging
- idempotent manual activation of eligible adaptive listening, first due after 15 minutes
- source-faithful typed-answer comparison with kana/IME handling
- bracket-furigana tap interaction and Shirakawa double-tap lookup
- canonical audio recovery with explicit, non-fatal missing-audio states and no TTS fallback
- IndexedDB learner state, versioned backup export/import, safety export before import, and schema migration records
- installable GitHub Pages PWA with offline precaching

The home screen is intentionally sparse. Settings and data controls are visually subordinate to Study.

## Canonical source and reproducible import

The generated application data is [src/data/lexemes.json](src/data/lexemes.json). It retains every field from `release/Japanese_Frequency_001-500_v2_3.tsv` without lexical normalization. [src/data/provenance.json](src/data/provenance.json) records the source SHA-256, field list, and invariant counts.

To regenerate it from the unpacked v2.3 source:

```text
pnpm import-data -- --source /path/to/Vocabulary_Japanese_Source_v2_3_2026-08-12
```

The release APKG contains 153 recoverable assets, including the background artwork. The source itself lists 362 required audio files as missing. Recover and integrity-check the embedded assets with:

```text
pnpm recover-media -- --apkg /path/to/Japanese_Frequency_001-500_v2_3.apkg
```

No substitute pronunciation is generated.

## Scheduling kernel

- package: `ts-fsrs` **5.4.1**, pinned exactly
- model reported by the package: **FSRS-6.0**
- requested retention: **0.90**
- maximum interval: **36,500 days**
- short-term scheduling: enabled
- learning steps: **1 minute, 10 minutes**
- relearning step: **10 minutes**
- fuzz: disabled (the package default) for deterministic state and preview consistency
- weights: the package's FSRS-6 default 21-parameter vector; not overridden

All four button intervals come from `ts-fsrs.repeat()`. The selected outcome is applied through `ts-fsrs.next()` using the same review timestamp, and the two results are checked for equality before persistence.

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

The Vite production base is `/japanese-lexical-tutor/`. Pushes to `main` run the full quality gate and deploy `dist/` with GitHub Pages Actions.

## Privacy and learner data

Canonical lexical assets are public. Personal ability states, FSRS states, activations, review events, settings, and migration metadata exist only in the browser's IndexedDB unless the learner explicitly downloads a backup. No personal review history belongs in the repository or Pages build.

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Data model](docs/DATA_MODEL.md)
- [Evidence policy](docs/EVIDENCE_POLICY.md)
- [Anki migration boundary](docs/ANKI_MIGRATION.md)
- [Roadmap](docs/ROADMAP.md)
