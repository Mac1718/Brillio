import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as XLSX from 'xlsx'

/**
 * Budget vendor / location mapping and the globe's location feed.
 *
 * The vendor and location cells of an uploaded register must survive the whole
 * flow (preview → commit → database → Budget API → Excel export), and every
 * saved Location must be resolved for the 3D globe: Chennai must be Chennai,
 * edits must move a marker, deleted rows must leave no marker behind, and an
 * unrecognised place must be reported instead of being pinned somewhere.
 */

const ROOT = path.resolve(import.meta.dirname, '..')
const PORT = 4183
const BASE = `http://127.0.0.1:${PORT}`

let server
let dataDir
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
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = null
  }
  return { response, data }
}

function workbook(rows) {
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), 'Budget')
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' })
}

async function upload(rows, endpoint = '/api/assessments/import/commit', overrides = null) {
  const form = new FormData()
  form.append('file', new Blob([workbook(rows)]), 'budget-locations.xlsx')
  if (overrides) form.append('overrides', JSON.stringify(overrides))
  const response = await fetch(`${BASE}${endpoint}`, {
    method: 'POST',
    headers: { Cookie: adminCookie },
    body: form,
  })
  return { response, data: await response.json() }
}

async function download(pathname) {
  const response = await fetch(`${BASE}${pathname}`, { headers: { Cookie: adminCookie } })
  return { response, buffer: Buffer.from(await response.arrayBuffer()) }
}

const map = async () => (await request('/api/vendors')).data

const placeByCity = (payload, city) =>
  (payload.budgetLocations || []).find((place) => String(place.city || '').toLowerCase() === city.toLowerCase())

const HEADERS = ['Department', 'Cost Type', 'Project ID', 'Project Name', 'Vendor', 'Location', 'PO Date', 'Total Budget FY']

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brillo-locations-'))
  server = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'development',
      PORT: String(PORT),
      DATA_DIR: dataDir,
      DATABASE_URL: `sqlite:${path.join(dataDir, 'qa.db')}`,
      JWT_SECRET: 'locations-qa-only-secret',
      BOOTSTRAP_ADMIN_EMAIL: 'locations-admin@brillo.test',
      BOOTSTRAP_ADMIN_PASSWORD: 'LocationsAdminPass1',
      LOG_LEVEL: 'error',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  let stderr = ''
  server.stderr.on('data', (chunk) => {
    stderr += String(chunk)
  })
  const deadline = Date.now() + 20000
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`Test API exited early:\n${stderr}`)
    try {
      const response = await fetch(`${BASE}/api/health`)
      if (response.ok) break
    } catch {
      // Wait for the isolated server.
    }
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  if (Date.now() >= deadline) throw new Error(`Test API did not become ready:\n${stderr}`)

  const login = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'locations-admin@brillo.test', password: 'LocationsAdminPass1' }),
  })
  assert.equal(login.status, 200)
  const cookies = login.headers.getSetCookie ? login.headers.getSetCookie() : [login.headers.get('set-cookie')]
  const session = cookies.find((value) => value?.startsWith('brillo_session='))
  assert.ok(session)
  adminCookie = session.split(';')[0]
})

after(async () => {
  if (server && server.exitCode === null) {
    await new Promise((resolve) => {
      server.once('exit', resolve)
      server.kill('SIGTERM')
      setTimeout(resolve, 3000)
    })
  }
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true })
})

test('an uploaded Vendor and Location reach the preview, the database, the sheet and the globe', async () => {
  const rows = [HEADERS, ['Engineering', 'OPEX', 'PRJ-LOC-1', 'Chennai rollout', 'ABC', 'Chennai', '2025-04-15', 100000]]

  const preview = await upload(rows, '/api/assessments/import/preview')
  assert.equal(preview.response.status, 200)
  assert.equal(preview.data.mapping.supplier, 4)
  assert.equal(preview.data.mapping.location, 5)
  const previewed = preview.data.rows[0].record
  assert.equal(previewed.vendorName, 'ABC')
  assert.equal(previewed.location, 'Chennai')

  // Manual mapping is available and wins over detection.
  const overridden = await upload(rows, '/api/assessments/import/preview', { location: 3 })
  assert.equal(overridden.data.mapping.location, 3)
  assert.equal(overridden.data.rows[0].record.location, 'Chennai rollout')

  const committed = await upload(rows)
  assert.equal(committed.response.status, 201, JSON.stringify(committed.data))
  assert.equal(committed.data.summary.imported, 1)

  const source = await request('/api/assessments/source?pageSize=50')
  const record = source.data.items.find((item) => item.projectId === 'PRJ-LOC-1')
  assert.ok(record)
  assert.equal(record.values['raw|Vendor'], 'ABC')
  assert.equal(record.values['raw|Location'], 'Chennai')

  const payload = await map()
  const chennai = placeByCity(payload, 'Chennai')
  assert.ok(chennai, 'Chennai must be plotted from the Budget record')
  assert.equal(chennai.recordCount, 1)
  assert.equal(chennai.state, 'Tamil Nadu')
  assert.equal(chennai.countryCode, 'IN')
  assert.ok(Math.abs(chennai.latitude - 13.08784) < 0.05)
  assert.ok(Math.abs(chennai.longitude - 80.27847) < 0.05)
  assert.equal(chennai.records[0].projectId, 'PRJ-LOC-1')
  assert.equal(chennai.records[0].vendorName, 'ABC')

  // The vendor the row created starts in the record's own city, and the value
  // is then a normal vendor city like any other.
  const vendor = payload.items.find((item) => item.name === 'ABC')
  assert.equal(vendor.city, 'Chennai')
  assert.ok(vendor.location)
  assert.ok(Math.abs(vendor.location.latitude - 13.08784) < 0.05)

  const exported = await download('/api/assessments/source?download=all&format=xlsx')
  const exportedRows = XLSX.utils.sheet_to_json(XLSX.read(exported.buffer).Sheets.Budget, { header: 1, defval: '' })
  const headers = exportedRows[0].map((cell) => String(cell).trim())
  assert.ok(headers.indexOf('Vendor Name') >= 0)
  assert.equal(headers.indexOf('Location'), headers.indexOf('Vendor Name') + 1)
  const exportedRow = exportedRows[1]
  assert.equal(exportedRow[headers.indexOf('Vendor Name')], 'ABC')
  assert.equal(exportedRow[headers.indexOf('Location')], 'Chennai')
})

