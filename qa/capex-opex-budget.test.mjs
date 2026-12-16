import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import * as XLSX from 'xlsx'

// End-to-end check of the CAPEX and OPEX annual budget deduction.
// The deduction must read the row's Cost type and the FY'26 F period column
// only: never Spend FY, Total budget FY or the Q1-Q4 columns. It also checks
// add/edit/delete, Excel reimport, duplicate upload, blank/zero/invalid/string
// amounts and persistence after an API restart.

const ROOT = path.resolve(import.meta.dirname, '..')
const PORT = 4241
const BASE = `http://127.0.0.1:${PORT}`
const FY = 'FY 2026-27'
const AUTH = { email: 'capex-opex-admin@brillo.test', password: 'CapexOpexPass1' }

let server
let dataDir
let adminCookie

async function request(pathname, { method = 'GET', body, cookie = adminCookie } = {}) {
  const headers = {}
  if (cookie) headers.Cookie = cookie
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const response = await fetch(BASE + pathname, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await response.text()
  let data = null
  try { data = text ? JSON.parse(text) : null } catch { data = text }
  return { response, data }
}

function workbook(rows) {
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), 'Budget')
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' })
}

async function upload(buffer, filename, endpoint = '/api/assessments/import/commit') {
  const form = new FormData()
  form.append('file', new Blob([buffer]), filename)
  form.append('module', 'assessments')
  const response = await fetch(`${BASE}${endpoint}`, { method: 'POST', headers: { Cookie: adminCookie }, body: form })
  return { response, data: await response.json() }
}

async function readBalances() {
  const [all, capex, opex] = await Promise.all([
    request(`/api/budget/summary?financialYear=${encodeURIComponent(FY)}`),
    request(`/api/budget/summary?financialYear=${encodeURIComponent(FY)}&costType=CAPEX`),
    request(`/api/budget/summary?financialYear=${encodeURIComponent(FY)}&costType=OPEX`),
  ])
  return { all: all.data, capex: capex.data, opex: opex.data }
}

async function startServer() {
  server = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'development',
      PORT: String(PORT),
      DATA_DIR: dataDir,
      DATABASE_URL: `sqlite:${path.join(dataDir, 'qa.db')}`,
      JWT_SECRET: 'capex-opex-qa-secret',
      BOOTSTRAP_ADMIN_EMAIL: AUTH.email,
      BOOTSTRAP_ADMIN_PASSWORD: AUTH.password,
      SMTP_HOST: '', SMTP_FROM: '', SMTP_USER: '', SMTP_PASS: '',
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
    } catch { /* wait */ }
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  if (Date.now() >= deadline) throw new Error(`Test API did not become ready:\n${stderr}`)

  const login = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(AUTH),
  })
  assert.equal(login.status, 200)
  const cookies = login.headers.getSetCookie ? login.headers.getSetCookie() : [login.headers.get('set-cookie')]
  const session = cookies.find((value) => value?.startsWith('brillo_session='))
  assert.ok(session)
  adminCookie = session.split(';')[0]
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brillo-capex-opex-'))
  await startServer()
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

const HEADERS = [
  'Department', 'Cost type', 'Project ID', 'Project name', 'PO#', 'PO date',
  'Total budget FY', 'Spend FY', "Q1'26 A", "Q2'26 A", "Q3'26 F", "Q4'26 F", "FY'26 F",
]

// Every row carries different Spend FY and quarter amounts, so the test proves
// only FY'26 F is deducted.
const IMPORT_ROWS = [
  HEADERS,
  ['IT', 'CAPEX', 'CX-1', 'Capex one', 'PO-1', '2026-05-10', 500000, 450000, 310000, 140000, 290000, 140000, 880000],
  ['Finance', 'OPEX', 'OX-1', 'Opex one', 'PO-2', '2026-05-11', 700000, 520000, 270000, 250000, 90000, 120000, 730000],
  // Cost type in a prefix form that still classifies as CAPEX.
  ['IT', 'CAPEX - IT', 'CX-2', 'Capex two', 'PO-3', '2026-06-10', 600000, 300000, 100000, 100000, 100000, 100000, 950000],
  // Cost type spelled out as OPEX.
  ['Operations', 'OPERATING EXPENSE', 'OX-2', 'Opex two', 'PO-4', '2026-06-11', 650000, 400000, 120000, 80000, 80000, 80000, 920000],
  // Zero FY'26 F with a non-zero quarter: nothing may be deducted.
  ['IT', 'CAPEX', 'CX-ZERO', 'Zero capex', 'PO-5', '2026-07-10', 200000, 50000, 100000, 100000, '', '', 0],
  // Blank FY'26 F with Spend FY and quarter values: nothing may be deducted.
  ['Operations', 'OPEX', 'OX-BLANK', 'Blank opex', 'PO-6', '2026-07-11', 300000, 200000, 50000, 50000, '', '', ''],
  // Invalid FY'26 F text: ignored safely, never deducted.
  ['IT', 'CAPEX', 'CX-BAD', 'Invalid capex', 'PO-7', '2026-08-10', 100000, '', 5000, '', '', '', 'not-a-number'],
  // String-formatted amount: parsed safely and deducted.
  ['IT', 'CAPEX', 'CX-STR', 'String capex', 'PO-8', '2026-08-11', 150000, '', '', '', '', '', '₹1,20,000'],
  // Indian comma formatted string: parsed safely and deducted.
  ['Operations', 'OPEX', 'OX-STR', 'String opex', 'PO-9', '2026-08-12', 200000, '', '', '', '', '', '1,16,000'],
]

