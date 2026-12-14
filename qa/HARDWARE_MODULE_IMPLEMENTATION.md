# Hardware Management module — implementation report

Date: 14 December 2026. Everything below was executed on an isolated SQLite database; no
production data was read or changed.

## 1. Files modified or added

Added
- `src/lib/hardwareFields.js` — one canonical field list (22 fields, aliases, DB columns) used by the UI, the importer and both exports.
- `server/lib/hardwareExcel.js` — workbook analysis: header detection, mapping, conflicts, validation, duplicate/update detection.
- `src/components/HardwareImportPanel.jsx` — upload, preview, mapping and conflict resolution, per-row result, commit.
- `qa/hardware-module.test.mjs` — 7 end-to-end tests (import, isolation, edit, delete/restore, export, restart, cross-module regression).

Rewritten
- `server/routes/hardware.js` — full CRUD, filters/sort/pagination/facets, Excel and PDF export, record PDF, preview/commit import, audit entries, recycle-bin delete. The old direct `/import` endpoint stays for older clients.
- `src/pages/Hardware.jsx` — 22-column register with search, per-column filters, sorting, column visibility, pagination, selection, record details, PDF download, edit and delete.
- `src/components/HardwareEditor.jsx` — all 22 fields in four groups.

Updated
- `server/migrations.js` — migration `023_hardware_management`.
- `server/lib/recycleBin.js` — Hardware added as a restorable module.
- `src/pages/RecycleBin.jsx` — Hardware filter, count and badge.
- `package.json` — `test:hardware-module` script.
- `.env.example`, `server/index.js`, `server/routes/assessments.js`, `src/pages/ExcelCenter.jsx`, `src/pages/InventoryPage.jsx`, `vite.config.js` carry earlier changes from this session and are unchanged by this work.

## 2. Database changes (migration 023)

New columns on `hardware_assets` (existing rows are untouched):
`assigned_employee_number`, `model_display_name`, `ci`, `assigned_email`, `stockroom`, `po_number`,
`vendor`, `lease_id`, `managed_by`, `company`, `sys_updated_by`, `u_asset_consolidate`,
`dedupe_key`, `raw_row`, `source_headers`, `import_id`.

New indexes: `asset_id`, `dedupe_key`, `department`, `location`.
Shared columns reused: `asset_id` (Asset Tag), `category` (Model Category), `employee` (Assigned To),
`serial` (Serial Number), `model`, `location`, `department`, `notes` (Comments), `warranty_end`
(Warranty Expiration), `asset_status` (Install Status). No other table is written by Hardware code.

## 3. Excel column mappings

| Excel header(s) | Field |
|---|---|
| `asset_tag`, Asset Tag, asset id | Asset Tag |
| `model_category`, Model Category, category | Model Category |
| `assigned_to employee number`, employee number, employee id | Assigned Employee Number |
| `assigned_to`, assigned to, assigned employee | Assigned To |
| `model.display name`, model display name | Model Display Name |
| `serial_number`, serial number, serial | Serial Number |
| `Ci`, configuration item | Configuration Item |
| `assigned_to email`, employee email | Assigned Employee Email |
| `warranty_expiration`, warranty expiry, warranty end | Warranty Expiration |
| `install_status`, install status, status | Install Status |
| `stockroom` | Stockroom |
| Location, site, office, city | Location |
| Department, dept | Department |
| Comments, `department comments`, notes, remarks | Comments |
| `Po-number`, `po_number`, PO, purchase order | PO Number |
| Vendor, supplier | Vendor |
| `Lease-I’d`, `lease_id`, lease id | Lease ID |
| `Managed by`, `managed_by` | Managed By |
| Company, organisation | Company |
| Model, model name | Model |
| `Sys-updated by`, `sys_updated_by`, updated by | System Updated By |
| `U-asset consolidate`, `u_asset_consolidate` | U-Asset Consolidate |

Matching is case-insensitive and ignores spaces, punctuation, curly apostrophes and accents.
An exact canonical heading wins over an alias, so `Model` never becomes `Model Display Name` and
`Comments` never becomes `Department Comments`. When two columns map to one field, the preview
lists the conflict and lets the user choose; the other column is kept in `raw_row`. Every mapped
column is visible; unmapped columns are listed by name at the top of the preview, never silently.

Duplicate rule: identity is the Asset Tag, then the Serial Number. Same file twice → preview shows
the duplicate and commit refuses with 422. Changed row → updated in place (no new row). No identity
(no tag and no serial) → invalid row, reported, other rows still import.

## 4. Test results

`npm test` (all suites, including the new one): **170 tests, 170 pass, 0 fail**. Production build passes.

Hardware suite, all passing:
1. Import of a file with all 22 headers: every value lands in the right database column; Budget and SAM row counts unchanged.
2. Alternative headers (`department comments`, `po_number`, `lease_id`, …) map to the same fields; conflicts reported; both source cells preserved.
3. Same file again: 0 ready, 1 duplicate, commit returns 422, row count stays 1. Changed location: 1 update, still 1 row.
4. Edit changes only the Hardware row; delete removes only it, adds one `hardware` Recycle Bin entry, and restore brings it back.
5. Excel export: 22 columns in order, correct values, no Budget records. Filtered export: 1 row. Selected export: 1 row. Record PDF and report PDF both start with `%PDF-`.
6. Budget Excel import adds only to Budget and SAM Excel import adds only to SAM; Hardware count unchanged.
7. Server restart: records and values persist.

Live browser check (1440×900, isolated server): imported the same workbook through the panel
(2 rows, 0 duplicates), the table displayed all 22 columns and the imported values, an edit saved
and persisted, delete moved the row to the Recycle Bin, and the database showed
`assessments 0 / software_assets 0 / hardware_assets 1` with `PRAGMA integrity_check = ok`.

## 5. Remaining issues

- Hardware custom columns are not implemented. The existing custom-column system accepts only the
  `assessments` and `software` modules; adding Hardware needs a change to that shared subsystem.
- The Vendor value is stored as text and is not linked to the Vendor Directory master record.
- List, filter, sort and paging run on the server but load the Hardware table into memory first.
  Fine for a normal register; a very large register would need SQL paging.
- Older direct endpoint `POST /api/hardware/import` still exists for old clients and does not dedupe.
  New imports use preview/commit.
- Mobile and tablet layouts were not checked; only the desktop viewport was viewed.
