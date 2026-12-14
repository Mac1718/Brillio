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
const PORT = 4206
const BASE = `http://127.0.0.1:${PORT}`

let server
let dataDir
let dbPath
let db
let cookie

const HEADERS = [
  'asset_tag', 'model_category', 'assigned_to employee number', 'assigned_to', 'model.display name',
  'serial_number', 'Ci', 'assigned_to email', 'warranty_expiration', 'install_status', 'stockroom',
  'Location', 'Department', 'Comments', 'Po-number', 'Vendor', 'Lease-I’d', 'Managed by', 'Company',
  'Model', 'Sys-updated by', 'U-asset consolidate',
]

const VALUES = [
  'HW-1001', 'Laptop', 'EMP-77', 'Asha Rao', 'ThinkPad T14 Gen 5', 'SN-1001', 'CI-1001',
  'asha.rao@brillo.test', '2028-03-31', 'In Stock', 'BLR-Stock', 'Bengaluru', 'Engineering',
  'Primary development laptop', 'PO-9001', 'Lenovo', 'LEASE-55', 'Ravi Kumar', 'Brillio', 'ThinkPad T14',
  'sync-user', 'U-ASSET-1',
]

function workbook(rows, sheetName = 'Hardware') {
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), sheetName)
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' })
}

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
    body: JSON.stringify({ email: 'hardware-qa@brillo.test', password: 'HardwareQaPass1' }),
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
      JWT_SECRET: 'hardware-module-qa-secret',
      BOOTSTRAP_ADMIN_EMAIL: 'hardware-qa@brillo.test',
      BOOTSTRAP_ADMIN_PASSWORD: 'HardwareQaPass1',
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

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brillo-hardware-module-'))
  dbPath = path.join(dataDir, 'hardware-module.db')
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

test('Hardware import maps every requested column and stores only Hardware records', async () => {
  const budgetBefore = db.prepare('SELECT COUNT(*) AS total FROM assessments').get().total
  const softwareBefore = db.prepare('SELECT COUNT(*) AS total FROM software_assets').get().total
  const file = workbook([HEADERS, VALUES])

  const preview = await upload('/api/hardware/import/preview', file, 'hardware.xlsx', { module: 'hardware' })
  assert.equal(preview.response.status, 200, JSON.stringify(preview.data))
  assert.equal(preview.data.mappedColumns.length, 22)
  assert.equal(preview.data.conflicts.length, 0)
  assert.equal(preview.data.summary.ready, 1)
  assert.equal(preview.data.conflicts.length, 0)

  const committed = await upload('/api/hardware/import/commit', file, 'hardware.xlsx', { module: 'hardware' })
  assert.equal(committed.response.status, 200, JSON.stringify(committed.data))
  assert.equal(committed.data.summary.imported, 1)

  const stored = db.prepare('SELECT * FROM hardware_assets WHERE asset_id = ?').get('HW-1001')
  assert.ok(stored)
  assert.equal(stored.category, 'Laptop')
  assert.equal(stored.assigned_employee_number, 'EMP-77')
  assert.equal(stored.employee, 'Asha Rao')
  assert.equal(stored.model_display_name, 'ThinkPad T14 Gen 5')
  assert.equal(stored.serial, 'SN-1001')
  assert.equal(stored.ci, 'CI-1001')
  assert.equal(stored.assigned_email, 'asha.rao@brillo.test')
  assert.equal(stored.warranty_end, '2028-03-31')
  assert.equal(stored.asset_status, 'In Stock')
  assert.equal(stored.stockroom, 'BLR-Stock')
  assert.equal(stored.location, 'Bengaluru')
  assert.equal(stored.department, 'Engineering')
  assert.equal(stored.notes, 'Primary development laptop')
  assert.equal(stored.po_number, 'PO-9001')
  assert.equal(stored.vendor, 'Lenovo')
  assert.equal(stored.lease_id, 'LEASE-55')
  assert.equal(stored.managed_by, 'Ravi Kumar')
  assert.equal(stored.company, 'Brillio')
  assert.equal(stored.model, 'ThinkPad T14')
  assert.equal(stored.sys_updated_by, 'sync-user')
  assert.equal(stored.u_asset_consolidate, 'U-ASSET-1')

  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM assessments').get().total, budgetBefore)
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM software_assets').get().total, softwareBefore)

  const listed = await request('/api/hardware?search=HW-1001')
  assert.equal(listed.data.total, 1)
  assert.equal(listed.data.items[0].assignedNumber, 'EMP-77')
  assert.equal(listed.data.items[0].poNumber, 'PO-9001')

  const budgetList = await request('/api/assessments?pageSize=5')
  assert.equal(budgetList.data.total, budgetBefore)
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM software_assets').get().total, softwareBefore)
  assert.equal(db.prepare("SELECT COUNT(*) AS total FROM assessments WHERE asset_id = 'HW-1001'").get().total, 0)
  assert.equal(db.prepare("SELECT COUNT(*) AS total FROM software_assets WHERE name = 'HW-1001'").get().total, 0)
})

