import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as XLSX from 'xlsx'

// End-to-end check of the approved Budget structure and the Annual Budget
// Control Center: import, allocation deduction, a difference-only edit,
// re-import, deletion, a second financial year, Excel/PDF export and isolation
// from SAM and Hardware. Every test uses its own temporary database.

const ROOT = path.resolve(import.meta.dirname, '..')
const PORT = 4237
const BASE = `http://127.0.0.1:${PORT}`

const APPROVED = [
  'Department', 'Cost Type', 'Project ID', 'Project Name', 'Employee ID / GL', 'Category',
  'Memo Header', 'Description', 'BAU', 'Vendor Name', 'Location', 'Remarks',
  'PO #', 'PO Date', 'PR #', 'PR Date', 'Total Budget FY', 'FY 26', 'Savings', 'Excess',
  "Q1'26 A", "Q2'26 A", "Q3'26 F", "Q4'26 F",
]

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
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = text
  }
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

const money = (value) => Math.round(Number(value) * 100) / 100

const FY26_ROWS = [
  APPROVED,
  ['Finance', 'CAPEX', 'FY26-A', 'Project A', 'E-1', 'Laptop', 'Memo A', 'Desc A', 'Yes', 'Vendor A', 'Pune', 'Approved', 'PO-A', '2026-05-10', 'PR-A', '2026-04-01', 20000000, 5000000, 100000, 0, 100, 200, 300, 400],
  ['Finance', 'OPEX', 'FY26-B', 'Project B', 'E-2', 'Monitor', 'Memo B', 'Desc B', 'No', 'Vendor B', 'Pune', '', 'PO-B', '2026-06-11', 'PR-B', '2026-05-02', 10000000, 2000000, 0, 0, '', '', '', ''],
  ['Operations', 'OPEX', 'FY26-C', 'Project C', 'E-3', 'Server', 'Memo C', 'Desc C', 'No', 'Vendor C', 'Mumbai', '', 'PO-C', '2026-07-12', 'PR-C', '2026-06-03', 15000000, 3000000, 0, 0, '', '', '', ''],
]

const FY27_ROWS = [
  APPROVED.map((header) => header === 'FY 26' ? 'FY 27' : header),
  ['Finance', 'CAPEX', 'FY27-A', 'Project A next year', 'E-9', 'Laptop', 'Memo FY27', '', 'No', 'Vendor A', 'Pune', '', 'PO-FY27', '2027-05-10', 'PR-FY27', '2027-04-01', 7000000, 1000000, 0, 0, '', '', '', ''],
]

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brillo-budget-columns-'))
  server = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'development',
      PORT: String(PORT),
      DATA_DIR: dataDir,
      DATABASE_URL: `sqlite:${path.join(dataDir, 'qa.db')}`,
      JWT_SECRET: 'budget-columns-qa-secret',
      BOOTSTRAP_ADMIN_EMAIL: 'budget-columns-admin@brillo.test',
      BOOTSTRAP_ADMIN_PASSWORD: 'BudgetColumnsPass1',
      LOG_LEVEL: 'error',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  let stderr = ''
  server.stderr.on('data', (chunk) => { stderr += String(chunk) })
  const deadline = Date.now() + 25000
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

  const login = await request('/api/auth/login', {
    method: 'POST',
    body: { email: 'budget-columns-admin@brillo.test', password: 'BudgetColumnsPass1' },
    cookie: null,
  })
  assert.equal(login.response.status, 200)
  const setCookies = login.response.headers.getSetCookie
    ? login.response.headers.getSetCookie()
    : [login.response.headers.get('set-cookie')].filter(Boolean)
  const session = setCookies.find((value) => value.startsWith('brillo_session='))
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

const configure = (financialYear, initialAmount) => request('/api/budget/configure', {
  method: 'POST',
  body: {
    financialYear,
    initialAmount,
    reason: 'QA annual plan',
    email: 'budget-columns-admin@brillo.test',
    password: 'BudgetColumnsPass1',
  },
})

const summaryOf = async (financialYear) => (await request(`/api/budget/summary?financialYear=${encodeURIComponent(financialYear)}`)).data
const createFyColumn = async (label) => {
  const result = await request('/api/custom-fields', { method: 'POST', body: { module: 'assessments', label, type: 'currency' } })
  assert.equal(result.response.status, 201, JSON.stringify(result.data))
  return result.data.item
}

