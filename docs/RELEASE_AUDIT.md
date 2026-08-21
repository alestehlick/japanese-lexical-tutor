# Release audit

Audit date: 2026-08-19

Current verdict: **not production-ready; do not switch from Anki yet.** The implementation gates below pass locally, but the target Supabase project, public deployment/privacy rewrite, and mandatory physical-iPad matrix have not been completed.

## Passed locally

| Area | Evidence | Result |
| --- | --- | --- |
| Type/lint/unit | `pnpm typecheck`, `pnpm lint`, `pnpm test` | PASS — 11 files, 67 passed, 1 conditional external-fixture skip |
| Production dependencies | `pnpm audit --prod` | PASS — no known vulnerabilities reported on 2026-08-19 |
| Automated iPad reviewer | Playwright Chromium iPad + WebKit portrait + WebKit landscape | PASS — 4 required tests passed; render, nonblank scripted target, reveal, four grades, advance, and Chromium offline reload |
| Automated PWA offline | Chromium production service worker, network offline, reload | PASS |
| WebKit fresh start | production build, fresh IndexedDB | PASS — coarse cache reduced measured start from ~22.7 s to ~1.2 s |
| Real APKG decode/live gate | external file, never copied into repository | PASS — modern-21b; 500 notes; 918 cards; 3,603 reviews; 513 media; 4 suspended; exact fidelity; 474 exact mature; 0 inexact/missing-memory/invalid-parameter |
| Real APKG WebKit UI | real file input → validation report → safety download → atomic replace → grade | PASS — validation 33.1 s, commit 8.7 s, grade-to-next-card 0.55 s, live mode, 500/918, scripted target rendered on both cards |
| Role preservation | real-package audit | PASS — Print 500, Listening 243, Production 175; independent card records/state |
| FSRS runtime | package lock + FSRS-4/5/6 scheduling regressions | PASS — stable `ts-fsrs` 5.4.1 (current npm `latest` at audit date), production fuzz enabled; prerelease v6 not adopted |
| Sync model | memory transport tests | PASS — guarded first seed, idempotent/lost-first-device bootstrap, resumable verified media, fresh device, durable reconnect/outbox, atomic card+review, same-card rebase, entity conflict retry, missing-history recovery, Test isolation |
| Audio unlock race | unit regression | PASS — delayed silent-prime promise cannot pause the real prompt |
| Sandbox/PWA regression | unit + production Playwright | PASS — inherited CSP permits SQLite WASM and sandbox data scripts while the card remains opaque/no-network; bound CSS media survives and unbound network CSS is muted |
| Replacement identity | validated backup/reimport regression | PASS — local replacement keeps the canonical cloud collection ID and original creation identity |
| Public current tree | `git ls-files '*.apkg' '*.zip' '*.mp3'` | PASS — empty index after removals |

Playwright WebKit's network-offline navigation API returns an engine-internal error, so Safari offline relaunch is intentionally a physical-iPad gate rather than a misleading automated pass.

## Not yet passed / release blockers

| Blocker | Required closure |
| --- | --- |
| Supabase target not provisioned/linked | Select project/region, apply migration, run `supabase db lint` and `supabase test db`, execute two-user RLS/Storage acceptance |
| Backend SQL not executed locally | Docker/Supabase CLI were unavailable in the audit environment; the pgTAP suite exists but has not produced a passing target result |
| GitHub Actions secrets absent/unverified | Add project URL/publishable key and run the complete Pages workflow |
| Public audio remains in historical commit | Run reviewed sensitive-data history rewrite, force-push coordinated refs, invalidate old clones/caches, request GitHub cached-object removal if needed |
| New frontend not deployed | Merge reviewed repository only after backend/privacy prerequisites; verify live auth, service worker, CSP, and clean-profile bootstrap |
| Physical iPad not tested | Complete and sign every section of `IPAD_ACCEPTANCE.md` with real audio and the deployed backend |
| Real cross-device Supabase conflict not exercised | Perform iPad offline + desktop same-card review against the deployed project and verify both immutable events/converged card |
| Production backup/restore not exercised on iPad | Export, safety-backup, restore, and compare counts/hashes on the physical device |

## Safe-switch decision

**No.** The real APKG migration itself passes the exact scheduling gate, and the local implementation has no known failing scheduling/migration/unit/WebKit reviewer test. However, cloud/RLS behavior is not proven on a real target, the public repository still needs a history purge, the release is not deployed, and the mandatory physical-iPad acceptance matrix is unrun. Continue using Anki as the authority until every blocker is replaced by recorded passing evidence.