test('Alternative headers map to the same fields and a conflict keeps every column visible', async () => {
  const headers = ['asset_tag', 'serial_number', 'department comments', 'Comments', 'po_number', 'Po-number', 'vendor', 'lease_id', 'managed_by', 'company', 'model']
  const file = workbook([headers, ['HW-2002', 'SN-2002', 'Second line comment', '', 'PO-ALT', '', 'Dell', 'LEASE-ALT', 'Meera', 'Brillio', 'Latitude 7450']])
  const preview = await upload('/api/hardware/import/preview', file, 'alt.xlsx', { module: 'hardware' })
  assert.equal(preview.response.status, 200, JSON.stringify(preview.data))
  const conflictFields = preview.data.conflicts.map((conflict) => conflict.field)
  assert.ok(conflictFields.includes('comments'))
  assert.ok(conflictFields.includes('poNumber'))
  assert.equal(preview.data.rows[0].values.comments, 'Second line comment')
  assert.equal(preview.data.rows[0].values.poNumber, 'PO-ALT')
  assert.equal(preview.data.rows[0].values.vendor, 'Dell')

  const committed = await upload('/api/hardware/import/commit', file, 'alt.xlsx', { module: 'hardware' })
  assert.equal(committed.response.status, 200, JSON.stringify(committed.data))
  const stored = db.prepare('SELECT * FROM hardware_assets WHERE asset_id = ?').get('HW-2002')
  assert.equal(stored.notes, 'Second line comment')
  assert.equal(stored.po_number, 'PO-ALT')
  assert.equal(stored.lease_id, 'LEASE-ALT')
  assert.equal(stored.model, 'Latitude 7450')
  // Both source columns are preserved in the raw row, so no data is lost.
  const raw = JSON.parse(stored.raw_row)
  assert.deepEqual(raw.cells.slice(2, 7), ['Second line comment', '', 'PO-ALT', '', 'Dell'])
})

test('Re-uploading the same file creates no duplicates, and a changed value updates in place', async () => {
  const file = workbook([HEADERS, VALUES])
  const preview = await upload('/api/hardware/import/preview', file, 'hardware.xlsx', { module: 'hardware' })
  assert.equal(preview.response.status, 200)
  assert.equal(preview.data.summary.duplicates, 1)
  assert.equal(preview.data.summary.ready, 0)

  const skipped = await upload('/api/hardware/import/commit', file, 'hardware.xlsx', { module: 'hardware' })
  assert.equal(skipped.response.status, 422)

  const changed = [...VALUES]
  changed[11] = 'Mumbai'
  const updatedFile = workbook([HEADERS, changed])
  const changedPreview = await upload('/api/hardware/import/preview', updatedFile, 'hardware-updated.xlsx', { module: 'hardware' })
  assert.equal(changedPreview.data.summary.update, 1)
  const committed = await upload('/api/hardware/import/commit', updatedFile, 'hardware-updated.xlsx', { module: 'hardware' })
  assert.equal(committed.response.status, 200, JSON.stringify(committed.data))
  assert.equal(committed.data.summary.imported, 0)
  assert.equal(committed.data.summary.updated, 1)
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM hardware_assets WHERE asset_id = ?').get('HW-1001').total, 1)
  assert.equal(db.prepare('SELECT location FROM hardware_assets WHERE asset_id = ?').get('HW-1001').location, 'Mumbai')
})

