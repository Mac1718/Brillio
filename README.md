# brillo — IT Assessment Management

Enterprise IT assessment tracking: role-based access, Excel and manual assessment entry, vendor management with an interactive 3D world map, per-vendor PDF records, and quarterly/yearly analytics derived from each record's own PO Date.

## Stack

| Layer | Technology |
| --- | --- |
| Frontend | React 18, Vite 6, Tailwind 4, Recharts, Lucide |
| Backend | Node.js, Express 4, REST API |
| Auth | JWT in an httpOnly cookie, bcrypt password hashing (cost 12) |
| Database | SQLite via `node:sqlite` (zero native build) **or** PostgreSQL via `pg` |
| Files | Uploaded workbooks stored on disk under `UPLOAD_DIR` |

The React app and the API deploy as one container. In development Vite proxies `/api` to the server, so no host is hardcoded anywhere.

## Quick start (local)

```bash
npm install
cp .env.example .env          # optional: defaults work for local development
npm run dev:api               # API on http://localhost:4000 (creates SQLite DB + migrations)
npm run dev                   # UI on http://localhost:5199 (proxies /api)
```

Open http://localhost:5199 and sign in. There is **no public signup**: accounts exist only when an administrator creates them.

### First administrator

Provision the first Admin through the environment, never through source code:

```bash
BOOTSTRAP_ADMIN_EMAIL=you@company.com
BOOTSTRAP_ADMIN_PASSWORD=<a strong password from your secret store>
```

The server creates that account **only while the users table is empty**, then ignores the variables. After that, every account — including other admins — is created by an Admin on the **Create Users** page.

Production build and single-process serve:

```bash
npm run build
NODE_ENV=production JWT_SECRET="$(openssl rand -hex 32)" npm start   # http://localhost:4000
```

## Roles

| Capability | Admin | Manager | User |
| --- | --- | --- | --- |
| View dashboard, assessments, vendors, reports | yes | yes | yes |
| Excel import, manual add/edit/delete | yes | no | no |
| Vendor create/edit/delete | yes | no | no |
| Export a vendor record as PDF | yes | yes | yes |
| Create users, manage users, assign roles | yes | no | no |
| Access admin modules | yes | no | no |

Permissions are enforced by middleware on every protected API route (`server/auth.js`), not only by hiding interface controls. The session is re-checked against the database on each request, so disabling an account or changing a role takes effect immediately.

## Data model

| Table | Purpose |
| --- | --- |
| `users` | Account, bcrypt hash, role, active flag |
| `vendors` | Vendor master with city/state/country (drives the globe) |
| `city_locations` | Cached coordinates and country for resolved vendor cities |
| `assessments` | One row per assessed asset with `po_date` and `assessment_year` / `assessment_quarter` derived from `po_date` |
| `imports` | Import history: file, counts, duplicates, invalid rows, warnings |
| `import_sheets` | Supporting worksheets (support tickets, maintenance) from the latest workbook |
| `schema_migrations` | Applied migration ids |

`assessments.dedupe_key` is a unique SHA-256 of `asset_id | serial | po_date` (project/memo in place of the asset identity for project rows). The same asset with the same PO Date is rejected on import and on manual entry, so repeat uploads cannot create duplicate records.

### PO Date is the single source of truth

`assessment_year` and `assessment_quarter` are always computed from the record's **PO Date** on the server — never from the upload time, the record creation time, the PR Date or a "current quarter" default. Q1 = Jan–Mar, Q2 = Apr–Jun, Q3 = Jul–Sep, Q4 = Oct–Dec. A missing or unreadable PO Date fails validation with a per-row error; the row is not imported and no quarter is guessed. Reports, filters and dashboards derive the period from the stored PO Date, and records without one are excluded from quarterly/yearly totals and flagged in the UI.

The Video Budget Sheet has exactly 24 approved columns: Department, Cost Type, Project ID, Project Name,
Employee ID / GL, Category, Memo Header, Description, BAU, Vendor Name, Location, Remarks, PO #, PO Date,
PR #, PR Date, Total Budget FY, Spend FY, Savings, Excess, Q1'26 A, Q2'26 A, Q3'26 F and Q4'26 F. Total Budget FY,
Spend FY, Savings, Excess and every quarterly value are recorded amounts and are never recalculated from the
PO Date. Older workbooks with generic "Cost Q1–Q4" headings lose those columns: their values are stored as
year-wise quarters instead.

The Annual Budget Control Center deducts the sum of Total Budget FY for the record's financial year from that
year's initial budget. Quarterly values are never used for that deduction. Editing a record records only the
difference, a deletion restores the amount, and re-importing the same Budget line changes nothing twice.

