# Database migration

Production uses the shared PostgreSQL database in `DATABASE_URL`; SQLite is for local development and isolated QA only.

1. Provision an empty PostgreSQL database and set `DATABASE_URL` with `sslmode=require` (or `DATABASE_SSL=true`).
2. Apply additive migrations: `npm run migrate`.
3. If existing SQLite records must be retained, run `node scripts/sqlite-to-postgres.mjs --sqlite ./data/brillo.db --database-url "$DATABASE_URL"` from a protected migration host, then compare row counts.
4. Back up PostgreSQL before cutover. The script does not delete source records; validate the target before switching the App Service setting.

Never run migration or import commands against production without a backup and an approved change window.