test('Hardware edits and deletes never touch Budget or SAM, and deletion is restorable', async () => {
  const budgetBefore = db.prepare('SELECT COUNT(*) AS total FROM assessments').get().total
  const softwareBefore = db.prepare('SELECT COUNT(*) AS total FROM software_assets').get().total
  const hardware = db.prepare('SELECT id FROM hardware_assets WHERE asset_id = ?').get('HW-1001')

  const edited = await request(`/api/hardware/${hardware.id}`, { method: 'PATCH', body: { department: 'Finance' } })
  assert.equal(edited.response.status, 200)
  assert.equal(edited.data.item.department, 'Finance')
  assert.equal(edited.data.item.assignedTo, 'Asha Rao')
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM assessments').get().total, budgetBefore)
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM software_assets').get().total, softwareBefore)

  const created = await request('/api/hardware', {
    method: 'POST',
    body: { assetTag: 'HW-DELETE-1', modelCategory: 'Monitor', serialNumber: 'SN-DEL-1', assignedTo: 'Test User' },
  })
  assert.equal(created.response.status, 201, JSON.stringify(created.data))
  const id = created.data.item.id

  const deleted = await request(`/api/hardware/${id}`, { method: 'DELETE' })
  assert.equal(deleted.response.status, 200)
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM hardware_assets WHERE id = ?').get(id).total, 0)
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM assessments').get().total, budgetBefore)
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM software_assets').get().total, softwareBefore)

  const bin = await request('/api/recycle-bin?module=hardware')
  assert.equal(bin.data.items.length, 1)
  const restored = await request(`/api/recycle-bin/${bin.data.items[0].id}/restore`, { method: 'POST', body: {} })
  assert.equal(restored.response.status, 200)
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM hardware_assets WHERE id = ?').get(id).total, 1)
})

