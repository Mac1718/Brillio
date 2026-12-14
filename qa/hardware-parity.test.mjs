import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { DatabaseSync } from 'node:sqlite'

const require = createRequire(import.meta.url)
const XLSX = require('xlsx')
const ROOT = path.resolve(import.meta.dirname, '..')
const PORT = 4207
const BASE = `http://127.0.0.1:${PORT}`

let server
let dataDir
let dbPath
let db
let cookie

const HEADERS = [
  'Asset Tag', 'Model Category', 'Assigned To', 'Serial Number', 'Department', 'Location',
  'Install Status', 'Vendor', 'Model', 'Warranty Expiration',
]

function workbook(rows, sheetName = 'Hardware') {
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), sheetName)
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' })
}

const HARDWARE_ROWS = [
  HEADERS,
  ['HW-P1', 'Laptop', 'Asha Rao', 'SN-P1', 'Engineering', 'Bengaluru', 'In Stock', 'Lenovo', 'ThinkPad T14', '2028-03-31'],
  ['HW-P2', 'Monitor', 'Ravi Kumar', 'SN-P2', 'Finance', 'Mumbai', 'Installed', 'Dell', 'P2422H', '2027-12-31'],
]

async function request(pathname, { method = 'GET', body } = {}) {
  const response = await fetch(`${BASE}${pathname}`, {
    method,
    headers: { Cookie: cookie, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await response.text()
  let data = null
  try { data = text ? JSON.parse(text) : null } catch { data = text }
  return { response, data }
}

async function upload(pathname, buffer, filename, fields = {}) {
  const form = new FormData()
  form.append('file', new Blob([buffer]), filename)
  for (const [key, value] of Object.entries(fields)) form.append(key, value)
  const response = await fetch(`${BASE}${pathname}`, { method: 'POST', headers: { Cookie: cookie }, body: form })
  return { response, data: await response.json() }
}

async function download(pathname) {
  const response = await fetch(`${BASE}${pathname}`, { headers: { Cookie: cookie } })
  return { response, buffer: Buffer.from(await response.arrayBuffer()) }
}

async function waitForHealth() {
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error('Test API exited early')
    try { if ((await fetch(`${BASE}/api/health`)).ok) return } catch {}
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  throw new Error('Test API did not become ready')
}

async function login() {
  const response = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'hardware-parity@brillo.test', password: 'HardwareParity1' }),
  })
  assert.equal(response.status, 200)
  const cookies = response.headers.getSetCookie ? response.headers.getSetCookie() : [response.headers.get('set-cookie')]
  cookie = cookies.find((value) => value?.startsWith('brillo_session='))?.split(';')[0]
  assert.ok(cookie)
}

function startServer() {
  server = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'development',
      PORT: String(PORT),
      DATA_DIR: dataDir,
      DATABASE_URL: `sqlite:${dbPath}`,
      JWT_SECRET: 'hardware-parity-qa-secret',
      BOOTSTRAP_ADMIN_EMAIL: 'hardware-parity@brillo.test',
      BOOTSTRAP_ADMIN_PASSWORD: 'HardwareParity1',
      LOG_LEVEL: 'error',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

async function stopServer() {
  if (server && server.exitCode === null) {
    await new Promise((resolve) => {
      server.once('exit', resolve)
      server.kill('SIGTERM')
      setTimeout(resolve, 3000)
    })
  }
}

const sheetRows = (buffer, sheet = 'Hardware') =>
  XLSX.utils.sheet_to_json(XLSX.read(buffer, { type: 'buffer' }).Sheets[sheet], { header: 1, defval: '' })

const counts = () => ({
  hardware: db.prepare('SELECT COUNT(*) AS total FROM hardware_assets').get().total,
  budget: db.prepare('SELECT COUNT(*) AS total FROM assessments').get().total,
  software: db.prepare('SELECT COUNT(*) AS total FROM software_assets').get().total,
})

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brillo-hardware-parity-'))
  dbPath = path.join(dataDir, 'hardware-parity.db')
  startServer()
  await waitForHealth()
  await login()
  db = new DatabaseSync(dbPath)
})