test('FY 2026-27 import fills the approved columns and deducts the dynamic FY column', async () => {
  const configured = await configure('FY 2026-27', 100000000)
  assert.equal(configured.response.status, 200, JSON.stringify(configured.data))
  assert.equal(configured.data.summary.totalAllocations, 0)
  await createFyColumn('FY 26')

  const buffer = workbook(FY26_ROWS)
  const preview = await upload(buffer, 'qa-fy26.xlsx', '/api/assessments/import/preview')
  assert.equal(preview.response.status, 200)
  // Every approved header is recognised: none lands in the "extra columns" list.
  for (const header of APPROVED.filter((header) => header !== 'FY 26')) {
    assert.equal(preview.data.extraColumns.includes(header), false, `${header} should map to a Budget field`)
  }
  assert.equal(preview.data.summary.valid, 3)

  const committed = await upload(buffer, 'qa-fy26.xlsx')
  assert.equal(committed.response.status, 201, JSON.stringify(committed.data))
  assert.equal(committed.data.summary.imported, 3)

  const source = await request('/api/assessments/source?pageSize=200')
  assert.equal(source.response.status, 200)
  assert.deepEqual(source.data.columns.filter((column) => APPROVED.includes(column.label)).map((column) => column.label), APPROVED)
  const recordA = source.data.items.find((item) => item.projectId === 'FY26-A')
  assert.ok(recordA)
  const valueOf = (label) => {
    const column = source.data.columns.find((entry) => entry.label === label)
    return recordA.values[column.key]
  }
  assert.equal(valueOf('Memo Header'), 'Memo A')
  assert.equal(valueOf('Description'), 'Desc A')
  assert.equal(valueOf('Employee ID / GL'), 'E-1')
  assert.equal(valueOf('Total Budget FY'), 20000000)
  assert.equal(valueOf("Q1'26 A"), 100)
  assert.equal(valueOf("Q2'26 A"), 200)
  assert.equal(valueOf("Q3'26 F"), 300)
  assert.equal(valueOf("Q4'26 F"), 400)

  const summary = await summaryOf('FY 2026-27')
  assert.equal(summary.initialAmount, 100000000)
  // Allocation is the sum of Total Budget FY only, never the quarters.
  assert.equal(summary.totalAllocations, 10000000)
  assert.equal(summary.availableBudget, 90000000)
  assert.equal(summary.utilizationPercent, 10)
})

test('editing Total Budget FY does not alter the dynamic FY deduction', async () => {
  const source = await request('/api/assessments/source?pageSize=200')
  const recordA = source.data.items.find((item) => item.projectId === 'FY26-A')

  const before = await summaryOf('FY 2026-27')
  const ledgerBefore = (await request('/api/budget/transactions?financialYear=FY%202026-27&type=allocation')).data.items.length

  const edited = await request(`/api/assessments/${recordA.id}`, {
    method: 'PATCH',
    body: { totalBudgetFy: 25000000 },
  })
  assert.equal(edited.response.status, 200, JSON.stringify(edited.data))
  assert.equal(edited.data.item.totalBudgetFy, 25000000)

  const afterEdit = await summaryOf('FY 2026-27')
  // 2 crore became 2.5 crore: 50 lakh more is deducted, not 2.5 crore again.
  assert.equal(afterEdit.totalAllocations, before.totalAllocations)
  assert.equal(afterEdit.totalAllocations, 10000000)
  assert.equal(afterEdit.availableBudget, 90000000)

  const ledger = (await request('/api/budget/transactions?financialYear=FY%202026-27&type=allocation')).data.items
  assert.equal(ledger.length, ledgerBefore)
})

test('uploading the same file again deducts nothing twice', async () => {
  const buffer = workbook(FY26_ROWS)
  const preview = await upload(buffer, 'qa-fy26.xlsx', '/api/assessments/import/preview')
  assert.equal(preview.response.status, 200)
  assert.equal(preview.data.summary.valid, 0)
  assert.equal(preview.data.summary.duplicates, 3)

  const before = await summaryOf('FY 2026-27')
  const ledgerBefore = (await request('/api/budget/transactions?financialYear=FY%202026-27&type=allocation')).data.items.length
  const commit = await upload(buffer, 'qa-fy26.xlsx')
  assert.equal(commit.response.status, 422)

  const afterAttempt = await summaryOf('FY 2026-27')
  assert.equal(afterAttempt.totalAllocations, before.totalAllocations)
  const ledgerAfter = (await request('/api/budget/transactions?financialYear=FY%202026-27&type=allocation')).data.items.length
  assert.equal(ledgerAfter, ledgerBefore)
  const listed = await request('/api/assessments/source?pageSize=200')
  assert.equal(listed.data.total, 3)
})

