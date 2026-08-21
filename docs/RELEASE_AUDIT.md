# Release audit

Audit date: 2026-08-21

Current verdict: **not yet safe to switch from Anki.** The no-login Cloudflare D1/R2 release is live and passes automated production bootstrap, but the Git history privacy rewrite and mandatory physical-iPad matrix have not yet been completed.

## Passed locally

| Area | Evidence | Result |
| --- | --- | --- |
| GitHub release workflow | Actions run 32478265209, commit `349cdbc` | PASS — lint, typecheck, 70 unit/integration checks, iPad Playwright, Cloudflare production package |
| Type/lint/unit | `pnpm typecheck`, `pnpm lint`, `pnpm test` | PASS — 12 files, 70 passed, 1 conditional external-fixture skip |
| Production dependencies | `pnpm audit --prod` | PASS — no known vulnerabilities reported on 2026-08-19 |
| Automated iPad reviewer | Playwright Chromium iPad + WebKit portrait + WebKit landscape | PASS — 4 required tests passed; render, nonblank scripted target, reveal, four grades, advance, and Chromium offline reload |
| Automated PWA offline | Chromium production service worker, network offline, reload | PASS |
| WebKit fresh start | production build, fresh IndexedDB | PASS — coarse cache reduced measured start from ~22.7 s to ~1.2 s |
| Real APKG decode/live gate | external file, never copied into repository | PASS — modern-21b; 500 notes; 918 cards; 3,603 reviews; 513 media; 4 suspended; exact fidelity; 474 exact mature; 0 inexact/missing-memory/invalid-parameter |
| Real APKG WebKit UI | real file input → validation report → safety download → atomic replace → grade | PASS — validation 33.0 s, commit 8.6 s, grade-to-next-card 0.62 s, live mode, 500/918, imported reviewer card nonblank |
| Role preservation | real-package audit | PASS — Print 500, Listening 243, Production 175; independent card records/state |
| FSRS runtime | package lock + FSRS-4/5/6 scheduling regressions | PASS — stable `ts-fsrs` 5.4.1 (current npm `latest` at audit date), production fuzz enabled; prerelease v6 not adopted |
| Sync model | memory transport + Cloudflare foundation tests | PASS — guarded first seed, idempotent/lost-first-device bootstrap, resumable verified media, fresh device, durable reconnect/outbox, atomic card+review, same-card rebase, entity conflict retry, missing-history recovery, Test isolation, no-auth same-origin transport, D1 immutable-history trigger |
| Cloudflare production package | `pnpm build` | PASS — Worker, client, Sites metadata, D1 migration, D1/R2/Assets bindings |
| Live deployment | Sites version 3, commit `349cdbc` | PASS — public/no-login root HTTP 200; `/api/health` reports healthy D1/R2 |
| Canonical production migration | live D1/R2 bootstrap | PASS — 1,936 entities, 3,603 immutable reviews, 513 SHA-256-addressed media, bootstrap finalized |
| Fresh iPad bootstrap | clean WebKit iPad profile, no APKG | PASS — 513 media downloaded/verified; 500 notes, 918 cards; synced footer; real reviewer card nonblank; no login |
| Audio unlock race | unit regression | PASS — delayed silent-prime promise cannot pause the real prompt |
| Sandbox/PWA regression | unit + production Playwright | PASS — inherited CSP permits SQLite WASM and sandbox data scripts while the card remains opaque/no-network; bound CSS media survives and unbound network CSS is muted |
| Replacement identity | validated backup/reimport regression | PASS — local replacement keeps the canonical cloud collection ID and original creation identity |
| Public current tree | `git ls-files '*.apkg' '*.zip' '*.mp3'` | PASS — empty index after removals |

Playwright WebKit's network-offline navigation API returns an engine-internal error, so Safari offline relaunch is intentionally a physical-iPad gate rather than a misleading automated pass.

## Not yet passed / release blockers

| Blocker | Required closure |
| --- | --- |
| Public audio remains in historical commit | Run reviewed sensitive-data history rewrite, force-push coordinated refs, invalidate old clones/caches, request GitHub cached-object removal if needed |
| Physical iPad not tested | Complete and sign every section of `IPAD_ACCEPTANCE.md` with real audio and the deployed backend |
| Production backup/restore not exercised on iPad | Export, safety-backup, restore, and compare counts/hashes on the physical device |

## Safe-switch decision

**No, not yet.** The real APKG migration, live Cloudflare canonical upload, and clean WebKit iPad bootstrap pass. Cloudflare is the cross-device authority, with IndexedDB only as the required offline cache/outbox. However, the public repository still needs its historical-audio purge and the mandatory physical-iPad audio/IME/orientation/background/offline-update matrix is unrun. Continue using Anki as the authority until both blockers are closed.
