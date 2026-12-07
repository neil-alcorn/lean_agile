# Sane manuscript repository

## Architecture Overview

This private repository contains the Markdown manuscript, editorial assets, and a loopback Express Editing Desk. The approved hosted editor and reader are separate delivery surfaces. The reader may consume only approved exports.

## Module or Service Map

- `review-app/server.js` serves the editor and its HTTP API.
- `review-app/lib/book-files.js` resolves the catalog and reads or writes chapter pairs.
- `review-app/lib/review-sessions.js` persists chapter annotations.
- `review-app/lib/hosted-state.js` commits hosted chapter snapshots and validates write revisions.
- `review-app/lib/review-logic.js` aligns copies and applies review decisions.
- `review-app/public/app.js` handles the editor interface.
- `book/config/book.json` lists canonical chapter entries.
- `reader-app/worker.mjs` gates the pilot assets and participation API, with a separate D1 feedback store.

## Data Flow Summary

The editor compares Book Copy and Edit Copy and overlays saved annotations. Review actions can update drafts and sessions. Promotion is the explicit path from Edit Copy to Book Copy. Manuscript and review state are private.

## Authentication and Authorization

The standalone editor trusts the local operator and listens on IPv4 loopback. The hosted mode checks Cloudflare Access assertions and an explicit allowlist before serving the interface. The verified author identity alone can promote a Book Copy. The pilot Worker verifies Cloudflare Access assertions and restricts the feedback inbox to the configured author. The build uses synthetic chapter content, with deployment settings supplied separately.

## Significant Changes (Last 90 Days)

The Express listener was limited to loopback and its dependencies were refreshed. The exact rollout and scope are tracked in Conduit's `sane-online-publishing` living spec and plan.

## Technical Debt Relevant to Routing

The local filesystem remains the editorial format. Hosted authentication and write recovery have passed synthetic checks. Live Access, service isolation, and a current manuscript backup still need verification before cutover.

## Performance Characteristics

The current app reads and aligns an individual chapter on demand. There is no measured production baseline for the reader or hosted editor.

## Known Failure Modes

Keep real drafts, review sessions, and credentials outside reader builds. Treat a stale write or failed recovery as a release blocker. Recheck the current local backup before switching the live writer.
