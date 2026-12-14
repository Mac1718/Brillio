# Brillio — full application audit, 14 December 2026

This report records only checks that were executed. Items that were not executed are listed as
not tested, in the last section.

## 1. What was checked

| Area | Method | Result |
|---|---|---|
| Whole code base | Read every server route, library, page and component list; searched for unsafe patterns | Inspected |
| Automated suites | `npm test` (10 files, all pre-existing suites + 3 that had no script) | **163 tests, 163 pass, 0 fail** |
| Production build | `npm run build` | **Pass** (3.2 s) |
| Frontend navigation | Logged in to an isolated server, visited all 18 navigation destinations | **18/18 rendered, 0 console errors, all API calls 200** |
| Budget Control Center | Configured FY 2026-27 with ₹12,00,000 through the real modal | **Saved, summary updated, value persisted in SQLite** |
| Excel Center | Opened the page after the Export card removal | **Only Upload and Reimport cards remain, no console error** |
| Role permissions | Live requests with a read-only account | **403 on admin/budget/delete routes, 200 on read routes** |
| Database | `PRAGMA integrity_check`, `PRAGMA foreign_key_check`, migration re-run | **ok, 0 violations, "migrations up to date"** |
| Performance | 10,000 seeded assessment rows, timed API calls | See section 4 |

## 2. Bugs found and fixed

1. **Budget test failure: `Cost - Q1..Q4` came out blank.**
   The fixed quarter columns only read quarter values from the record's own financial year. A
   record whose PO Date year had no quarter values (for example PO 2025 with 2026 quarter columns)
   exported empty Cost-Q1..Q4 and an empty total. Fixed in `server/routes/assessments.js`: the
   fixed quarter year now falls back to the nearest actual quarter year the record has. Regression
   covered by `qa/quarterly-budget.test.mjs` (was failing, now passes).

2. **Editing an assessment-imported row in Hardware always failed.**
   `src/pages/Hardware.jsx` forced `hardwareOnly: true` on legacy rows, so the editor sent
   `PATCH /api/hardware/<assessment id>` and got 404 "Hardware record not found". The row is now
   passed unchanged, so it saves through `PATCH /api/assessments/:id`. Verified by build; not
   clicked end to end.

3. **Three test files existed but never ran.**
   `hardware-register`, `quarterly-budget` and `source-records` had no npm script, so they were not
   part of any regression run. Added `test:hardware`, `test:quarterly`, `test:source-records` and a
   single `npm test` that runs every `qa/*.test.mjs` file.

4. **Dead, broken function in `server/routes/budget.js`.**
   `financialYearStartYear()` had a double-escaped regular expression that could never match, and
   nothing called it. Removed.

## 3. Security and access control

Checked by reading the code and by live requests on an isolated server:

- Every business router applies `authenticate`; admin routes apply `requireAdmin` or an
  admin/manager role check. No unprotected data route was found.
- Unauthenticated: `/api/auth/me` returns 401.
- Read-only user: `GET /api/users` 403, `GET /api/recycle-bin` 403, `POST /api/budget/configure`
  403, `POST /api/assessments/bulk-delete` 403, `POST /api/admin/clear-data` 403,
  `GET /api/assessments` 200.
- Budget changes re-check the email, password and admin role on the server for every mutation.
- Password hashes are never returned (users are shaped; login returns a public user only).
- No `dangerouslySetInnerHTML`, `innerHTML`, `eval` or `new Function` in the frontend.
- SQL interpolation is limited to fixed table/column names and generated `?` placeholders; user
  values are bound parameters.
- File uploads: one file, size limit from `MAX_UPLOAD_MB` (default 25), workbook extension check,
  storage keys cannot escape the upload directory (covered by `storage.test.mjs`).
- Custom columns cannot reuse an existing Budget heading, so imported data cannot be written into
  another module's column.
- `JWT_SECRET` refuses to start in production with the development secret.

## 4. Performance (measured, 10,000 assessment rows, SQLite, local)

| Endpoint | Time | Notes |
|---|---|---|
| `GET /api/assessments?pageSize=200` | 7 ms | |
| `GET /api/analytics?year=2026` | 132 ms | |
| `GET /api/financial/summary?year=2026` | 69 ms | |
| `GET /api/budget/summary` | 4 ms | |
| `GET /api/assessments/filters` | 10 ms | |
| `GET /api/assessments/source?pageSize=200` | **1,563 ms** | Slow. The route loads every assessment and computes every row before paging in memory. |

The `/source` route is the Budget table feed. It is correct but does not page in SQL. This is a
known scalability limit, not changed in this audit because a safe fix needs a larger refactor of
column and period handling.

## 5. Excel, PDF and email

- Import/export behaviour is covered by the suites: Budget and SAM isolation, custom columns and
  rows, year-specific quarters, round-trip export, missing-value formatting, and file storage.
  All pass.
- PDF endpoints were exercised by tests: vendor PDF, SAM record PDF, SAM export PDF, Budget source
  PDF. Status, content type, record count and `%PDF-` header were asserted. **Visual PDF layout was
  not inspected.**
- Email: not delivered. `SMTP_PASS` is still empty in `.env`, so the app correctly records
  `status: 'skipped', error: 'Email not configured'`. Retry and delivery logic is unexercised.

## 6. Not tested in this audit

- 50,000 and 100,000 row data sets; concurrent writes; import of corrupted or very large workbooks.
- Screen-by-screen clicking of every button in all modules (navigation, rendering and key Budget
  flows were checked; most per-page actions were not).
- Mobile, tablet and small-laptop layouts; dark theme; long-text overflow.
- Visual inspection of PDF pages and of every module's layout.
- Real SMTP delivery to a manager.
- Production deployment and Azure Blob storage.

## 7. Files changed in this audit

- `server/routes/assessments.js` — fixed-quarter year fallback.
- `src/pages/Hardware.jsx` — legacy row edit routing.
- `server/routes/budget.js` — removed dead broken helper.
- `package.json` — added the three missing test scripts and `test`.
- `qa/QA_FULL_AUDIT_2026-12-14.md` — this report.

No database migration was added by this audit. No production data was read or changed; all live
checks used a temporary data directory, which was deleted.