// Independently calculated FY'26 F sums from IMPORT_ROWS:
// CAPEX: 880000 + 950000 + 0 + 0 + 120000 = 1950000
// OPEX:  730000 + 920000 + 0 + 0 + 116000 = 1766000
const EXPECTED_CAPEX_SPEND = 1950000
const EXPECTED_OPEX_SPEND = 1766000

test('configure CAPEX and OPEX annual budgets independently', async () => {
  const capex = await request('/api/budget/configure', {
    method: 'POST', body: { financialYear: FY, costType: 'CAPEX', initialAmount: 5000000, reason: 'capex plan', ...AUTH },
  })
  assert.equal(capex.response.status, 200, JSON.stringify(capex.data))
  const opex = await request('/api/budget/configure', {
    method: 'POST', body: { financialYear: FY, costType: 'OPEX', initialAmount: 4000000, reason: 'opex plan', ...AUTH },
  })
  assert.equal(opex.response.status, 200, JSON.stringify(opex.data))
})

test("Excel import deducts only FY'26 F by Cost type and never mixes CAPEX and OPEX", async () => {
  const committed = await upload(workbook(IMPORT_ROWS), 'qa-capex-opex-fy26f.xlsx')
  assert.equal(committed.response.status, 201, JSON.stringify(committed.data))
  assert.equal(committed.data.summary.imported, IMPORT_ROWS.length - 1)

  const balances = await readBalances()
  assert.equal(balances.capex.initialAmount, 5000000)
  assert.equal(balances.capex.totalExpenditure, EXPECTED_CAPEX_SPEND)
  assert.equal(balances.capex.availableBudget, 5000000 - EXPECTED_CAPEX_SPEND)
  assert.equal(balances.opex.initialAmount, 4000000)
  assert.equal(balances.opex.totalExpenditure, EXPECTED_OPEX_SPEND)
  assert.equal(balances.opex.availableBudget, 4000000 - EXPECTED_OPEX_SPEND)
  assert.equal(balances.all.initialAmount, 9000000)

  // The financial summary used by dashboards reports the same type split.
  const financial = await request('/api/financial/summary?year=2026')
  const byType = Object.fromEntries(financial.data.byType.map((row) => [row.name, row.spend]))
  assert.equal(byType.CAPEX, EXPECTED_CAPEX_SPEND)
  assert.equal(byType.OPEX, EXPECTED_OPEX_SPEND)
})

test('duplicate Excel import changes nothing', async () => {
  const before = await readBalances()
  const again = await upload(workbook(IMPORT_ROWS), 'qa-capex-opex-fy26f.xlsx')
  assert.equal(again.response.status, 422)
  const afterAttempt = await readBalances()
  assert.deepEqual(afterAttempt.capex, before.capex)
  assert.deepEqual(afterAttempt.opex, before.opex)
})

test("adding a CAPEX record deducts its FY'26 F from CAPEX only", async () => {
  const created = await request('/api/assessments', {
    method: 'POST',
    body: {
      assetId: 'CX-MANUAL', costType: 'CAPEX', poDate: '2026-08-01',
      totalBudgetFy: 100000, spendFy: 999000,
      periods: [
        { kind: 'fy', year: 2026, quarter: '', valueType: 'forecast', amount: 40000 },
        { kind: 'quarter', year: 2026, quarter: 'Q1', valueType: 'actual', amount: 5000 },
      ],
    },
  })
  assert.equal(created.response.status, 201, JSON.stringify(created.data))
  const balances = await readBalances()
  assert.equal(balances.capex.totalExpenditure, EXPECTED_CAPEX_SPEND + 40000)
  assert.equal(balances.capex.availableBudget, 5000000 - EXPECTED_CAPEX_SPEND - 40000)
  assert.equal(balances.opex.totalExpenditure, EXPECTED_OPEX_SPEND)
})

