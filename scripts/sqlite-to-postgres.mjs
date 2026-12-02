#!/usr/bin/env node
/**
 * Copy data from a local SQLite database into an empty PostgreSQL database.
 *
 *   # 1. create the schema on the target (never copies over a live schema)
 *   DATABASE_URL='postgresql://...' npm run migrate
 *
 *   # 2. copy the rows
 *   node scripts/sqlite-to-postgres.mjs \
 *     --sqlite ./data/brillo.db \
 *     --database-url 'postgresql://user:pass@host:5432/brillo?sslmode=require'
 *
 * The copy is additive and idempotent: rows are inserted with
 * `ON CONFLICT DO NOTHING`, tables are ordered by their foreign keys, and
 * `schema_migrations` is left untouched so the target keeps its own migration
 * history. Existing target rows are never updated or deleted.
 */
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import pg from 'pg'

const args = process.argv.slice(2)
const valueOf = (flag) => {
  const index = args.indexOf(flag)
  return index >= 0 ? args[index + 1] : undefined
}

const sqlitePath = path.resolve(valueOf('--sqlite') || process.env.SQLITE_PATH || './data/brillo.db')
const databaseUrl = valueOf('--database-url') || process.env.DATABASE_URL || ''

if (!fs.existsSync(sqlitePath)) {
  console.error(`SQLite database not found: ${sqlitePath}`)
  process.exit(1)
}
if (!/^postgres(ql)?:\/\//.test(databaseUrl)) {
  console.error('Pass --database-url or DATABASE_URL with a postgresql:// connection string')
  process.exit(1)
}

const sqlite = new DatabaseSync(sqlitePath)
const client = new pg.Client({
  connectionString: databaseUrl,
  ssl: /sslmode=(require|verify)/.test(databaseUrl) || process.env.DATABASE_SSL === 'true'
    ? { rejectUnauthorized: false }
    : undefined,
})

const TABLES_SKIP = new Set(['schema_migrations', 'sqlite_sequence'])

const sqliteTables = sqlite
  .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
  .all()
  .map((row) => row.name)
  .filter((name) => !TABLES_SKIP.has(name))

const quote = (identifier) => `"${String(identifier).replace(/"/g, '""')}"`

await client.connect()

try {
  await client.query('BEGIN')

  const pgColumns = new Map()
  const columnRows = await client.query(
    `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'`,
  )
  for (const row of columnRows.rows) {
    if (!pgColumns.has(row.table_name)) pgColumns.set(row.table_name, new Set())
    pgColumns.get(row.table_name).add(row.column_name)
  }

  // Foreign-key-safe order: every referenced table is inserted first.
  const edges = new Map(sqliteTables.map((table) => [table, new Set()]))
  for (const table of sqliteTables) {
    const referenced = sqlite
      .prepare(`PRAGMA foreign_key_list(${quote(table)})`)
      .all()
      .map((row) => row.table)
      .filter((name) => name && name !== table && edges.has(name))
    edges.set(table, new Set(referenced))
  }
  const ordered = []
  const visiting = new Set()
  const visit = (table) => {
    if (ordered.includes(table) || visiting.has(table)) return
    visiting.add(table)
    for (const dependency of edges.get(table) || []) visit(dependency)
    visiting.delete(table)
    ordered.push(table)
  }
  for (const table of sqliteTables) visit(table)

  const report = []
  for (const table of ordered) {
    if (!pgColumns.has(table)) {
      report.push({ table, copied: 0, skipped: 'table does not exist in PostgreSQL' })
      continue
    }
    const columns = sqlite
      .prepare(`PRAGMA table_info(${quote(table)})`)
      .all()
      .map((row) => row.name)
      .filter((name) => pgColumns.get(table).has(name))
    if (!columns.length) {
      report.push({ table, copied: 0, skipped: 'no shared columns' })
      continue
    }

    const rows = sqlite.prepare(`SELECT ${columns.map(quote).join(', ')} FROM ${quote(table)}`).all()
    const columnList = columns.map(quote).join(', ')
    let copied = 0

    for (let index = 0; index < rows.length; index += 200) {
      const chunk = rows.slice(index, index + 200)
      const values = []
      const tuples = chunk.map((row) => {
        const placeholders = columns.map((column) => {
          values.push(row[column] === undefined ? null : row[column])
          return `$${values.length}`
        })
        return `(${placeholders.join(', ')})`
      })
      const result = await client.query(
        `INSERT INTO ${quote(table)} (${columnList}) VALUES ${tuples.join(', ')} ON CONFLICT DO NOTHING`,
        values,
      )
      copied += result.rowCount || 0
    }
    report.push({ table, copied, total: rows.length })
  }

  await client.query('COMMIT')
  console.log('\nSQLite → PostgreSQL copy complete\n')
  for (const entry of report) {
    console.log(
      `  ${entry.table.padEnd(28)} ${String(entry.copied).padStart(6)} inserted` +
        (entry.total != null ? ` of ${entry.total} rows` : '') +
        (entry.skipped ? `  (${entry.skipped})` : ''),
    )
  }
  console.log('\nUser accounts keep their existing password hashes, so sign in with the same credentials.')
} catch (error) {
  await client.query('ROLLBACK').catch(() => {})
  console.error('Copy failed, nothing was committed:', error.message)
  process.exitCode = 1
} finally {
  await client.end().catch(() => {})
  sqlite.close()
}
