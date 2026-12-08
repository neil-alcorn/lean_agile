# Sane synthetic reader

Run `npm run build` and `npm test` here with Node 22.18 or later. The build only accepts the tracked synthetic chapter and rejects unexpected files in `dist/`. Serve `dist/` on loopback to review the reading layout. Install the locked tooling with `npm ci`, then run `npm run build:worker` to build the Worker and assets with `cf`. The Worker and D1 binding provide participation and the author inbox.

## Friends’ pilot configuration

`cloudflare.config.ts` defines a dedicated [Worker with Static Assets](https://developers.cloudflare.com/workers/static-assets/binding/) and disables `workers.dev` and preview URLs. Set `SANE_READER_D1_ID` and `SANE_READER_LIMIT_NAMESPACE` explicitly for the pilot build. The checked-in defaults are placeholders for local builds. Confirm that the Worker configuration points to the dedicated pilot D1 database. Apply all pending migrations in order to that database and verify that `contributions`, `contacts`, `reports`, and `product_issues` exist before routing the hostname.

Set up a separate [Cloudflare Access application](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/) covering the pilot hostname and all paths before routing traffic. Restrict the policy to the approved invitees and author. `runWorkerFirst` keeps the Worker’s access check in front of every asset. Set these runtime values via the local `.dev.vars` file or Worker secrets.

| Setting | Value |
|---|---|
| `READER_ORIGIN` | Exact invite-only Reader origin, without a trailing slash. |
| `READER_ACCESS_ISSUER` | HTTPS Cloudflare Access team domain, without a trailing slash. |
| `READER_ACCESS_AUDIENCE` | Reader Access application audience. |
| `READER_AUTHOR_EMAIL` | The author’s approved Access sign-in email. |
| `PILOT_CLOSE_AT` | Pilot close time in ISO 8601 UTC, which also stops new notes and comments. |

The author opens `/inbox.html` after signing in to approve or hide comments, close threads, inspect reports and save contributions for book review. A saved reference remains in the reader inbox with its original quote, passage, version, thread and reuse permission. Discussion permission and book reuse permission are explicit and recorded independently. No reader path has a manuscript or editor binding.

Optional contact addresses live in a separate table and stop appearing in the inbox 59 days after close. Daily cleanup allows a day for deletion and 30 days for [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) within the 90-day pilot policy. Avoid exporting or logging contact records and run the cleanup after any restore before resuming service.