after(async () => {
  if (db) { try { db.close() } catch {} }
  await stopServer()
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true })
})

test('A: Hardware import fills the register and leaves Budget and SAM empty', async () => {
  const before = counts()
  const committed = await upload('/api/hardware/import/commit', workbook(HARDWARE_ROWS), 'hardware.xlsx', { module: 'hardware' })
  assert.equal(committed.response.status, 200, JSON.stringify(committed.data))
  assert.equal(committed.data.summary.imported, 2)

  const after = counts()
  assert.equal(after.hardware, before.hardware + 2)
  assert.equal(after.budget, before.budget)
  assert.equal(after.software, before.software)
  assert.equal(db.prepare("SELECT COUNT(*) AS total FROM assessments WHERE asset_id LIKE 'HW-P%'").get().total, 0)
  assert.equal(db.prepare("SELECT COUNT(*) AS total FROM hardware_assets WHERE asset_id = 'HW-P1'").get().total, 1)

  const dataset = await request('/api/dataset')
  assert.equal(dataset.data.meta, null, 'a Hardware import must not set the Budget workbook metadata')

  const listed = await request('/api/hardware?pageSize=10')
  assert.equal(listed.data.total, 2)
  assert.deepEqual(listed.data.customColumns, [])
})

test('B/C: a Hardware workbook cannot be imported into Budget or SAM', async () => {
  const before = counts()
  const budgetPreview = await upload('/api/assessments/import/preview', workbook(HARDWARE_ROWS), 'hardware.xlsx', { module: 'assessments' })
  assert.equal(budgetPreview.response.status, 422, JSON.stringify(budgetPreview.data))
  assert.match(budgetPreview.data.error, /Hardware & Components/i)

  const budgetCommit = await upload('/api/assessments/import/commit', workbook(HARDWARE_ROWS), 'hardware.xlsx', { module: 'assessments' })
  assert.equal(budgetCommit.response.status, 422, JSON.stringify(budgetCommit.data))

  const after = counts()
  assert.deepEqual(after, before)
  assert.equal(db.prepare("SELECT COUNT(*) AS total FROM imports WHERE file_name = 'hardware.xlsx'").get().total, 0)

  const samBefore = db.prepare('SELECT COUNT(*) AS total FROM software_assets').get().total
  const samImport = await upload('/api/software/import/commit', workbook(HARDWARE_ROWS), 'hardware.xlsx', { module: 'software' })
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM hardware_assets').get().total, after.hardware)
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM software_assets').get().total, samBefore)
  // The SAM importer either refuses the file or maps nothing; either way Budget
  // and Hardware are untouched. Only a successful/no-op response is acceptable.
  assert.ok([200, 201, 422].includes(samImport.response.status), String(samImport.response.status))
})

test('D: rows can be added and edited without touching Budget, SAM or other records', async () => {
  const before = counts()
  const created = await request('/api/hardware', {
    method: 'POST',
    body: { assetTag: 'HW-P3', serialNumber: 'SN-P3', modelCategory: 'Printer', assignedTo: 'Meera Nair', department: 'IT' },
  })
  assert.equal(created.response.status, 201, JSON.stringify(created.data))
  const id = created.data.item.id

  const edited = await request(`/api/hardware/${id}`, {
    method: 'PATCH',
    body: { assetTag: 'HW-P3', serialNumber: 'SN-P3', modelCategory: 'Printer', assignedTo: 'Meera Nair', department: 'Finance', location: 'Pune', installStatus: 'In Stock' },
  })
  assert.equal(edited.response.status, 200, JSON.stringify(edited.data))
  assert.equal(edited.data.item.department, 'Finance')
  assert.equal(edited.data.item.location, 'Pune')
  assert.equal(edited.data.item.assignedTo, 'Meera Nair')

  const other = db.prepare("SELECT * FROM hardware_assets WHERE asset_id = 'HW-P1'").get()
  assert.equal(other.department, 'Engineering')
  assert.deepEqual(counts(), { ...before, hardware: before.hardware + 1 })
})