## Global vendor map and city resolution

The globe is database-driven. Every distinct city/state/country in the vendor master is resolved server-side and the result is cached in `city_locations`, so a city is resolved once and reused.

- Indian cities use the bundled GeoNames India dataset (all towns with a population of 1,000+ plus every administrative seat, with alternate names such as Bangalore/Bengaluru).
- Cities elsewhere use the bundled `country-state-city` dataset (every country, state/province and ~148k cities). A supplied country narrows the match, and a state/province picks the right city when a name repeats (Springfield, Washington…). When nothing matches, the vendor stays under Unmapped Locations instead of being pinned at a guess.
- Country names and ISO codes come from `world-countries`; country borders (Natural Earth, via `world-atlas`) are used only as a fallback for coordinates that do not carry a country.
- Alias spellings resolve to one canonical city, so Bangalore and Bengaluru share a single marker and combined vendor count.
- Vendors with no city, or a city that cannot be resolved, appear under Unmapped Locations until an Admin corrects them.
- Adding or editing a vendor resolves its city immediately; deleting the last vendor in a city removes its marker. No hardcoded city or country coordinates exist in the frontend.

The map data file at `public/world-countries.topojson` is generated from the installed datasets with `npm run build:world-map` (the server also reads the same datasets directly).

## Vendor PDF records

`GET /api/vendors/:id/pdf` renders that vendor's complete record with pdfmake: contact details, full address, country, city/state, resolved coordinates, category, notes, linked assessments, linked software licences and the source workbooks the assessments came from. The document carries the Brillio header, a generated date and time, a confidential footer and page numbers, and flows onto further pages for long records. The download is named `VendorName_Country.pdf` (with an ASCII fallback alongside the UTF-8 filename) and is available from each vendor row and from its expanded detail panel. Every export is generated from the database for that one vendor, never from the row currently on screen.

Accepted date inputs: real Excel date cells, Excel serial numbers, `YYYY-MM-DD`, and `DD/MM/YYYY` / `DD-MM-YYYY` text (day-first), plus `DD Mon YYYY`.

## Excel requirements

Mandatory for import: **one identity column** (Asset ID or Serial Number) and a **PO Date** column. Everything else is optional and is stored as provided.

If a workbook has no PO date column, the preview reports it as missing and offers a column picker so the right column can be mapped explicitly. Headers themselves are detected automatically using the synonym list in `src/lib/fields.js` (shared by the browser and the server).

The application ships with no business data: no assessments, vendors, software records, projects, amounts or sample charts. Every dashboard, report, chart and map starts at zero and populates only from a workbook an Admin imports or records entered manually. A fresh database contains accounts and schema only.

## API

All routes are JSON and require a session cookie except `POST /api/auth/login`, `POST /api/auth/logout` and `GET /api/health`. There is no registration endpoint; `/api/users` is administrator-only for reads and writes.

```
POST   /api/auth/login             POST   /api/auth/logout      GET /api/auth/me
PATCH  /api/auth/profile           POST   /api/auth/change-password
GET    /api/users                  POST   /api/users            PATCH /api/users/:id    DELETE /api/users/:id
GET    /api/assessments            POST   /api/assessments      PATCH /api/assessments/:id   DELETE /api/assessments/:id
GET    /api/assessments/filters    GET    /api/assessments/years     GET /api/assessments/imports
POST   /api/assessments/import/preview    POST /api/assessments/import/commit
GET    /api/vendors                POST   /api/vendors          PATCH /api/vendors/:id  DELETE /api/vendors/:id
GET    /api/vendors/:id/pdf        (individual vendor record PDF)
GET    /api/software               POST   /api/software         PATCH /api/software/:id  DELETE /api/software/:id
POST   /api/software/import/preview       POST /api/software/import/commit       GET /api/software/template
GET    /api/analytics              GET    /api/dataset
POST   /api/admin/clear-data       (Admin only, body { confirm: "CLEAR" })
GET    /api/files                  (registered uploads; admin and manager)
GET    /api/files/:id              (download a stored workbook)
DELETE /api/files/:id              (Admin only)
GET    /api/health                 (liveness: database)
GET    /api/health/ready           (readiness: database + file storage)
```

`import/preview` parses and validates the workbook and returns per-row status without writing anything. `import/commit` re-validates server-side, writes valid non-duplicate rows inside a transaction, stores the workbook and registers it in the `stored_files` table. Importing never deletes existing records; `POST /api/admin/clear-data` is the separate, explicitly confirmed way for an Admin to remove all business records while keeping accounts, roles and schema.

