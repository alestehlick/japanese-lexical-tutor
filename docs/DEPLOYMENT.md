# Deployment and migration

## Release prerequisites

Do not deploy or import the real collection until all are true:

- Supabase migration, lint, and SQL tests passed against the target project;
- Auth Site URL/redirect and production SMTP were verified;
- GitHub Actions has only the project URL and publishable key;
- the public-audio history purge below is complete;
- local unit, Playwright, production build, and real-APKG gates pass;
- a rollback APKG and full safety backup are stored outside the repository.

## Remove historical public audio

Deleting files in a new commit does not remove them from Git history. This repository previously contained `public/media/*.mp3`; rewrite the public repository before calling the deployment private.

Use a fresh mirror/maintenance clone, coordinate with every collaborator, and follow the current `git-filter-repo` sensitive-data-removal procedure. The essential filter is:

```text
git filter-repo --sensitive-data-removal --invert-paths --path-glob 'public/media/*.mp3'
```

Verify every ref before force-pushing:

```text
git log --all -- public/media
git rev-list --objects --all
```

Then force-push only the reviewed branches/tags, invalidate old clones, and ask GitHub Support to clear cached sensitive objects where necessary. Forks and downloaded clones cannot be recalled. This is an intentionally destructive repository-maintenance operation; do not run it from an unreviewed dirty worktree.

The current tree must also satisfy:

```text
git ls-files '*.apkg' '*.zip' '*.mp3'
```

Expected output is empty. The public default JSON may contain lexical filenames/references but no personal media bytes or history.

## Deploy frontend

Set `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` as repository Actions secrets. Enable GitHub Pages with GitHub Actions as the source. Push the reviewed release to `main`.

The workflow refuses missing cloud configuration, runs lint/typecheck/unit tests, installs Chromium/WebKit, runs iPad-sized reviewer/PWA tests, builds with base `/japanese-lexical-tutor/`, and deploys `dist`.

After deployment, use a clean browser profile to confirm:

- the sign-in gate appears and source maps/logs reveal no keys other than the publishable key;
- magic-link return stays under the Pages base path;
- the service worker controls the page after one reload;
- production cannot enter local-only mode;
- an anonymous request cannot list database/media rows.

## First canonical migration

Prefer importing the APKG on a trusted desktop because it makes the 513-file initial upload easier to observe. The package still decodes only in that browser.

1. Stop reviewing in Anki and record the cutoff time.
2. Export/copy the final APKG and preserve it offline.
3. Sign in to the deployed tutor. With no remote collection, the starter remains local and cloud creation is deferred.
4. Import the APKG and review every count/fidelity warning. Continue only if the live gate passes.
5. Save the automatic pre-replacement backup outside the repository.
6. Return Home and keep the tab awake until it reports `Private collection synced`.
7. Export a tutor full backup.
8. On iPad, install/open the PWA, sign in, and keep it foregrounded until the fresh-device bootstrap finishes.
9. Compare collection counts and representative card schedules on both devices.
10. Complete [the physical iPad acceptance checklist](IPAD_ACCEPTANCE.md), including real audio, offline review, reconnect, backgrounding, and PWA update.

If any count, due state, history row, media hash, or representative schedule differs, stop and retain Anki as the authority. Do not “fix” a mature card by forgetting or rescheduling it.

## Rollback

Before the first accepted web review, rollback means stop using the tutor and return to the preserved Anki/APKG state. After web reviews begin, the tutor has new history Anki does not contain; do not alternate between applications. Export a tutor backup, diagnose the issue, and deliberately choose a new authority.
