# Deployment and first migration

## Release prerequisites

- local lint, typecheck, unit, browser, production build, and real-APKG gates pass;
- the Cloudflare Sites D1/R2 project is deployed and `/api/health` passes;
- the historical public-audio Git purge is complete;
- a rollback APKG and full safety backup are stored outside the repository;
- the physical-iPad matrix is completed before Anki is retired.

## Historical public audio

Deleting `public/media/*.mp3` in a normal commit did not remove old Git objects. Rewrite must be performed in a fresh maintenance clone with `git-filter-repo --sensitive-data-removal --invert-paths --path-glob 'public/media/*.mp3'`, followed by ref verification and coordinated force-push. This is intentionally not automated from a dirty feature worktree. The current tree must satisfy `git ls-files '*.apkg' '*.zip' '*.mp3'` with empty output.

## Deployment

1. Merge only a green reviewed release.
2. Build and publish it through the configured Cloudflare Sites project described in [CLOUDFLARE_SETUP.md](CLOUDFLARE_SETUP.md).
3. Confirm the public access mode and direct no-login root page.
4. Confirm `/api/health`, service-worker control after reload, and an empty/unfinalized D1 collection before the first migration.

## First canonical migration

1. Stop reviewing in Anki and record the cutoff time.
2. Preserve the final APKG outside Git.
3. Open the deployed PWA on the primary iPad and import from Files.
4. Continue only when scheduling fidelity is `exact` and the Live gate passes.
5. Preserve the automatic pre-replacement backup.
6. Wait for `Cloudflare collection synced`; do not close the PWA during the initial media upload.
7. Export a tutor full backup.
8. Open the site on a clean desktop/iPad profile and confirm automatic bootstrap produces matching note/card/review/media counts without importing the APKG again.
9. Perform an offline review, reconnect, and confirm the second device receives exactly one new history event and matching FSRS card state.
10. Complete [IPAD_ACCEPTANCE.md](IPAD_ACCEPTANCE.md).

After live web reviews begin, do not review the same collection in Anki. If any migration count, due state, media digest, immutable history row, or representative schedule differs, stop and retain Anki as the authority.
