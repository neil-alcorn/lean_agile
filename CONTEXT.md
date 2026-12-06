# Sane manuscript repository

## Architecture Overview

This private repository contains the Markdown manuscript, editorial assets, and a loopback Express Editing Desk. The approved hosted editor and reader are separate delivery surfaces. The reader may consume only approved exports.

## Module or Service Map

- `review-app/server.js` serves the editor and its HTTP API.
- `review-app/lib/book-files.js` resolves the catalog and reads or writes chapter pairs.
- `review-app/lib/review-sessions.js` persists chapter annotations.
- `review-app/lib/review-logic.js` aligns copies and applies review decisions.
- `review-app/public/app.js` handles the editor interface.
- `book/config/book.json` lists canonical chapter entries.

## Data Flow Summary

The editor compares Book Copy and Edit Copy and overlays saved annotations. Review actions can update drafts and sessions. Promotion is the explicit path from Edit Copy to Book Copy. Manuscript and review state are private.

## Authentication and Authorization

The standalone editor trusts the local operator and listens on IPv4 loopback. The hosted mode checks Cloudflare Access assertions and an explicit allowlist before serving the interface. The verified author identity alone can promote a Book Copy. The synthetic reader build has no credentials, hosted configuration, or manuscript input. Hosted write recovery and private reader access are subsequent waves.

## Significant Changes (Last 90 Days)

The Express listener was limited to loopback and its dependencies were refreshed. The exact rollout and scope are tracked in Conduit's `sane-online-publishing` living spec and plan.

## Technical Debt Relevant to Routing

The local filesystem remains the editorial format. Hosted authentication, stale-write handling, and recoverable writes must be verified before cutover.

## Performance Characteristics

The current app reads and aligns an individual chapter on demand. There is no measured production baseline for the reader or hosted editor.

## Known Failure Modes

Keep real drafts, review sessions, and credentials outside reader builds. Treat a stale write or failed recovery as a release blocker. Recheck the current local backup before switching the live writer.