test('deleting a record restores its allocation', async () => {
  const before = await summaryOf('FY 2026-27')
  const source = await request('/api/assessments/source?pageSize=200')
  const recordB = source.data.items.find((item) => item.projectId === 'FY26-B')

  const deleted = await request(`/api/assessments/${recordB.id}`, { method: 'DELETE' })
  assert.equal(deleted.response.status, 200, JSON.stringify(deleted.data))

  const afterDelete = await summaryOf('FY 2026-27')
  assert.equal(afterDelete.totalAllocations, before.totalAllocations - 2000000)
  assert.equal(afterDelete.totalAllocations, 8000000)
  assert.equal(afterDelete.availableBudget, 92000000)

  const ledger = (await request('/api/budget/transactions?financialYear=FY%202026-27&type=allocation')).data.items
  assert.equal(money(ledger[0].difference), -2000000)
  assert.equal(money(ledger[0].previous_value), 2000000)
  assert.equal(money(ledger[0].new_value), 0)
})

test('a second financial year keeps its own allocation and budget', async () => {
  const fy26Before = await summaryOf('FY 2026-27')
  const configured = await configure('FY 2027-28', 20000000)
  assert.equal(configured.response.status, 200, JSON.stringify(configured.data))
  await createFyColumn('FY 27')

  const committed = await upload(workbook(FY27_ROWS), 'qa-fy27.xlsx')
  assert.equal(committed.response.status, 201, JSON.stringify(committed.data))
  assert.equal(committed.data.summary.imported, 1)

  const fy27 = await summaryOf('FY 2027-28')
  assert.equal(fy27.initialAmount, 20000000)
  assert.equal(fy27.totalAllocations, 1000000)
  assert.equal(fy27.availableBudget, 19000000)

  const fy26After = await summaryOf('FY 2026-27')
  assert.equal(fy26After.totalAllocations, fy26Before.totalAllocations)
  assert.equal(fy26After.initialAmount, fy26Before.initialAmount)

  const years = (await request('/api/budget/years')).data.items
  assert.ok(years.includes('FY 2026-27'))
  assert.ok(years.includes('FY 2027-28'))
})

test('Excel and PDF exports use the approved columns', async () => {
  const before = await summaryOf('FY 2026-27')

  const excel = await download('/api/assessments/source?download=all&format=xlsx')
  assert.equal(excel.response.status, 200)
  const book = XLSX.read(excel.buffer, { type: 'buffer' })
  const rows = XLSX.utils.sheet_to_json(book.Sheets.Budget, { header: 1, defval: '' })
  const headers = rows[0].map((cell) => String(cell).trim())
  assert.deepEqual(headers.filter((header) => APPROVED.includes(header) && header !== 'FY 26'), APPROVED.filter((header) => header !== 'FY 26'))
  for (const removed of ['Cost - Q1', 'Cost - Q2', 'Cost - Q3', 'Cost - Q4', 'Total of Q1-Q4', 'Difference of Total Budget vs Spend', 'Excess of Total Budget vs Spend']) {
    assert.equal(headers.includes(removed), false, `Unexpected column in the export: ${removed}`)
  }
  const exportA = rows.find((row) => row[headers.indexOf('Project ID')] === 'FY26-A')
  assert.equal(exportA[headers.indexOf('Total Budget FY')], 25000000)
  assert.equal(exportA[headers.indexOf("Q1'26 A")], 100)
  assert.equal(exportA[headers.indexOf("Q4'26 F")], 400)
  assert.equal(exportA[headers.indexOf('Employee ID / GL')], 'E-1')

  const pdf = await download('/api/assessments/source?download=all&format=pdf')
  assert.equal(pdf.response.status, 200)
  assert.match(pdf.response.headers.get('content-type'), /application\/pdf/)
  assert.equal(pdf.buffer.subarray(0, 5).toString(), '%PDF-')

  // Exporting never changes the financial position.
  const after = await summaryOf('FY 2026-27')
  assert.equal(after.totalAllocations, before.totalAllocations)
})

test('Budget records stay out of SAM and Hardware', async () => {
  const sam = await request('/api/software?search=FY26-A')
  assert.equal(sam.response.status, 200)
  assert.equal((sam.data.items || []).length, 0)
  const hardware = await request('/api/hardware?search=FY26-A')
  assert.equal(hardware.response.status, 200)
  assert.equal((hardware.data.items || []).length, 0)
})
