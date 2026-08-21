# Cloudflare setup

This repository uses the same Sites-managed Cloudflare pattern as `gestao-canina`:

- `DB`: D1 binding for the canonical collection, entity revisions, immutable reviews, changes, and mutation receipts;
- `FILES`: R2 binding for content-addressed audio/images;
- `ASSETS`: same-origin frontend assets;
- `.openai/hosting.json`: Sites project and binding names only—no credential is stored in Git.

The current Sites project is `appgprj_6a882e5fcb9c8191b3f958f81065be50`. Build with `pnpm build`; the post-build packager copies Worker output and `drizzle/0000_cloudflare_collection.sql` into the layout expected by Sites.

Current production URL: <https://japanese-lexical-tutor.alestehlick.chatgpt.site>

For a replacement Cloudflare account/project, create a Sites project with one D1 and one R2 binding, then replace only the project ID in `.openai/hosting.json`. Keep the binding names `DB` and `FILES`. The placeholder IDs in `wrangler.jsonc` are local-development placeholders; Sites supplies the production resources.

No Supabase project, login provider, browser API key, service token, or GitHub deployment secret is used. Repository CI verifies the package; Sites owns production resource provisioning and migration application.

## Operational checks

After every deployment:

1. `GET /api/health` returns `ok: true` and `storage: cloudflare-d1-r2`.
2. The root opens directly without login.
3. D1 has exactly one `jlt_collections` row after the first accepted import.
4. R2 objects are beneath `shared-cloudflare/<collection>/<sha256>/<media-id>`.
5. A clean iPad installs the existing collection automatically; it must not ask for a second APKG.
6. D1/R2 backup and recovery appropriate to the collection’s value are enabled in the Cloudflare account.

Do not delete the D1 database or R2 bucket to fix a client problem. Export a tutor backup first and diagnose the client’s sync state/outbox.