test('editing the Location moves the record and its marker', async () => {
  const source = await request('/api/assessments/source?pageSize=50')
  const record = source.data.items.find((item) => item.projectId === 'PRJ-LOC-1')
  const edited = await request(`/api/assessments/${record.id}`, {
    method: 'PATCH',
    body: { location: 'Bengaluru' },
  })
  assert.equal(edited.response.status, 200)

  const payload = await map()
  assert.equal(placeByCity(payload, 'Chennai'), undefined, 'the old marker must be gone')
  const bengaluru = placeByCity(payload, 'Bengaluru')
  assert.ok(bengaluru)
  assert.equal(bengaluru.recordCount, 1)
  assert.equal(bengaluru.state, 'Karnataka')
  assert.ok(Math.abs(bengaluru.latitude - 12.97194) < 0.05)
  // The vendor that stood in Chennai because of this row moves with it, so no
  // vendor light is left behind in a city the register no longer mentions.
  assert.equal(payload.items.find((item) => item.name === 'ABC').city, 'Bengaluru')
  assert.equal((payload.cities || []).some((city) => /chennai/i.test(String(city.city)) && city.vendorCount > 0), false)
})

test('locations aggregate, blank vendor names still plot, and unknown places are reported', async () => {
  const rows = [
    HEADERS,
    ['Finance', 'OPEX', 'PRJ-LOC-2', 'Chennai two', 'ABC', 'Chennai, Tamil Nadu', '2025-05-01', 20000],
    ['Finance', 'OPEX', 'PRJ-LOC-3', 'Chennai three', '', '  chennai ', '2025-05-02', 30000],
    ['Finance', 'OPEX', 'PRJ-LOC-4', 'Nowhere', 'ABC', 'Nowhereland', '2025-05-03', 40000],
  ]
  const committed = await upload(rows)
  assert.equal(committed.response.status, 201, JSON.stringify(committed.data))
  assert.equal(committed.data.summary.imported, 3)

  const payload = await map()
  const chennai = placeByCity(payload, 'Chennai')
  assert.ok(chennai)
  assert.equal(chennai.recordCount, 2, 'two rows in Chennai share one marker')
  assert.equal(chennai.records.length, 2)
  assert.equal(placeByCity(payload, 'Nowhereland'), undefined)
  const unresolved = (payload.unresolvedBudgetLocations || []).find((entry) => entry.location === 'Nowhereland')
  assert.ok(unresolved, 'an unknown place is reported, never plotted')
  assert.equal(unresolved.recordCount, 1)

  // Deleting a Chennai row lowers the marker count; deleting all of them
  // removes the marker instead of leaving a stale light behind.
  const listing = await request('/api/assessments/source?pageSize=50')
  const chennaiIds = listing.data.items
    .filter((item) => /chennai/i.test(String(item.values['raw|Location'] || '')))
    .map((item) => item.id)
  assert.equal(chennaiIds.length, 2)
  const removed = await request(`/api/assessments/${chennaiIds[0]}`, { method: 'DELETE' })
  assert.equal(removed.response.status, 200)
  assert.equal(placeByCity(await map(), 'Chennai').recordCount, 1)

  const removedLast = await request(`/api/assessments/${chennaiIds[1]}`, { method: 'DELETE' })
  assert.equal(removedLast.response.status, 200)
  assert.equal(placeByCity(await map(), 'Chennai'), undefined)
})

test('a City column is read as the Location when no Location column is present', async () => {
  const rows = [
    ['Department', 'Cost Type', 'Project ID', 'Vendor Name', 'City', 'PO Date'],
    ['Operations', 'OPEX', 'PRJ-LOC-CITY', 'City Vendor', 'Coimbatore', '2025-06-01'],
  ]
  const preview = await upload(rows, '/api/assessments/import/preview')
  assert.equal(preview.response.status, 200)
  assert.equal(preview.data.mapping.location, 4)
  assert.equal(preview.data.rows[0].record.location, 'Coimbatore')

  const committed = await upload(rows)
  assert.equal(committed.response.status, 201)
  const coimbatore = placeByCity(await map(), 'Coimbatore')
  assert.ok(coimbatore, 'Coimbatore must resolve from a City-only sheet')
  assert.equal(coimbatore.state, 'Tamil Nadu')
})