## File storage

Uploaded workbooks are kept through a storage abstraction, never in the database:

- `STORAGE_DRIVER=local` (default) writes under `UPLOAD_DIR` — development and single-host installs.
- `STORAGE_DRIVER=azure` writes to Azure Blob Storage using `AZURE_STORAGE_ACCOUNT` with the App Service managed identity, or `AZURE_STORAGE_CONNECTION_STRING`.

The driver is chosen automatically as soon as Azure storage configuration is present. Objects are named `module/record/uuid-original-name`, so uploads never collide, and metadata (module, record, original name, size, content type, checksum, provider) lives in `stored_files`. Downloads go through `GET /api/files/:id` and are limited to authenticated admins and managers.

## Configuration

See `.env.example`. Everything is environment-driven: `PORT`, `NODE_ENV`, `JWT_SECRET`, `JWT_TTL`, `DATABASE_URL`, `DATABASE_SSL`, `DB_POOL_MAX`, `DB_CONNECT_RETRIES`, `STORAGE_DRIVER`, `AZURE_STORAGE_ACCOUNT`, `AZURE_STORAGE_CONTAINER`, `AZURE_STORAGE_CONNECTION_STRING`, `DATA_DIR`, `UPLOAD_DIR`, `MAX_UPLOAD_MB`, `CORS_ORIGIN`, `COOKIE_SECURE`, `APPLICATIONINSIGHTS_CONNECTION_STRING`, `BOOTSTRAP_ADMIN_*`.

`JWT_SECRET` is mandatory in production — the server refuses to start with the development default. Secrets belong in Azure Key Vault, referenced from App Service settings.

## Docker

```bash
cp .env.example .env
# set POSTGRES_PASSWORD and JWT_SECRET in .env
docker compose up --build
```

The compose file runs PostgreSQL 16 with a named volume and the app container with a volume for uploaded files, so records and files survive restarts and redeploys. Migrations run at startup and never drop data.

For a single-container SQLite deployment, omit `DATABASE_URL` and mount `DATA_DIR` on persistent storage.

## Cloud notes

**Azure is the supported production target:** App Service (Linux, Node.js 22) + Azure Database for PostgreSQL + Azure Blob Storage + Key Vault + Application Insights. The complete guide — resource creation, managed identity, Key Vault references, migrations, deployment, custom domains, backups and troubleshooting — is in [`docs/AZURE_DEPLOYMENT.md`](docs/AZURE_DEPLOYMENT.md).

- Set `DATABASE_URL` to PostgreSQL, `DATABASE_SSL=true`, `COOKIE_SECURE=true` and `AZURE_STORAGE_ACCOUNT`.
- Never deploy production on SQLite: the SQLite driver uses WAL mode, which SQLite documents as unsupported on network filesystems such as Azure Files.
- The deploy workflow is `.github/workflows/azure-app-service.yml`.
- Horizontal scaling: PostgreSQL plus Blob Storage means every instance shares the same data and files; the app holds no in-memory state apart from login rate-limit counters.

### Azure acceptance checklist

Verified locally against PostgreSQL 16 and the storage abstraction (including Blob Storage via Azurite):

- [x] PostgreSQL migrations 001–017 apply cleanly; startup never resets data
- [x] Bootstrap admin, login, session and role checks
- [x] Asset import: records in PostgreSQL and the workbook in storage
- [x] SAM import: records and workbook retained
- [x] File metadata list, byte-exact download, deletion (API and blob)
- [x] PDF and Excel exports, vendor management, recycle bin delete/restore
- [x] Restart with the same database and storage: records, files and sessions survive
- [x] `clear-data` removes records and their stored files, keeps accounts
- [x] Health and readiness endpoints
- [x] Production build

Pending, because no Azure subscription is available here:

- [ ] Live Blob Storage, managed identity, Key Vault references
- [ ] Application Insights ingestion
- [ ] Custom domain, HTTPS-only, staging-slot swap
- [ ] GitHub Actions deployment to a real App Service

## Project layout

```
server/            Express API
  db.js            SQLite/Postgres adapter, transactions
  migrations.js    Versioned schema
  auth.js          Hashing, JWT, role guards
  lib/excel.js     Workbook parsing, preview, validation
  lib/validate.js  Shared assessment validation + quarter logic
  routes/          auth, users, assessments, vendors, analytics, dataset
src/               React app
  auth/            Session context
  components/      Sidebar, Topbar, WorldMap, ImportPanel, tables
  pages/           Login, Overview, Assessments, Analytics, Vendors, Users, …
  lib/             API client, record mapping, field synonyms
```
