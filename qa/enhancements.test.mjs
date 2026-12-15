/**
 * Enhancement suite: quarterly finance, CAPEX/OPEX, custom columns, the Excel
 * export → edit → reimport round-trip and the audit trail.
 *
 * Like qa/api.test.mjs it starts the real server on a throwaway SQLite
 * database, so it runs the same middleware, SQL and validators as production
 * without touching the application's own data.
 *
 *   node --test qa/enhancements.test.mjs
 */
import { before, after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as XLSX from 'xlsx'

const ROOT = path.resolve(import.meta.dirname, '..')
const PORT = 4179
const BASE = `http://127.0.0.1:${PORT}`

let server
let dataDir
let cookie
let fy25Key

async function call(pathname, { method = 'GET', body } = {}) {
  const headers = {}
  if (cookie) headers.Cookie = cookie
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const response = await fetch(BASE + pathname, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const set = response.headers.getSetCookie ? response.headers.getSetCookie() : []
  const session = set.find((entry) => entry.startsWith('brillo_session='))
  if (session) cookie = session.split(';')[0]
  const type = response.headers.get('content-type') || ''
  if (type.includes('spreadsheet')) return { status: response.status, buffer: Buffer.from(await response.arrayBuffer()) }
  const text = await response.text()
  return { status: response.status, data: text ? JSON.parse(text) : null }
}

async function upload(pathname, buffer, filename) {
  const form = new FormData()
  form.append('file', new Blob([buffer]), filename)
  if (pathname.startsWith('/api/assessments/import/')) form.append('module', 'assessments')
  const response = await fetch(BASE + pathname, { method: 'POST', headers: { Cookie: cookie }, body: form })
  const text = await response.text()
  return { status: response.status, data: text ? JSON.parse(text) : null }
}

const create = (payload) => call('/api/assessments', { method: 'POST', body: payload })

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brillo-enh-'))
  server = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'development',
      PORT: String(PORT),
      DATA_DIR: dataDir,
      DATABASE_URL: `sqlite:${path.join(dataDir, 'qa.db')}`,
      JWT_SECRET: 'qa-only-secret-for-enhancements',
      BOOTSTRAP_ADMIN_EMAIL: 'enh-admin@brillo.test',
      BOOTSTRAP_ADMIN_PASSWORD: 'EnhAdminPass1',
      BOOTSTRAP_ADMIN_NAME: 'Enhancement Admin',
      LOG_LEVEL: 'error',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  server.stderr.on('data', (chunk) => process.stderr.write(`[server] ${chunk}`))

  const deadline = Date.now() + 30000
  for (;;) {
    try {
      const response = await fetch(`${BASE}/api/health`)
      if (response.ok) break
    } catch {
      /* not listening yet */
    }
    if (Date.now() > deadline) throw new Error('Server did not become ready')
    await new Promise((resolve) => setTimeout(resolve, 150))
  }

  const login = await call('/api/auth/login', { method: 'POST', body: { email: 'enh-admin@brillo.test', password: 'EnhAdminPass1' } })
  assert.equal(login.status, 200)
  const column = await call('/api/custom-fields', { method: 'POST', body: { label: 'FY 25', type: 'currency' } })
  assert.equal(column.status, 201)
  fy25Key = column.data.item.key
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

describe('quarterly financial summary', () => {
  let capex
  let opex
  let unclassified

  test('creates records classified by PO Date', async () => {
    capex = await create({
      assetId: 'A-100', name: 'Laptop fleet', department: 'IT', costType: 'CAPEX',
      projectId: 'P-1', projectName: 'Refresh', memo: 'Capital', poDate: '2025-02-10',
      periods: [{ kind: 'quarter', year: 2025, quarter: 'Q1', valueType: 'actual', amount: 100000 }],
      totalBudgetFy: 500000, custom: { [fy25Key]: 400000 }, savings: 20000, vendorName: 'Acme Ltd',
    })
    opex = await create({
      assetId: 'A-200', name: 'Licences', department: 'Finance', costType: 'opex',
      projectId: 'P-2', memo: 'Operating', poDate: '2025-05-05',
      periods: [{ kind: 'quarter', year: 2025, quarter: 'Q2', valueType: 'actual', amount: 200000 }],
      totalBudgetFy: 300000, custom: { [fy25Key]: 250000 }, vendorName: 'Acme Ltd',
    })
    unclassified = await create({
      serial: 'SN-300', name: 'Switch', department: 'IT', costType: '',
      projectId: 'P-3', memo: 'Needs classification', poDate: '2025-08-08',
      totalBudgetFy: 100000, custom: { [fy25Key]: 50000 },
    })
    assert.equal(capex.status, 201)
    assert.equal(opex.status, 201)
    assert.equal(unclassified.status, 201)
  })

  test('rejects a PO Date that cannot be classified', async () => {
    const result = await create({ assetId: 'A-400', poDate: 'not-a-date', costType: 'CAPEX' })
    assert.equal(result.status, 422)
  })

  test('whole-year totals come from the records', async () => {
    const { status, data } = await call('/api/financial/summary?year=2025')
    assert.equal(status, 200)
    assert.equal(data.summary.records, 3)
    assert.equal(data.summary.budget, 900000)
    assert.equal(data.summary.spend, 700000)
    assert.equal(data.summary.remaining, 200000)
    assert.equal(data.summary.utilization, 77.8)
  })

  test('a quarter and cost type narrow the same calculation', async () => {
    const { data } = await call('/api/financial/summary?year=2025&quarter=Q2&type=OPEX')
    assert.equal(data.summary.records, 1)
    assert.equal(data.summary.budget, 300000)
    assert.equal(data.summary.spend, 250000)
    assert.equal(data.summary.cost, 200000)
    assert.equal(data.byDepartment[0].name, 'Finance')
  })

  test('CAPEX, OPEX and unclassified stay separate', async () => {
    const { data } = await call('/api/financial/summary?year=2025')
    const byName = Object.fromEntries(data.byType.map((row) => [row.name, row.budget]))
    assert.deepEqual(byName, { CAPEX: 500000, OPEX: 300000, UNCLASSIFIED: 100000 })
  })

  test('record filters normalise cost type case', async () => {
    const capexList = await call('/api/assessments?costType=CAPEX')
    const opexList = await call('/api/assessments?costType=OPEX')
    const unclassifiedList = await call('/api/assessments?costType=UNCLASSIFIED')
    assert.equal(capexList.data.total, 1)
    assert.equal(opexList.data.total, 1)
    assert.equal(unclassifiedList.data.total, 1)
  })
})

describe('custom columns', () => {
  let column

  test('a dropdown column requires options', async () => {
    const result = await call('/api/custom-fields', { method: 'POST', body: { label: 'Bad', type: 'dropdown' } })
    assert.equal(result.status, 422)
  })

  test('creates a typed column with a safe key', async () => {
    const result = await call('/api/custom-fields', { method: 'POST', body: { label: 'Budget Owner', type: 'text' } })
    assert.equal(result.status, 201)
    assert.equal(result.data.item.key, 'cf_budget_owner')
    column = result.data.item
  })

  test('stores and reads the value on a record', async () => {
    const list = await call('/api/assessments?search=A-100')
    const id = list.data.items[0].id
    const patched = await call(`/api/assessments/${id}`, { method: 'PATCH', body: { custom: { [column.key]: 'Ravi' } } })
    assert.equal(patched.status, 200)
    assert.equal(patched.data.item.custom[column.key], 'Ravi')
    const detail = await call(`/api/assessments/${id}`)
    assert.equal(detail.data.item.custom[column.key], 'Ravi')
  })

  test('rejects an unknown custom key', async () => {
    const list = await call('/api/assessments?search=A-100')
    const id = list.data.items[0].id
    const result = await call(`/api/assessments/${id}`, { method: 'PATCH', body: { custom: { cf_missing: 'x' } } })
    assert.equal(result.status, 422)
  })
})

describe('Excel export and reimport', () => {
  let exported
  let workbookHeaders
  let recordId

  test('exports the workbook with the required sheets and custom columns', async () => {
    const list = await call('/api/assessments?search=A-100')
    recordId = list.data.items[0].id
    const response = await call('/api/excel/export?scope=all')
    assert.equal(response.status, 200)
    exported = XLSX.read(response.buffer, { type: 'buffer' })
    for (const name of ['Consolidated Data', 'CAPEX', 'OPEX', 'Summary', 'Read me']) {
      assert.ok(exported.SheetNames.includes(name), `missing sheet ${name}`)
    }
    workbookHeaders = XLSX.utils.sheet_to_json(exported.Sheets['Consolidated Data'], { header: 1, defval: '' })[0]
    assert.equal(workbookHeaders[0], 'Department')
    assert.ok(workbookHeaders.includes('Record ID'))
    assert.ok(workbookHeaders.includes('Budget Owner'))
    assert.equal(workbookHeaders.some((label) => /^Cost Q[1-4]$/.test(String(label))), false)
    assert.equal(workbookHeaders.filter((label) => label === "Q1'25 A").length, 1)
    assert.equal(workbookHeaders.filter((label) => label === "Q2'25 A").length, 1)
  })

  test('an edited workbook previews only the changed fields, then commits', async () => {
    const matrix = XLSX.utils.sheet_to_json(exported.Sheets['Consolidated Data'], { header: 1, raw: true, defval: '' })
    const header = matrix[0].map(String)
    const col = (label) => header.indexOf(label)
    const row = matrix.findIndex((line) => line[col('Record ID')] === recordId)
    matrix[row][col('Remarks')] = 'Updated through Excel'
    matrix[row][col('Total Budget FY')] = 510000

    const newRow = new Array(header.length).fill('')
    newRow[col('Asset ID')] = 'A-999'
    newRow[col('Cost Type')] = 'OPEX'
    newRow[col('PO Date')] = '2025-11-02'
    newRow[col('Total Budget FY')] = 50000
    newRow[col('Department')] = 'Operations'
    matrix.push(newRow)

    const book = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(matrix), 'Consolidated Data')
    const buffer = XLSX.write(book, { type: 'buffer', bookType: 'xlsx' })

    const preview = await upload('/api/excel/preview', buffer, 'roundtrip.xlsx')
    assert.equal(preview.status, 200)
    assert.equal(preview.data.summary.updated, 1)
    assert.equal(preview.data.summary.created, 1)
    const updateRow = preview.data.rows.find((line) => line.action === 'update')
    assert.deepEqual(
      updateRow.changes.map((change) => change.label).sort(),
      ['Remarks', 'Total Budget FY'],
    )

    const commit = await upload('/api/excel/commit', buffer, 'roundtrip.xlsx')
    assert.equal(commit.status, 201)
    assert.equal(commit.data.summary.updated, 1)
    assert.equal(commit.data.summary.created, 1)

    const updated = await call(`/api/assessments/${recordId}`)
    assert.equal(updated.data.item.remarks, 'Updated through Excel')
    assert.equal(Number(updated.data.item.totalBudgetFy), 510000)
    const inserted = await call('/api/assessments?search=A-999')
    assert.equal(inserted.data.total, 1)
  })

  test('re-importing the same workbook changes nothing', async () => {
    const response = await call('/api/excel/export?scope=all')
    const book = XLSX.read(response.buffer, { type: 'buffer' })
    const buffer = XLSX.write(book, { type: 'buffer', bookType: 'xlsx' })
    const preview = await upload('/api/excel/preview', buffer, 'same.xlsx')
    assert.equal(preview.status, 200)
    assert.equal(preview.data.summary.updated, 0)
    assert.equal(preview.data.summary.created, 0)
  })
})

describe('audit trail', () => {
  test('records the create, the manual edit and the imported change', async () => {
    const { status, data } = await call('/api/audit?limit=100')
    assert.equal(status, 200)
    const actions = data.items.map((item) => item.action)
    for (const action of ['create', 'update', 'excel-update', 'excel-create', 'column-create']) {
      assert.ok(actions.includes(action), `missing audit action ${action}`)
    }
    const imported = data.items.find((item) => item.action === 'excel-update')
    const remarks = imported.changes.find((change) => change.label === 'Remarks')
    assert.equal(remarks.from, null)
    assert.equal(remarks.to, 'Updated through Excel')
  })

  test('rejects unauthenticated reads', async () => {
    const saved = cookie
    cookie = ''
    const result = await call('/api/audit')
    cookie = saved
    assert.equal(result.status, 401)
  })
})