test('E: custom columns and their values persist and are searchable, filterable and sortable', async () => {
  const columns = await request('/api/custom-fields?module=hardware')
  assert.equal(columns.response.status, 200)
  assert.equal(columns.data.items.length, 0)

  const text = await request('/api/custom-fields', { method: 'POST', body: { module: 'hardware', label: 'Cost Center', type: 'text' } })
  assert.equal(text.response.status, 201, JSON.stringify(text.data))
  const costKey = text.data.item.key

  const dropdown = await request('/api/custom-fields', {
    method: 'POST',
    body: { module: 'hardware', label: 'Condition', type: 'dropdown', options: ['Good', 'Repair', 'Dead'] },
  })
  assert.equal(dropdown.response.status, 201, JSON.stringify(dropdown.data))
  const conditionKey = dropdown.data.item.key

  const clash = await request('/api/custom-fields', { method: 'POST', body: { module: 'hardware', label: 'Asset Tag', type: 'text' } })
  assert.equal(clash.response.status, 422, 'a standard Hardware column cannot be duplicated')

  const hardware = db.prepare('SELECT id FROM hardware_assets ORDER BY asset_id ASC').all()
  const first = await request(`/api/hardware/${hardware[0].id}`, {
    method: 'PATCH',
    body: { custom: { [costKey]: 'CC-100', [conditionKey]: 'Good' } },
  })
  assert.equal(first.response.status, 200, JSON.stringify(first.data))
  assert.equal(first.data.item.custom[costKey], 'CC-100')

  const second = await request(`/api/hardware/${hardware[1].id}`, {
    method: 'PATCH',
    body: { custom: { [costKey]: 'CC-200', [conditionKey]: 'Repair' } },
  })
  assert.equal(second.response.status, 200, JSON.stringify(second.data))

  const filtered = await request(`/api/hardware?col_${costKey}=CC-200`)
  assert.equal(filtered.data.total, 1)
  assert.equal(filtered.data.items[0].id, hardware[1].id)

  const searched = await request('/api/hardware?search=CC-100')
  assert.equal(searched.data.total, 1)

  const sorted = await request(`/api/hardware?sort=custom|${costKey}&dir=desc&pageSize=10`)
  assert.equal(sorted.data.items[0].custom[costKey], 'CC-200')

  const invalid = await request(`/api/hardware/${hardware[0].id}`, { method: 'PATCH', body: { custom: { [conditionKey]: 'Broken' } } })
  assert.equal(invalid.response.status, 422)
  assert.equal(db.prepare('SELECT value FROM custom_values WHERE record_id = ? AND column_id = ?').get(hardware[0].id, dropdown.data.item.id).value, 'Good')

  // Values are stored once per record and column, never as SQL columns.
  const stored = db.prepare('SELECT COUNT(*) AS total FROM custom_values').get().total
  assert.equal(stored, 4)
})

test('F: deleting records and custom columns is scoped to Hardware', async () => {
  const before = counts()
  const columns = (await request('/api/custom-fields?module=hardware')).data.items
  const condition = columns.find((column) => column.label === 'Condition')
  const valuesBefore = db.prepare('SELECT COUNT(*) AS total FROM custom_values WHERE column_id = ?').get(condition.id).total
  assert.equal(valuesBefore, 2)

  const removedColumn = await request(`/api/custom-fields/${condition.id}`, { method: 'DELETE' })
  assert.equal(removedColumn.response.status, 200)
  const afterColumn = await request('/api/hardware?pageSize=10')
  assert.ok(!afterColumn.data.customColumns.some((column) => column.id === condition.id))
  // The values stay for a possible reversal; the column simply stops showing.
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM custom_values WHERE column_id = ?').get(condition.id).total, valuesBefore)

  const ids = db.prepare("SELECT id FROM hardware_assets WHERE asset_id IN ('HW-P3')").all().map((row) => row.id)
  const bulk = await request('/api/hardware/bulk-delete', { method: 'POST', body: { ids } })
  assert.equal(bulk.response.status, 200, JSON.stringify(bulk.data))
  assert.equal(bulk.data.deleted, 1)
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM hardware_assets WHERE asset_id = ?').get('HW-P3').total, 0)
  assert.deepEqual(counts().budget, before.budget)
  assert.deepEqual(counts().software, before.software)
})