test('Excel and PDF exports contain Hardware columns and only Hardware records', async () => {
  const full = await download('/api/hardware/export?scope=all&format=xlsx')
  assert.equal(full.response.status, 200)
  assert.equal(full.response.headers.get('content-type'), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  const rows = XLSX.utils.sheet_to_json(XLSX.read(full.buffer, { type: 'buffer' }).Sheets.Hardware, { header: 1, defval: '' })
  assert.equal(rows[0].length, 22)
  assert.equal(rows[0][0], 'Asset Tag')
  assert.equal(rows[0][1], 'Model Category')
  assert.equal(rows[0][21], 'U-Asset Consolidate')
  const tagIndex = rows[0].indexOf('Asset Tag')
  const serialIndex = rows[0].indexOf('Serial Number')
  const tags = rows.slice(1).map((row) => row[tagIndex])
  assert.ok(tags.includes('HW-1001'))
  assert.ok(!tags.some((tag) => String(tag).startsWith('AST-')), 'Budget records must not appear')
  assert.ok(!serialIndex || rows.slice(1).every((row) => !String(row[serialIndex]).startsWith('QA-SW')))

  const filtered = await download('/api/hardware/export?scope=filtered&format=xlsx&search=HW-2002')
  const filteredRows = XLSX.utils.sheet_to_json(XLSX.read(filtered.buffer, { type: 'buffer' }).Sheets.Hardware, { header: 1, defval: '' })
  assert.equal(filteredRows.length, 2)
  assert.equal(filteredRows[1][tagIndex], 'HW-2002')
  assert.equal(filtered.response.headers.get('x-record-count'), '1')

  const hardware = db.prepare("SELECT id FROM hardware_assets WHERE asset_id = 'HW-2002'").get()
  const selected = await download(`/api/hardware/export?scope=selection&format=xlsx&ids=${hardware.id}`)
  const selectedRows = XLSX.utils.sheet_to_json(XLSX.read(selected.buffer, { type: 'buffer' }).Sheets.Hardware, { header: 1, defval: '' })
  assert.equal(selectedRows.length, 2)
  assert.equal(selectedRows[1][tagIndex], 'HW-2002')

  const recordPdf = await download(`/api/hardware/${hardware.id}/pdf`)
  assert.equal(recordPdf.response.status, 200)
  assert.equal(recordPdf.response.headers.get('content-type'), 'application/pdf')
  assert.equal(recordPdf.buffer.subarray(0, 5).toString(), '%PDF-')

  const reportPdf = await download('/api/hardware/export?scope=all&format=pdf')
  assert.equal(reportPdf.response.status, 200)
  assert.equal(reportPdf.buffer.subarray(0, 5).toString(), '%PDF-')
})

test('Budget and SAM imports stay in their own modules after Hardware data exists', async () => {
  const hardwareBefore = db.prepare('SELECT COUNT(*) AS total FROM hardware_assets').get().total
  const budgetBook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(budgetBook, XLSX.utils.aoa_to_sheet([
    ['Department', 'Cost Type', 'Project ID', 'Project Name', 'Vendor Name', 'PO', 'PO Date', 'Total Budget FY'],
    ['Engineering', 'OPEX', 'QA-ISO-BUDGET', 'Isolation budget line', 'QA Vendor', 'PO-ISO-1', '2026-04-15', 50000],
  ]), 'Budget')
  const budgetFile = XLSX.write(budgetBook, { type: 'buffer', bookType: 'xlsx' })
  const budgetImport = await upload('/api/assessments/import/commit', budgetFile, 'budget.xlsx', { module: 'assessments' })
  assert.equal(budgetImport.response.status, 201, JSON.stringify(budgetImport.data))
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM hardware_assets').get().total, hardwareBefore)
  assert.equal(db.prepare("SELECT COUNT(*) AS total FROM assessments WHERE project_id = 'QA-ISO-BUDGET'").get().total, 1)

  const samBook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(samBook, XLSX.utils.aoa_to_sheet([
    ['Software Name', 'Vendor', 'Status', 'Expire Date'],
    ['QA-SW-ISO', 'QA Software Vendor', 'Active', '2029-01-01'],
  ]), 'SAM')
  const samFile = XLSX.write(samBook, { type: 'buffer', bookType: 'xlsx' })
  const samImport = await upload('/api/software/import/commit', samFile, 'sam.xlsx', { module: 'software' })
  assert.equal(samImport.response.status, 200, JSON.stringify(samImport.data))
  assert.equal(db.prepare("SELECT COUNT(*) AS total FROM software_assets WHERE name = 'QA-SW-ISO'").get().total, 1)
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM hardware_assets').get().total, hardwareBefore)
})

test('Hardware records persist after an application restart', async () => {
  const before = db.prepare('SELECT COUNT(*) AS total FROM hardware_assets').get().total
  db.close()
  db = null
  await stopServer()
  startServer()
  await waitForHealth()
  await login()
  db = new DatabaseSync(dbPath)

  const listed = await request('/api/hardware?pageSize=200')
  assert.equal(listed.response.status, 200)
  assert.equal(listed.data.total, before)
  const item = listed.data.items.find((row) => row.assetTag === 'HW-1001')
  assert.ok(item)
  assert.equal(item.leaseId, 'LEASE-55')
  assert.equal(item.uAssetConsolidate, 'U-ASSET-1')
})
