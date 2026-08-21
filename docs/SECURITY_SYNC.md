# Security and synchronization design

## Trust boundaries

The GitHub Pages deployment is public code and public static assets. It contains a Supabase publishable key, which is not a secret; authorization is enforced by PostgreSQL row-level security, function checks using `auth.uid()`, and private Storage policies. Service-role keys must never enter GitHub, browser environment variables, build output, or support logs.

Personal APKG files are decoded locally and are never uploaded as packages. Notes, cards, schedules, activation state, and history are uploaded only as owner-scoped canonical entities. Media bytes use a private bucket. IndexedDB is protected by the browser profile and device OS, not cryptographically encrypted at rest by this application; the sign-out screen is an application lock, not a defense against a person with device/DevTools access.

## Server enforcement

- `jlt_collections.owner_id` is unique, establishing one canonical collection per user.
- Direct browser mutation grants are revoked from all collection tables.
- Owner-only `SELECT` policies protect every table.
- Security-definer RPCs validate authentication and collection ownership with a fixed empty search path.
- Entity mutations use expected revisions and increment revisions atomically.
- Review batches append events and update the final card in the same transaction.
- Event IDs and mutation IDs are unique; mutation receipts make retries idempotent.
- A database trigger rejects ordinary review update/delete operations.
- Storage reads/inserts require the authenticated UID as the first path component. Objects are content-addressed and browser updates/deletes are not allowed.

## Client synchronization sequence

1. Commit the local operation to IndexedDB before acknowledging the grade.
2. Compare the current local entity hashes with the last acknowledged hashes and persist mutations to `syncOutbox`.
3. Upload missing content-addressed media; an existing identical object is safe.
4. Submit ordered mutations to `jlt_apply_sync_batch`.
5. Remove an outbox row only after a matching receipt is durably returned.
6. Pull changes after the stored sequence and atomically replace affected cached entity sets.
7. Persist the new cursor/revisions/event IDs.

A process crash at any boundary replays the same outbox mutation ID. Applied receipts return `duplicate`; conflicted/rejected receipts return the original result. Test-mode state is filtered at both client and server boundaries.

## Conflict policy

Same-card reviews are never last-write-wins. The local event batch is preserved, the latest server card is loaded, local ratings are replayed in chronological order with monotonic timestamps and the same retention/weights, and a new atomic batch is submitted on the latest revision.

Ordinary entity compare-and-swap conflicts preserve both payloads locally, then retry the local edit against the latest server revision. The server change log retains the superseded payload for audit. A rejected or structurally unresolvable mutation stays quarantined and locks live Study; it is displayed in Backup / Settings so the learner can export a backup before intervention.

## Fresh-device and recovery rules

A completed remote collection always wins over an unrelated local starter database. The client downloads all entities/history, downloads or reuses media by content hash, verifies size and SHA-256, validates the reconstructed snapshot, and switches IndexedDB atomically. Verified media batches are account/collection scoped and survive interruption.

Routine sync is incremental. A full history reconciliation runs when the local cache is missing event IDs that were previously acknowledged, restoring immutable rows after a damaged cache or older backup. The client never creates a cloud collection from `unmigrated` or Test state.

## CSP and template sandbox

The parent CSP permits only same-origin app assets, the configured Supabase HTTPS/WSS endpoint pattern, Blob/data media, Web Workers, SQLite WebAssembly, and data-source scripts used inside the opaque sandbox. It continues to forbid parent inline scripts, objects, and arbitrary frames/connections.

The card iframe has no `allow-same-origin`. Its own CSP has `connect-src 'none'`, `frame-src 'none'`, and `form-action 'none'`. Relative CSS URLs are suppressed unless bound to local media. Only validated HTTPS link intents cross the token-scoped message bridge.

## Operational controls

- Use a dedicated Supabase project and enable MFA for its administrators.
- Keep database backups/PITR appropriate to the review-history value.
- Review Supabase Auth, Postgres, Storage, and function logs for anomalies.
- Run `supabase db lint` and `supabase test db` before every schema deployment.
- Treat forced Git history rewrites and service-role maintenance as audited operator actions.