test('G: every download contains only Hardware data, including custom columns', async () => {
  const columns = (await request('/api/custom-fields?module=hardware')).data.items
  const costKey = columns.find((column) => column.label === 'Cost Center').key

  const full = await download('/api/hardware/export?scope=all&format=xlsx')
  assert.equal(full.response.status, 200)
  const fullRows = sheetRows(full.buffer)
  assert.equal(fullRows[0].length, 23, '22 standard columns plus the custom column')
  assert.equal(fullRows[0][0], 'Asset Tag')
  assert.equal(fullRows[0][21], 'U-Asset Consolidate')
  assert.equal(fullRows[0][22], 'Cost Center')
  assert.ok(fullRows.slice(1).every((row) => String(row[0]).startsWith('HW-P')))
  assert.equal(full.response.headers.get('x-record-count'), '2')

  const filtered = await download('/api/hardware/export?scope=filtered&format=xlsx&search=HW-P2')
  const filteredRows = sheetRows(filtered.buffer)
  assert.equal(filteredRows.length, 2)
  assert.equal(filteredRows[1][0], 'HW-P2')

  const hardware = db.prepare("SELECT id FROM hardware_assets WHERE asset_id = 'HW-P1'").get()
  const selected = await download(`/api/hardware/export?scope=selection&format=xlsx&ids=${hardware.id}`)
  const selectedRows = sheetRows(selected.buffer)
  assert.equal(selectedRows.length, 2)
  assert.equal(selectedRows[1][0], 'HW-P1')

  const columnsOnly = await download(`/api/hardware/export?scope=filtered&format=xlsx&columnKeys=assetTag,${costKey}`)
  const columnRows = sheetRows(columnsOnly.buffer)
  assert.deepEqual(columnRows[0], ['Asset Tag', 'Cost Center'])
  assert.equal(columnRows.length, 3)
  const p1ColumnRow = columnRows.slice(1).find((row) => row[0] === 'HW-P1')
  assert.equal(p1ColumnRow[1], 'CC-100')

  const singleColumnPdf = await download(`/api/hardware/export?scope=all&format=pdf&columnKeys=assetTag`)
  assert.equal(singleColumnPdf.response.status, 200)
  assert.equal(singleColumnPdf.buffer.subarray(0, 5).toString(), '%PDF-')

  const recordExcel = await download(`/api/hardware/${hardware.id}/excel`)
  assert.equal(recordExcel.response.status, 200)
  const recordRows = sheetRows(recordExcel.buffer)
  assert.equal(recordRows.length, 2)
  assert.equal(recordRows[0].length, 23)
  assert.equal(recordRows[1][0], 'HW-P1')
  assert.equal(recordRows[1][22], 'CC-100')

  const recordPdf = await download(`/api/hardware/${hardware.id}/pdf`)
  assert.equal(recordPdf.response.status, 200)
  assert.equal(recordPdf.buffer.subarray(0, 5).toString(), '%PDF-')

  const reportPdf = await download('/api/hardware/export?scope=all&format=pdf')
  assert.equal(reportPdf.response.status, 200)
  assert.equal(reportPdf.buffer.subarray(0, 5).toString(), '%PDF-')

  const isolation = await request('/api/hardware/isolation-report')
  assert.equal(isolation.response.status, 200)
  assert.equal(isolation.data.hardwareRecords, 2)
  assert.equal(isolation.data.budgetRecords, 0)
  assert.deepEqual(isolation.data.suspects, [])
})

