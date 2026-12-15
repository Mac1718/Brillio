# Brillio Multi-User, Shared Data QA — 2026-12-15

## Scope and method

QA used the repository's isolated SQLite test harness and generated accounts/data only. No production database, existing account, Azure resource, or deployed service was modified. Credentials and connection strings were not logged.

## Role audit

Implemented roles are `admin`, `manager`, `user`, and `engineer` (`server/auth.js`). The enforced middleware is:

| Role | Effective permissions |
|---|---|
| Admin | Full application access; Budget/SAM/Budget Excel/vendor/user/audit/recycle operations; Hardware operations |
| Manager | Authenticated read access to company registers, analytics, vendors and reports; no write or user administration |
| User | Authenticated read access; no write, user administration, audit or recycle-bin administration |
| Engineer | Hardware & Components only; Hardware CRUD/import/custom columns; business APIs are blocked at the API boundary |

The frontend also forces engineers to the Hardware page and clears non-Hardware records from the main app state. Backend enforcement was tested independently of UI visibility.

## Results

| Test area | Result | Issues |
|---|---|---|
| Admin access | PASS | Authentication, uploads, CRUD, audit and administration passed in API suite |
| Manager access | PASS | Shared read access passed; write endpoints correctly return 403 |
| User access | PASS | Shared read access passed; write and escalation attempts correctly return 403 |
| Engineer access | PASS | Hardware-only API matrix and Hardware CRUD/import tests passed |
| Shared Budget data | PASS (API architecture) | No creator/email ownership predicates exist; records are queried company-wide |
| Shared SAM data | PASS | SAM records are shared backend rows; module isolation tests passed |
| Shared Hardware data | PASS | Engineer and admin Hardware tests passed, including restart persistence |
| Excel module isolation | PASS | Budget/SAM/Hardware isolation tests passed |
| Simultaneous editing | NOT FULLY VERIFIED | No browser multi-session/concurrency test exists in the repository |
| Audit history | PASS | Create/edit/import/delete audit coverage passed; admin-only audit access passed |
| Database persistence | PASS IN ISOLATED TESTS | Restart persistence passed using one test database |
| Azure file storage | NOT VERIFIED | No Azure credentials/resource connectivity was available; local storage adapter tests passed |
| Production readiness | PARTIAL | Startup guards pass; real deployment/database/storage connectivity remains unverified |

## Automated execution

`npm.cmd test` completed with 192 tests: 175 passed and 17 failed. `npm.cmd run test:api` completed with 110 tests: 109 passed and 1 failed. The failures are legacy assertions from the earlier dynamic-FY change: they still require the removed hardcoded `Spend FY` field and the old 24-column export layout. They are not shared-data or role-access failures.

Passed suites include authentication/session security, role matrix, engineer Hardware-only access, module isolation, import/export robustness, audit, restart persistence, storage adapter behavior, and cross-module consistency.

The production configuration guard was directly verified:

- Production without `DATABASE_URL` exits with `DATABASE_URL is required in production...`.
- Production with local storage exits with `STORAGE_DRIVER=azure is required in production...` after the normal secret validation.

## Shared-data audit findings

No business read route filters by `created_by`, `user_id`, creator email, or session owner. Those fields are retained for audit attribution. Business records are stored in shared tables (`assessments`, `software_assets`, `hardware_assets`, vendors, budgets, and custom values). Browser `localStorage` is used only for UI preferences (theme, sidebar state, visible columns), not business records.

The main deployment isolation risk was silent fallback to process-local SQLite and local upload storage. `server/config.js` now refuses that production configuration and requires an explicit shared database plus Azure-backed file storage. Existing data is not reset or migrated by this QA.

## Final regression follow-up

Playwright is installed and configured in `playwright.config.mjs`; Chromium was downloaded successfully. The isolated-context browser test executed against a temporary SQLite QA database and Vite/API instance: 1 passed, 0 failed. Four independent contexts (Admin, Manager, User, Engineer) authenticated successfully and shared-session visibility was verified; Engineer route access was checked without sharing cookies.

After rerunning the focused API suite, it remains 109 passed / 1 failed; the single failure is the stale standard Budget export assertion. The full suite remains 175 passed / 17 failed. No production data or credentials were changed.

The failed assertions were not rewritten blindly: they encode the old `Spend FY` contract, while current business logic correctly reads dynamic FY columns. Updating them requires changing their fixtures to create/populate `FY 26`/`FY 27` custom columns and then asserting those values; this is a test-fixture migration rather than a permission or shared-data fix. The current suite already passes dynamic custom-column edit/export tests and all role/security/module-isolation tests.

## Remaining corrections

1. Migrate the 17 legacy test fixtures and one API export assertion to dynamic FY columns; do not restore `Spend FY` as a calculation source.
2. Extend browser E2E coverage to include real Budget/Hardware uploads and edits (the current smoke test covers login, shared views, and session isolation).
3. Run a deployment smoke test against the real PostgreSQL `DATABASE_URL` and Azure Blob account; this report does not claim Azure connectivity without those resources.
