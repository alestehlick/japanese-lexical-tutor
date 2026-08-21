# Supabase backend setup

Use a dedicated Supabase project in the region closest to the iPad's normal study location. Record the project reference, HTTPS project URL, and publishable key. Do not copy a service-role or secret key into this repository.

## 1. Link and apply schema

Install/authenticate the current Supabase CLI, then run from the repository root:

```text
supabase login
supabase link --project-ref YOUR_PROJECT_REF
supabase db lint
supabase db push
supabase test db
```

The migration is [202608190001_cloud_collection.sql](../supabase/migrations/202608190001_cloud_collection.sql). It creates the owner-scoped tables, RLS policies, immutable-history trigger, sync RPCs, indexes, and private `jlt-media` bucket/policies.

If Docker is unavailable locally, run the lint/tests in a trusted CI runner with the Supabase CLI before pushing the migration to production. Do not treat an unexecuted SQL review as backend verification.

## 2. Configure Auth

In Authentication → URL Configuration:

- Site URL: `https://alestehlick.github.io/japanese-lexical-tutor/`
- Additional Redirect URL: `https://alestehlick.github.io/japanese-lexical-tutor/`
- Local redirect for development, if needed: `http://localhost:5173/`

Enable email magic-link/OTP sign-in. Configure custom SMTP before relying on the app for daily access; verify delivery, expiration, and rate limits. Disable providers that are not used. Require MFA for Supabase dashboard administrators.

## 3. Configure frontend secrets

Add these GitHub Actions repository secrets:

```text
SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
SUPABASE_PUBLISHABLE_KEY=sb_publishable_...
```

The publishable key is embedded in the public frontend by design. RLS and RPC ownership checks provide privacy. Never create a `VITE_SUPABASE_SERVICE_ROLE_KEY` variable.

For a local production-mode build, copy `.env.example` to an ignored `.env.local` and set only the same URL/publishable values.

## 4. Verify isolation before migration

Create two temporary Auth users and verify all of the following:

- user A can create exactly one collection and read its entities/history;
- user B sees zero rows from A and cannot call mutation/finalize RPCs for A's collection;
- direct authenticated inserts/updates/deletes on collection tables fail;
- repeating an applied mutation ID returns `duplicate` without adding a change or review;
- a stale card revision returns `conflict` and does not append the event;
- `web_test` history is rejected;
- ordinary update/delete of a review row fails;
- A can upload/download only `A_UID/...` objects in `jlt-media`;
- the bucket is not public and anonymous reads fail.

Record the project, migration version, test command output, and date in [the release audit](RELEASE_AUDIT.md).

## 5. Operations

Enable database backups/PITR appropriate to the collection's value. Content-addressed media is deliberately immutable from browsers; remove unreferenced objects only with an audited service-role maintenance process after checking every collection reference. Account deletion should be tested in staging, including private Storage cleanup.