test('H: Budget and SAM imports keep working and never change Hardware', async () => {
  const before = counts()
  const budgetBook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(budgetBook, XLSX.utils.aoa_to_sheet([
    ['Department', 'Cost Type', 'Project ID', 'Project Name', 'Vendor Name', 'PO', 'PO Date', 'Total Budget FY'],
    ['Engineering', 'OPEX', 'QA-PARITY-BUDGET', 'Parity budget line', 'QA Vendor', 'PO-PARITY-1', '2026-04-15', 75000],
  ]), 'Budget')
  const budgetImport = await upload('/api/assessments/import/commit', XLSX.write(budgetBook, { type: 'buffer', bookType: 'xlsx' }), 'budget.xlsx', { module: 'assessments' })
  assert.equal(budgetImport.response.status, 201, JSON.stringify(budgetImport.data))
  assert.equal(db.prepare("SELECT COUNT(*) AS total FROM assessments WHERE project_id = 'QA-PARITY-BUDGET'").get().total, 1)
  assert.equal(counts().hardware, before.hardware)

  const dataset = await request('/api/dataset')
  assert.equal(dataset.data.meta.fileName, 'budget.xlsx', 'only a Budget import sets the Budget metadata')

  const samBook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(samBook, XLSX.utils.aoa_to_sheet([
    ['Software Name', 'Vendor', 'Status', 'Expire Date'],
    ['QA-PARITY-SW', 'QA Software Vendor', 'Active', '2029-01-01'],
  ]), 'SAM')
  const samImport = await upload('/api/software/import/commit', XLSX.write(samBook, { type: 'buffer', bookType: 'xlsx' }), 'sam.xlsx', { module: 'software' })
  assert.equal(samImport.response.status, 200, JSON.stringify(samImport.data))
  assert.equal(db.prepare("SELECT COUNT(*) AS total FROM software_assets WHERE name = 'QA-PARITY-SW'").get().total, 1)
  assert.equal(counts().hardware, before.hardware)

  // A Hardware import after a Budget import must not change the Budget workbook
  // metadata, and re-importing the same Hardware file must not duplicate rows.
  const file = workbook([HEADERS, [...HARDWARE_ROWS[1]], ['HW-P9', 'Laptop', 'New User', 'SN-P9', 'IT', 'Pune', 'In Stock', 'Lenovo', 'ThinkPad', '2029-01-01']])
  const hardwareImport = await upload('/api/hardware/import/commit', file, 'hardware-more.xlsx', { module: 'hardware' })
  assert.equal(hardwareImport.response.status, 200, JSON.stringify(hardwareImport.data))
  assert.equal(hardwareImport.data.summary.imported, 1)
  const datasetAfter = await request('/api/dataset')
  assert.equal(datasetAfter.data.meta.fileName, 'budget.xlsx')

  const again = await upload('/api/hardware/import/commit', file, 'hardware-more.xlsx', { module: 'hardware' })
  assert.equal(again.response.status, 422, 'nothing new to import, so no duplicates are created')
  assert.equal(db.prepare("SELECT COUNT(*) AS total FROM hardware_assets WHERE asset_id = 'HW-P9'").get().total, 1)
  assert.equal(counts().budget, before.budget + 1)
  assert.equal(counts().software, before.software + 1)
})

test('Custom columns and values survive an application restart', async () => {
  const before = counts()
  const columns = (await request('/api/custom-fields?module=hardware')).data.items
  const costKey = columns.find((column) => column.label === 'Cost Center').key
  db.close()
  db = null
  await stopServer()
  startServer()
  await waitForHealth()
  await login()
  db = new DatabaseSync(dbPath)

  const listed = await request('/api/hardware?pageSize=10')
  assert.equal(listed.data.total, before.hardware)
  const column = listed.data.customColumns.find((entry) => entry.key === costKey)
  assert.ok(column)
  assert.equal(column.label, 'Cost Center')
  const item = listed.data.items.find((row) => row.assetTag === 'HW-P1')
  assert.equal(item.custom[costKey], 'CC-100')
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM assessments').get().total, before.budget)
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM software_assets').get().total, before.software)
})
