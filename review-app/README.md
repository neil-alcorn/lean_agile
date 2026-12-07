# Lean and Agile Review App

This is the local browser review workstation for the book.

## What It Does

- loads canonical chapters from `book/chapters/`
- loads editable working copies from `book/drafts/chapters/`
- accepts proposal text pasted into the browser
- imports `.docx` content for review
- compares the stable build copy and editable draft against proposed text
- lets the reviewer accept, reject, or flag changed blocks
- writes accepted content into the draft chapter file
- triggers the existing book rebuild from the draft copy

## Source of Truth and Working Copy

The browser app is a review surface. The stable manuscript still lives in:

- `book/chapters/*.md`

The editable working copy lives in:

- `book/drafts/chapters/*.md`

Imported `.docx` files are intake material, not the persistent source of truth.

## Install

From the `review-app/` directory:

```powershell
npm.cmd install
```

## Run

```powershell
npm.cmd start
```

Then open:

`http://localhost:4173`

## Hosted Editing Desk State

Hosted mode runs one loopback-bound Node process as the service account. It uses Cloudflare Access configuration and `SANE_EDITOR_DATA_DIR`, an absolute path to a private directory outside the checkout. Before the first start, stage the approved Book Copy under `book/chapters/`, the Edit Copy under `book/drafts/chapters/`, and any saved chapter review JSON under `review-app/sessions/` in that directory. All chapter selectors come from the application's catalog. On Linux, make the data directory accessible only to the service account.

The first hosted write to a chapter creates a private `chapter-state/` snapshot. Each snapshot commits the Book Copy, Edit Copy, review annotations and recent save receipts together. The initial Markdown and review JSON files serve as seed data. The authorized `GET /api/chapter?path=…` response supplies both Markdown strings (`sourceContent` and `draftContent`) and the review JSON (`reviewSession`) for an operator to export the current chapter.

For backup and restore, stop the writer and take a protected copy of the entire hosted data directory, including `chapter-state/`. Restore that copy in an isolated private directory first. On Linux, preserve ownership and modes with an archive-mode copy and verify that the restored data directory and `chapter-state/` are owned by the service account and mode `0700` before starting the writer. Keep the recovery-scope key and chapter snapshots private. Start the hosted editor there and compare both copies, notes and decisions with the expected backup before switching the live writer. Ask open sessions to reload the chapter after a restore.

An interrupted save can be retried with the same receipt. A newer revision keeps its changes, while the editor offers the unsent wording and notes for copying. Recovery is scoped to the signed-in account in the current browser tab and survives reloading that tab. Keep the tab open until the save is confirmed.

## Typical Workflow

1. Select a chapter from the library.
2. Paste proposed text or import a `.docx`.
3. Click compare.
4. Review changed blocks.
5. Accept or reject changes.
6. Apply approved changes to the draft chapter copy.
7. Rebuild the manuscript from the draft copy.

## DOCX Intake

`.docx` intake is handled through Mammoth and converted into reviewable text. This is especially useful for files such as alternate chapter drafts or externally edited material.

## Notes

- V1 reviews at the block level rather than full inline tracked changes.
- The app is local-first and designed to work well with Codex driving the editorial process.
