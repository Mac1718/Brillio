import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { createRequire } from 'node:module'
import { DatabaseSync } from 'node:sqlite'

const require = createRequire(import.meta.url)
const XLSX = require('xlsx')

const ROOT = path.resolve(import.meta.dirname, '..')
const PORT = 4197
const BASE = `http://127.0.0.1:${PORT}`

let server
let dataDir
let dbPath
let db
let adminCookie

async function request(pathname, { method = 'GET', body } = {}) {
  const headers = {}
  if (adminCookie) headers.Cookie = adminCookie
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const response = await fetch(BASE + pathname, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await response.text()
  let data = null
  try { data = text ? JSON.parse(text) : null } catch { data = null }
  return { response, data }
}

function workbook(rows) {
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), 'Budget')
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' })
}

async function upload(rows, endpoint = '/api/assessments/import/commit', overrides = null) {
  const form = new FormData()
  form.append('file', new Blob([workbook(rows)]), 'vendor-mapping.xlsx')
  if (endpoint.startsWith('/api/assessments/import/')) form.append('module', 'assessments')
  if (overrides) form.append('overrides', JSON.stringify(overrides))
  const response = await fetch(`${BASE}${endpoint}`, {
    method: 'POST',
    headers: { Cookie: adminCookie },
    body: form,
  })
  return { response, data: await response.json() }
}

const HEADERS = ['Department', 'Cost Type', 'Project ID', 'Project Name', 'Vendor', 'Location', 'PO Date', 'Total Budget FY']

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brillo-vendormap-'))
  dbPath = path.join(dataDir, 'qa.db')
  server = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'development',
      PORT: String(PORT),
      DATA_DIR: dataDir,
      DATABASE_URL: `sqlite:${dbPath}`,
      JWT_SECRET: 'vendormap-qa-only-secret',
      BOOTSTRAP_ADMIN_EMAIL: 'vendormap-admin@brillo.test',
      BOOTSTRAP_ADMIN_PASSWORD: 'VendorMapPass1',
      LOG_LEVEL: 'error',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stderr = ''
  server.stderr.on('data', (chunk) => { stderr += String(chunk) })
  const deadline = Date.now() + 20000
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`Test API exited early:\n${stderr}`)
    try {
      const response = await fetch(`${BASE}/api/health`)
      if (response.ok) break
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  if (Date.now() >= deadline) throw new Error(`Test API did not become ready:\n${stderr}`)

  const login = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'vendormap-admin@brillo.test', password: 'VendorMapPass1' }),
  })
  assert.equal(login.status, 200)
  const cookies = login.headers.getSetCookie ? login.headers.getSetCookie() : [login.headers.get('set-cookie')]
  const session = cookies.find((value) => value?.startsWith('brillo_session='))
  assert.ok(session)
  adminCookie = session.split(';')[0]

  // Open the same sqlite file for direct vendor seeding (blank-city case).
  db = new DatabaseSync(dbPath)
})

after(async () => {
  if (db) { try { db.close() } catch {} }
  if (server && server.exitCode === null) {
    await new Promise((resolve) => {
      server.once('exit', resolve)
      server.kill('SIGTERM')
      setTimeout(resolve, 3000)
    })
  }
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true })
})

test('preview detects Vendor/Location columns and reports vendor master matches', async () => {
  // Pre-create a vendor so an exact normalised match is reported as existing.
  const created = await request('/api/vendors', {
    method: 'POST',
    body: { name: 'Acme Corp', city: 'Mumbai', state: 'MH', country: 'India' },
  })
  assert.equal(created.response.status, 201)

  const rows = [
    HEADERS,
    ['Engineering', 'OPEX', 'PRJ-VM-1', 'Matched', 'Acme Corp', 'Chennai', '2025-04-15', 100000],
    ['Engineering', 'OPEX', 'PRJ-VM-2', 'New vendor', 'NewCo', 'Bengaluru', '2025-04-16', 200000],
  ]
  const preview = await upload(rows, '/api/assessments/import/preview')
  assert.equal(preview.response.status, 200)
  assert.equal(preview.data.mapping.supplier, 4)
  assert.equal(preview.data.mapping.location, 5)
  assert.equal(preview.data.vendorSummary.matchedCount, 1)
  assert.equal(preview.data.vendorSummary.createCount, 1)
  assert.ok(preview.data.vendorSummary.existing.some((e) => e.vendorName === 'Acme Corp'))
  assert.ok(preview.data.vendorSummary.create.some((e) => e.name === 'NewCo'))
  assert.equal(preview.data.rows[0].record.vendorName, 'Acme Corp')
  assert.equal(preview.data.rows[0].record.location, 'Chennai')
})

test('manual column override wins for Vendor Name and Location', async () => {
  const rows = [
    ['Department', 'Cost Type', 'Project ID', 'Project Name', 'Supplier Column', 'City Column', 'PO Date'],
    ['Engineering', 'OPEX', 'PRJ-VM-OVR', 'Override', 'OverrideVendor', 'Pune', '2025-04-17'],
  ]
  const preview = await upload(rows, '/api/assessments/import/preview', { supplier: 4, location: 5 })
  assert.equal(preview.response.status, 200)
  assert.equal(preview.data.mapping.supplier, 4)
  assert.equal(preview.data.mapping.location, 5)
  assert.equal(preview.data.rows[0].record.vendorName, 'OverrideVendor')
  assert.equal(preview.data.rows[0].record.location, 'Pune')

  // Override can also point at a different column entirely.
  const overridden = await upload(rows, '/api/assessments/import/preview', { supplier: 3, location: 2 })
  assert.equal(overridden.data.mapping.supplier, 3)
  assert.equal(overridden.data.mapping.location, 2)
  assert.equal(overridden.data.rows[0].record.vendorName, 'Override')
  assert.equal(overridden.data.rows[0].record.location, 'PRJ-VM-OVR')
})

