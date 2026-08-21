# Security and synchronization

## Requested trust model

The app and API are intentionally public and have no login. There is one shared canonical D1 collection. Same-origin browser writes are enforced and CORS is not enabled, which limits drive-by writes from unrelated web pages, but it is not authentication: a person or script that calls the public API directly can read or modify data. Do not describe this deployment as private or access-controlled.

Personal APKG files are decoded in the browser and never uploaded as package files. The validated notes/cards/schedules/history are synchronized to D1; media bytes are stored in R2. Nothing personal is committed to GitHub.

## Durable offline protocol

IndexedDB is the complete offline working cache required for iPad reliability, not the canonical authority. Each persistent local change is compared with the last synchronized entity revision and placed in a durable outbox. Mutation UUID receipts make retries idempotent. Card review mutations atomically combine the immutable review event with the card’s new FSRS state. Revision mismatches are preserved as conflicts; permanent Study is locked until safe rebasing resolves them.

Fresh devices download the D1 snapshot and SHA-256-verify every R2 object before replacing the local cache. Interrupted media bootstrap uses a staging store and resumes without discarding verified files. Test-mode reviews are filtered at both client and Worker boundaries and never enter D1.

## Worker boundaries

- D1 queries use prepared statements and bounded inputs.
- Entity/card compare-and-swap operations use transaction batches and constraint-backed guards.
- Review rows have database triggers rejecting update/delete.
- JSON requests and mutation counts are bounded.
- R2 uploads are streamed, limited to 25 MB, MIME-allowlisted, and checked against the content-addressed SHA-256 path.
- API responses and media are served with explicit cache controls; API CORS is absent.
- Worker logs contain route/error metadata, never APKG contents, note fields, or media bytes.

## Recovery

Full application backups remain the portable recovery format. Cloudflare account backups are an additional operational layer, not a replacement for migration acceptance backups. Never resolve sync trouble by clearing Safari data until Cloudflare health and a current full backup are confirmed.