test('editing FY\'26 F or moving Cost type keeps both annual budgets correct', async () => {
  const list = await request('/api/assessments?search=CX-MANUAL')
  const id = list.data.items[0].id
  let edited = await request(`/api/assessments/${id}`, {
    method: 'PATCH',
    body: { periods: [{ kind: 'fy', year: 2026, quarter: '', valueType: 'forecast', amount: 60000 }] },
  })
  assert.equal(edited.response.status, 200, JSON.stringify(edited.data))
  let balances = await readBalances()
  assert.equal(balances.capex.totalExpenditure, EXPECTED_CAPEX_SPEND + 60000)
  assert.equal(balances.opex.totalExpenditure, EXPECTED_OPEX_SPEND)

  // Move the record to OPEX: the amount leaves CAPEX and enters OPEX once.
  edited = await request(`/api/assessments/${id}`, { method: 'PATCH', body: { costType: 'OPEX' } })
  assert.equal(edited.response.status, 200)
  balances = await readBalances()
  assert.equal(balances.capex.totalExpenditure, EXPECTED_CAPEX_SPEND)
  assert.equal(balances.capex.availableBudget, 5000000 - EXPECTED_CAPEX_SPEND)
  assert.equal(balances.opex.totalExpenditure, EXPECTED_OPEX_SPEND + 60000)
  assert.equal(balances.opex.availableBudget, 4000000 - EXPECTED_OPEX_SPEND - 60000)
})

test('management queries follow normalized Cost Type values after edits', async () => {
  const created = await request('/api/assessments', {
    method: 'POST',
    body: { assetId: 'TYPE-NORMALIZATION', costType: 'Other', poDate: '2026-09-01' },
  })
  assert.equal(created.response.status, 201, JSON.stringify(created.data))
  const id = created.data.item.id
  let capex = await request('/api/assessments?costType=CAPEX&search=TYPE-NORMALIZATION')
  let opex = await request('/api/assessments?costType=OPEX&search=TYPE-NORMALIZATION')
  assert.equal(capex.data.items.length, 0)
  assert.equal(opex.data.items.length, 0)

  let edited = await request(`/api/assessments/${id}`, { method: 'PATCH', body: { costType: 'Operating Expense' } })
  assert.equal(edited.response.status, 200)
  opex = await request('/api/assessments?costType=OPEX&search=TYPE-NORMALIZATION')
  assert.equal(opex.data.items.length, 1)
  capex = await request('/api/assessments?costType=CAPEX&search=TYPE-NORMALIZATION')
  assert.equal(capex.data.items.length, 0)

  edited = await request(`/api/assessments/${id}`, { method: 'PATCH', body: { costType: 'CAPEX- spend' } })
  assert.equal(edited.response.status, 200)
  capex = await request('/api/assessments?costType=CAPEX&search=TYPE-NORMALIZATION')
  assert.equal(capex.data.items.length, 1)
  opex = await request('/api/assessments?costType=OPEX&search=TYPE-NORMALIZATION')
  assert.equal(opex.data.items.length, 0)
  await request(`/api/assessments/${id}`, { method: 'DELETE' })
})

test('deleting and restoring a record updates the right annual budget', async () => {
  const list = await request('/api/assessments?search=OX-1')
  const record = list.data.items.find((item) => item.projectId === 'OX-1')
  const deleted = await request(`/api/assessments/${record.id}`, { method: 'DELETE' })
  assert.equal(deleted.response.status, 200)
  let balances = await readBalances()
  assert.equal(balances.opex.totalExpenditure, EXPECTED_OPEX_SPEND + 60000 - 730000)
  assert.equal(balances.capex.totalExpenditure, EXPECTED_CAPEX_SPEND)

  const restored = await request(`/api/recycle-bin/${deleted.data.recycleId}/restore`, { method: 'POST', body: {} })
  assert.equal(restored.response.status, 200)
  balances = await readBalances()
  assert.equal(balances.opex.totalExpenditure, EXPECTED_OPEX_SPEND + 60000)
})