test('commit matches existing vendor (no duplicate) and creates new vendor with city from Location', async () => {
  const rows = [
    HEADERS,
    ['Engineering', 'OPEX', 'PRJ-VM-3', 'Matched again', 'Acme Corp', 'Chennai', '2025-04-18', 300000],
    ['Engineering', 'OPEX', 'PRJ-VM-4', 'New vendor row', 'FreshVendor', 'Coimbatore', '2025-04-19', 400000],
  ]
  const committed = await upload(rows)
  assert.equal(committed.response.status, 201, JSON.stringify(committed.data))
  assert.equal(committed.data.summary.imported, 2)
  assert.equal(committed.data.vendorSummary.matchedCount, 1)
  assert.equal(committed.data.vendorSummary.createCount, 1)
  assert.deepEqual(committed.data.vendorSummary.matched, ['Acme Corp'])
  assert.deepEqual(committed.data.vendorSummary.created, ['FreshVendor'])

  // Vendor master has Acme Corp once (not duplicated) with its original city.
  const vendors = await request('/api/vendors')
  const acme = vendors.data.items.filter((v) => v.name === 'Acme Corp')
  assert.equal(acme.length, 1)
  assert.equal(acme[0].city, 'Mumbai')

  const fresh = vendors.data.items.find((v) => v.name === 'FreshVendor')
  assert.ok(fresh, 'new vendor created')
  assert.equal(fresh.city, 'Coimbatore')
})

test('existing vendor city is not overwritten by a different record Location', async () => {
  // Acme Corp already has city Mumbai; importing a row with location Chennai
  // must not replace it.
  const rows = [
    HEADERS,
    ['Engineering', 'OPEX', 'PRJ-VM-5', 'No overwrite', 'Acme Corp', 'Chennai', '2025-04-20', 500000],
  ]
  const committed = await upload(rows)
  assert.equal(committed.response.status, 201, JSON.stringify(committed.data))

  const vendors = await request('/api/vendors')
  const acme = vendors.data.items.find((v) => v.name === 'Acme Corp')
  assert.equal(acme.city, 'Mumbai', 'a populated vendor city is never replaced')
})

test('existing vendor with blank city gets filled from the record Location', async () => {
  // Seed a vendor row directly with a blank city (API requires city, so seed via DB).
  const id = crypto.randomUUID()
  const now = new Date().toISOString()
  db.exec('BEGIN IMMEDIATE')
  db.prepare(
    `INSERT INTO vendors (id, name, name_normalized, city, state, country, created_at, updated_at, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, 'BlankCityVendor', 'blankcityvendor', '', '', null, now, now, 'seed')
  db.exec('COMMIT')

  const rows = [
    HEADERS,
    ['Engineering', 'OPEX', 'PRJ-VM-6', 'Fill city', 'BlankCityVendor', 'Bengaluru', '2025-04-21', 600000],
  ]
  const committed = await upload(rows)
  assert.equal(committed.response.status, 201, JSON.stringify(committed.data))

  // Debug: check DB directly
  const vendors = await request('/api/vendors')
  const v = vendors.data.items.find((x) => x.name === 'BlankCityVendor')
  assert.ok(v, 'vendor exists')
  assert.equal(v.city, 'Bengaluru', 'blank vendor city is filled from the record Location')
})

test('ambiguous vendor spellings are flagged, not merged', async () => {
  const created = await request('/api/vendors', {
    method: 'POST',
    body: { name: 'NetConnect Solutions', city: 'Delhi', country: 'India' },
  })
  assert.equal(created.response.status, 201)

  const rows = [
    HEADERS,
    ['Engineering', 'OPEX', 'PRJ-VM-7', 'Ambig', 'NetConnect Solutons', 'Chennai', '2025-04-22', 700000],
  ]
  const preview = await upload(rows, '/api/assessments/import/preview')
  assert.equal(preview.response.status, 200)
  assert.ok(
    (preview.data.vendorSummary.ambiguous || []).some((e) => e.name === 'NetConnect Solutons' && e.similarTo === 'NetConnect Solutions'),
    'close spelling is reported as ambiguous',
  )
  // It is treated as a new vendor, not merged.
  assert.ok(preview.data.vendorSummary.create.some((e) => e.name === 'NetConnect Solutons'))
})

test('records expose vendor city and vendor location resolves', async () => {
  const assessments = await request('/api/assessments?pageSize=50')
  const rec = assessments.data.items.find((r) => r.projectId === 'PRJ-VM-4')
  assert.ok(rec)
  assert.equal(rec.vendorName, 'FreshVendor')

  const vendors = await request('/api/vendors')
  const fresh = vendors.data.items.find((v) => v.name === 'FreshVendor')
  assert.ok(fresh.location, 'vendor resolves a location from its city')
  assert.ok(Math.abs(fresh.location.latitude - 11.0168) < 0.5) // Coimbatore approx
})

