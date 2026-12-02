# Brillio QA Audit Report

## Executive summary

The application build and all automated suites passed after correcting stale API-test assumptions. Browser smoke testing reached all 18 navigation destinations without page-level JavaScript exceptions. No production database was accessed or changed; browser checks used isolated temporary SQLite data, which was removed afterward.

The requested npm dependency scan found no dependency groups to upgrade, so no package versions or lockfiles were changed.

## Coverage and results

| Area | Result |
|---|---|
| Production frontend build | PASS |
| API integration: authentication, CRUD, imports, exports, permissions, hardening, recycle bin, SAM, and data management | PASS — 107/107 |
| Enhancement integration tests: quarterly finance, custom fields, Excel round-trip, audit trail | PASS — 15/15 |
| Budget source columns and missing-value formatting | PASS — 2/2 |
| Year-specific quarterly import, analytics, and export (2026 and 2027) | PASS — 1/1 |
| Browser navigation smoke test | PASS — 18/18 destinations rendered; no page errors |
| SAM Excel import → edit → save → reload | PASS |
| Browser modal layout at small viewport | PASS for measured sizing, scroll-container dimensions, and visible footer |

### Browser checks

- The SAM import preview recognized the standard columns and an optional `License Type` column. A record was imported, opened in Edit with its current standard and custom values, updated, and remained stored after a page reload.
- An edit with empty optional fields rendered normally. Saving persisted changes; Cancel discarded an unsaved change.
- At 360 × 480, the SAM edit modal measured 432 px (90vh), its body had `overflow-y: auto` with 408 px of content in a 281 px viewport, and its footer remained inside the viewport. The `body-modal-open` class was active while the modal was open.
- With a 150-row preview at 360 × 480, the SAM import modal measured 456 px, its scroll body had 789 px of content in a 76 px viewport, and the footer remained visible.
- Budget displayed its supported columns on the empty state, including the canonical Cost Q1–Q4 fields; the individual-column selector included Department.
- A standalone Playwright launch was unavailable because its Chromium executable was missing. The integrated browser was used instead. Its simulated mouse-wheel action did not move the scroll position, so a physical mouse-wheel/touchpad gesture is **not independently verified**; computed overflow and scrollable dimensions were verified.

## Findings and corrections

1. **API-suite failures were stale or overly broad test expectations, not route failures.** The duplicate test sent only a partial record even though duplicate identity compares the full business row; it now resends the exact original payload. Date assertions now match the API's PO-Date-derived response, the dataset test expects the latest import in test order, aggregate counts include records created by later fixtures, and export uniqueness compares complete rows rather than a partial identity. Excel import tests now assert row-level warnings for invalid optional values, consistent with the import contract.
2. **Removed a leftover SAM modal debug log** from `src/pages/Sam.jsx`; modal background-scroll locking remains enabled through `body-modal-open`.
3. **Build warning:** Vite reports the existing generated JavaScript chunk is about 1.76 MB and exceeds its 500 kB advisory threshold. The build succeeds; code splitting was not part of this audit's scope.

## Changes covered by this audit

The worktree includes the requested Budget and SAM fixes and regression coverage:

- Budget import/export and field handling: `server/routes/assessments.js`, `server/lib/excelWorkbook.js`, `src/lib/fields.js`, `src/lib/downloads.js`, `src/components/SourceRecordsTable.jsx`, and `src/pages/InventoryPage.jsx`.
- Missing-value display: `src/lib/format.js`, `src/App.jsx`, `src/components/AssetDrawer.jsx`, and `src/components/InventoryTable.jsx`.
- SAM modal/edit behavior: `src/pages/Sam.jsx`, `src/components/SamImportPanel.jsx`, and `src/index.css`.
- Regression tests: `qa/api.test.mjs`, `qa/enhancements.test.mjs`, `qa/source-records.test.mjs`, and `qa/quarterly-budget.test.mjs`.

The untracked `src/index.css.sam-backup` was left untouched.

## Remaining limitations

- Physical mouse-wheel/touchpad scrolling could not be validated with the integrated browser's synthetic wheel event; use a real-device check before release if that interaction is a release gate.
- The Vite chunk-size advisory remains.
