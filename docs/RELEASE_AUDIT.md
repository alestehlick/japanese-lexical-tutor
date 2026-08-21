# Release audit

Audit date: 2026-08-21

Current verdict: **not yet safe to switch from Anki.** The no-login Cloudflare D1/R2 implementation passes its current local gates, but production deployment, the Git history privacy rewrite, and the mandatory physical-iPad matrix have not yet been completed.

## Passed locally

| Area | Evidence | Result |
| --- | --- | --- |
| GitHub release workflow | Actions run 32473840321 | PASS — database start/lint/pgTAP, lint, typecheck, 67 unit/integration checks, iPad Playwright, production build/artifact |
| Type/lint/unit | `pnpm typecheck`, `pnpm lint`, `pnpm test` | PASS — 12 files, 69 passed, 1 conditional external-fixture skip |
| Production dependencies | `pnpm audit --prod` | PASS — no known vulnerabilities reported on 2026-08-19 |
| Automated iPad reviewer | Playwright Chromium iPad + WebKit portrait + WebKit landscape | PASS — 4 required tests passed; render, nonblank scripted target, reveal, four grades, advance, and Chromium offline reload |
| Automated PWA offline | Chromium production service worker, network offline, reload | PASS |
| WebKit fresh start | production build, fresh IndexedDB | PASS — coarse cache reduced measured start from ~22.7 s to ~1.2 s |
| Real APKG decode/live gate | external file, never copied into repository | PASS — modern-21b; 500 notes; 918 cards; 3,603 reviews; 513 media; 4 suspended; exact fidelity; 474 exact mature; 0 inexact/missing-memory/invalid-parameter |
| Real APKG WebKit UI | real file input → validation report → safety download → atomic replace → grade | PASS — validation 33.1 s, commit 8.7 s, grade-to-next-card 0.55 s, live mode, 500/918, scripted target rendered on both cards |
| Role preservation | real-package audit | PASS — Print 500, Listening 243, Production 175; independent card records/state |
| FSRS runtime | package lock + FSRS-4/5/6 scheduling regressions | PASS — stable `ts-fsrs` 5.4.1 (current npm `latest` at audit date), production fuzz enabled; prerelease v6 not adopted |
| Sync model | memory transport + Cloudflare foundation tests | PASS — guarded first seed, idempotent/lost-first-device bootstrap, resumable verified media, fresh device, durable reconnect/outbox, atomic card+review, same-card rebase, entity conflict retry, missing-history recovery, Test isolation, no-auth same-origin transport, D1 immutable-history trigger |
| Cloudflare production package | `pnpm build` | PASS — Worker, client, Sites metadata, D1 migration, D1/R2/Assets bindings |
| Audio unlock race | unit regression | PASS — delayed silent-prime promise cannot pause the real prompt |
| Sandbox/PWA regression | unit + production Playwright | PASS — inherited CSP permits SQLite WASM and sandbox data scripts while the card remains opaque/no-network; bound CSS media survives and unbound network CSS is muted |
| Replacement identity | validated backup/reimport regression | PASS — local replacement keeps the canonical cloud collection ID and original creation identity |
| Public current tree | `git ls-files '*.apkg' '*.zip' '*.mp3'` | PASS — empty index after removals |

Playwright WebKit's network-offline navigation API returns an engine-internal error, so Safari offline relaunch is intentionally a physical-iPad gate rather than a misleading automated pass.

## Not yet passed / release blockers

| Blocker | Required closure |
| --- | --- |
| Public audio remains in historical commit | Run reviewed sensitive-data history rewrite, force-push coordinated refs, invalidate old clones/caches, request GitHub cached-object removal if needed |
| New Cloudflare release not deployed | Publish the reviewed Sites package; verify health, D1 migration, R2 upload/download, direct no-login entry, and clean-device bootstrap |
| Physical iPad not tested | Complete and sign every section of `IPAD_ACCEPTANCE.md` with real audio and the deployed backend |
| Production backup/restore not exercised on iPad | Export, safety-backup, restore, and compare counts/hashes on the physical device |

## Safe-switch decision

**No, not yet.** The real APKG migration passes the exact scheduling gate and the implementation has no known failing scheduling/migration/unit/reviewer test. Cloudflare is now the canonical cross-device store, with IndexedDB only as the required offline cache/outbox. However, the public repository still needs its historical-audio purge, the Cloudflare release has not yet been proven live, and the mandatory physical-iPad matrix is unrun. Continue using Anki as the authority until every blocker is replaced by recorded passing evidence.