test('edited Excel reimport adjusts by the FY\'26 F difference only', async () => {
  const exported = await fetch(`${BASE}/api/excel/export?scope=all`, { headers: { Cookie: adminCookie } })
  assert.equal(exported.status, 200)
  const book = XLSX.read(Buffer.from(await exported.arrayBuffer()), { type: 'buffer' })
  const rows = XLSX.utils.sheet_to_json(book.Sheets['Consolidated Data'], { header: 1, defval: '' })
  const headerRow = rows.findIndex((row) => row.includes('Record ID'))
  assert.ok(headerRow >= 0)
  const headers = rows[headerRow]
  const idColumn = headers.indexOf('Record ID')
  const fyColumn = headers.indexOf("FY'26 F")
  const projectColumn = headers.indexOf('Project ID')
  assert.ok(idColumn >= 0 && fyColumn >= 0 && projectColumn >= 0)
  const rowIndex = rows.findIndex((row, index) => index > headerRow && row[projectColumn] === 'CX-1')
  assert.ok(rowIndex > headerRow)
  rows[rowIndex][fyColumn] = 980000
  book.Sheets['Consolidated Data'] = XLSX.utils.aoa_to_sheet(rows)
  const edited = XLSX.write(book, { type: 'buffer', bookType: 'xlsx' })

  for (const endpoint of ['/api/excel/preview', '/api/excel/commit']) {
    const form = new FormData()
    form.append('module', 'assessments')
    form.append('file', new Blob([edited]), 'capex-opex-fy26f-edited.xlsx')
    const response = await fetch(`${BASE}${endpoint}`, { method: 'POST', headers: { Cookie: adminCookie }, body: form })
    const data = await response.json()
    assert.equal(response.status, endpoint.endsWith('preview') ? 200 : 201, JSON.stringify(data))
    assert.equal(data.summary.updated, 1)
  }

  // CX-1 moved from 880000 to 980000: CAPEX rises by 100000 only.
  const balances = await readBalances()
  assert.equal(balances.capex.totalExpenditure, EXPECTED_CAPEX_SPEND + 100000)
  assert.equal(balances.capex.availableBudget, 5000000 - EXPECTED_CAPEX_SPEND - 100000)
  assert.equal(balances.opex.totalExpenditure, EXPECTED_OPEX_SPEND + 60000)

  // Uploading the unchanged file again changes nothing.
  const repeat = new FormData()
  repeat.append('module', 'assessments')
  repeat.append('file', new Blob([edited]), 'capex-opex-fy26f-edited.xlsx')
  const repeatResponse = await fetch(`${BASE}/api/excel/commit`, { method: 'POST', headers: { Cookie: adminCookie }, body: repeat })
  assert.equal(repeatResponse.status, 422)
})

test('balances persist after an API restart', async () => {
  const before = await readBalances()
  await new Promise((resolve) => {
    if (!server || server.exitCode !== null) return resolve()
    server.once('exit', resolve)
    server.kill('SIGTERM')
    setTimeout(resolve, 3000)
  })
  await startServer()
  const afterRestart = await readBalances()
  assert.equal(afterRestart.capex.totalExpenditure, before.capex.totalExpenditure)
  assert.equal(afterRestart.capex.availableBudget, before.capex.availableBudget)
  assert.equal(afterRestart.opex.totalExpenditure, before.opex.totalExpenditure)
  assert.equal(afterRestart.opex.availableBudget, before.opex.availableBudget)
})

test('orphan period rows are ignored and clear-data removes them', async () => {
  const dbPath = path.join(dataDir, 'qa.db')
  let db = new DatabaseSync(dbPath)
  const now = new Date().toISOString()
  db.prepare(
    `INSERT INTO assessment_periods (id, record_id, kind, year, quarter, value_type, amount, source, created_at, updated_at)
     VALUES ('orphan-period', 'orphan-record', 'fy', 2026, '', 'forecast', 9999999, 'edit', ?, ?)`,
  ).run(now, now)
  db.close()

  // An orphan FY'26 F row must never change CAPEX or OPEX balances.
  const beforeClear = await readBalances()
  assert.equal(beforeClear.capex.totalExpenditure, EXPECTED_CAPEX_SPEND + 100000)
  assert.equal(beforeClear.opex.totalExpenditure, EXPECTED_OPEX_SPEND + 60000)

  const cleared = await request('/api/admin/clear-data', { method: 'POST', body: { confirm: 'CLEAR' } })
  assert.equal(cleared.response.status, 200, JSON.stringify(cleared.data))

  db = new DatabaseSync(dbPath)
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM assessment_periods').get().n), 0)
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM custom_values').get().n), 0)
  db.close()

  const afterClear = await readBalances()
  assert.equal(afterClear.capex.totalExpenditure, 0)
  assert.equal(afterClear.capex.availableBudget, 5000000)
  assert.equal(afterClear.opex.totalExpenditure, 0)
  assert.equal(afterClear.opex.availableBudget, 4000000)
})

test('the real 30-row Budget workbook deducts its FY\'26 F sums', async () => {
  const buffer = fs.readFileSync(path.join(ROOT, 'qa/fixtures/Brillio_Budget_Test_Data_30_Rows.xlsx'))
  const committed = await upload(buffer, 'Brillio_Budget_Test_Data_30_Rows.xlsx')
  assert.equal(committed.response.status, 201, JSON.stringify(committed.data))
  assert.equal(committed.data.summary.imported, 30)

  const balances = await readBalances()
  assert.equal(balances.capex.totalExpenditure, 12320000)
  assert.equal(balances.opex.totalExpenditure, 13480000)
  assert.equal(balances.capex.availableBudget, 5000000 - 12320000)
  assert.equal(balances.opex.availableBudget, 4000000 - 13480000)
})
