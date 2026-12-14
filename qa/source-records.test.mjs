import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as XLSX from 'xlsx'
import { formatBudgetValue, isMissingValue } from '../src/lib/format.js'
import { BUDGET_SHEET_COLUMNS, resolveBudgetSourceColumn } from '../src/lib/budgetSheetColumns.js'
import { parsePeriodHeader } from '../src/lib/periods.js'

// The 24 approved Budget columns, in the approved order.
const REQUIRED_BUDGET_HEADERS = [
  'Department',
  'Cost Type',
  'Project ID',
  'Project Name',
  'Employee ID / GL',
  'Category',
  'Memo Header',
  'Description',
  'BAU',
  'Vendor Name',
  'Location',
  'Remarks',
  'PO #',
  'PO Date',
  'PR #',
  'PR Date',
  'Total Budget FY',
  'Spend FY',
  'Savings',
  'Excess',
  "Q1'26 A",
  "Q2'26 A",
  "Q3'26 F",
  "Q4'26 F",
]

const ROOT = path.resolve(import.meta.dirname, '..')
const PORT = 4179
const BASE = `http://127.0.0.1:${PORT}`

let server
let dataDir
let adminCookie

async function request(pathname, { method = 'GET', body, cookie, headers = {} } = {}) {
  const options = { method, headers: { ...headers } }
  if (cookie) options.headers.Cookie = cookie
  if (body !== undefined) {
    options.headers['Content-Type'] = 'application/json'
    options.body = JSON.stringify(body)
  }
  const response = await fetch(BASE + pathname, options)
  const text = await response.text()
  let data = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = text
  }
  return { response, data }
}

async function upload(buffer, filename, endpoint = '/api/assessments/import/commit', module) {
  const form = new FormData()
  form.append('file', new Blob([buffer]), filename)
  const targetModule = module || (endpoint.startsWith('/api/software/') ? 'software' : 'assessments')
  form.append('module', targetModule)
  const response = await fetch(`${BASE}${endpoint}`, {
    method: 'POST',
    headers: { Cookie: adminCookie },
    body: form,
  })
  return { response, data: await response.json() }
}

const workbook = (rows) => {
  const sheet = XLSX.utils.aoa_to_sheet(rows)
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, sheet, 'Budget')
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' })
}

test('Budget value formatting uses a hyphen only for missing values', () => {
  for (const value of [null, undefined, '', '  \t ']) {
    assert.equal(isMissingValue(value), true)
    assert.equal(formatBudgetValue(value, 'sheet', 'INR'), '-')
  }

  assert.equal(formatBudgetValue(0, 'sheet', 'INR'), '0')
  assert.equal(formatBudgetValue('0', 'sheet', 'INR'), '0')
  // Yes/No column type: boolean values render as Yes/No, never as raw true/false.
  assert.equal(formatBudgetValue(false, 'sheet', 'INR'), 'No')
  assert.equal(isMissingValue(0), false)
  assert.equal(isMissingValue(false), false)
  assert.equal(formatBudgetValue(0, 'period', 'INR'), '₹0')
  assert.equal(formatBudgetValue('2026-03-15T00:00:00.000Z', 'sheet', 'INR'), '2026-03-15')
  assert.equal(formatBudgetValue('Active', 'sheet', 'INR'), 'Active')
})

test('Budget Sheet has exactly the 24 approved columns in order', () => {
  assert.deepEqual(BUDGET_SHEET_COLUMNS.map((column) => column.label), REQUIRED_BUDGET_HEADERS)
  assert.equal(BUDGET_SHEET_COLUMNS.length, 24)
  const generic = /^(Cost - )?Q[1-4]$/
  assert.equal(BUDGET_SHEET_COLUMNS.some((column) => generic.test(column.label)), false)
  assert.equal(BUDGET_SHEET_COLUMNS.some((column) => /Difference|Total of Q1/i.test(column.label)), false)
  assert.equal(parsePeriodHeader('Total of Q1-Q4'), null)
  assert.deepEqual(
    BUDGET_SHEET_COLUMNS.filter((column) => column.quarter).map((column) => [column.quarter, column.year, column.valueType]),
    [['Q1', 2026, 'actual'], ['Q2', 2026, 'actual'], ['Q3', 2026, 'forecast'], ['Q4', 2026, 'forecast']],
  )
})

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brillo-source-records-'))
  server = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'development',
      PORT: String(PORT),
      DATA_DIR: dataDir,
      DATABASE_URL: `sqlite:${path.join(dataDir, 'qa.db')}`,
      JWT_SECRET: 'source-records-qa-secret',
      BOOTSTRAP_ADMIN_EMAIL: 'source-admin@brillo.test',
      BOOTSTRAP_ADMIN_PASSWORD: 'SourceAdminPass1',
      LOG_LEVEL: 'error',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  let stderr = ''
  server.stderr.on('data', (chunk) => {
    stderr += String(chunk)
  })

  const deadline = Date.now() + 20_000
  for (;;) {
    if (server.exitCode !== null) throw new Error(`Server exited early:\n${stderr}`)
    try {
      const response = await fetch(`${BASE}/api/health`)
      if (response.ok) break
    } catch {
      // Wait until the isolated test server is ready.
    }
    if (Date.now() > deadline) throw new Error(`Server did not become healthy:\n${stderr}`)
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
})

after(async () => {
  if (server && server.exitCode === null) {
    server.kill('SIGTERM')
    await new Promise((resolve) => {
      server.once('exit', resolve)
      setTimeout(resolve, 3000)
    })
  }
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true })
})

test('Budget source table keeps supported and empty columns', async () => {
  const login = await request('/api/auth/login', {
    method: 'POST',
    body: { email: 'source-admin@brillo.test', password: 'SourceAdminPass1' },
  })
  assert.equal(login.response.status, 200)
  const setCookies = login.response.headers.getSetCookie
    ? login.response.headers.getSetCookie()
    : [login.response.headers.get('set-cookie')].filter(Boolean)
  const cookie = setCookies.find((value) => value.startsWith('brillo_session='))
  adminCookie = cookie.split(';')[0]

  const empty = await request('/api/assessments/source', { cookie: adminCookie })
  assert.equal(empty.response.status, 200)
  assert.equal(empty.data.total, 0)
  const emptyLabels = empty.data.columns.map((column) => column.label)
  // The Budget sheet always exposes its supported columns, even before the
  // first record exists, so the sheet and its downloads keep the same shape.
  for (const column of BUDGET_SHEET_COLUMNS) {
    assert.ok(emptyLabels.includes(column.label), `Expected supported Budget column without records: ${column.label}`)
  }
  // Catalogue fields nobody uploaded are never invented as spreadsheet columns.
  for (const invented of ['Asset ID', 'Serial Number', 'Quantity', 'Brand', 'Model', 'Warranty Start', 'Warranty Expiry', 'Storage Capacity', 'RAM', 'Processor', 'Operating System', 'Notes']) {
    assert.equal(emptyLabels.includes(invented), false, `Unexpected automatically generated column: ${invented}`)
  }
  const emptyExport = await fetch(`${BASE}/api/assessments/source?download=all&format=xlsx`, {
    headers: { Cookie: adminCookie },
  })
  assert.equal(emptyExport.status, 200)
  const emptyBook = XLSX.read(Buffer.from(await emptyExport.arrayBuffer()), { type: 'buffer' })
  const emptyRows = XLSX.utils.sheet_to_json(emptyBook.Sheets[emptyBook.SheetNames[0]], { header: 1 })
  assert.deepEqual(emptyRows, [REQUIRED_BUDGET_HEADERS])

  const headers = [...REQUIRED_BUDGET_HEADERS, 'Budget Notes', 'Unused Budget Column']
  const buffer = workbook([
    headers,
    ...[
      {
        Department: 'Finance',
        'Cost Type': 'CAPEX',
        'Project ID': 'QA-COLSET-1',
        'Project Name': 'Budget one',
        'Employee ID / GL': 'E-1001',
        Category: 'Laptop',
        'Memo Header': 'Quarterly budget',
        Description: 'Item description',
        BAU: 'Yes',
        'Vendor Name': 'QA Vendor',
        Location: 'Pune',
        Remarks: 'Approved',
        'PO #': 'PO-1',
        'PO Date': '2026-03-15',
        'PR #': 'PR-1',
        'PR Date': '2026-04-15',
        'Total Budget FY': 0,
        'Spend FY': 25,
        Savings: 5,
        Excess: 15,
        "Q1'26 A": 123.45,
        "Q2'26 A": 10,
        "Q3'26 F": 20,
        "Q4'26 F": 30,
      },
      { 'Cost Type': 'OPEX', 'Project ID': 'QA-COLSET-2', 'Project Name': 'Budget two', 'PO Date': '2026-03-16', 'Budget Notes': 'Tail-only value' },
    ].map((row) => headers.map((header) => row[header] ?? '')),
  ])
  const imported = await upload(buffer, 'qa-budget-columns.xlsx')
  assert.equal(imported.response.status, 201, JSON.stringify(imported.data))
  assert.equal(imported.data.summary.imported, 2)

  const listed = await request('/api/assessments/source?search=QA-COLSET&page=1&pageSize=5', { cookie: adminCookie })
  assert.equal(listed.response.status, 200)
  assert.equal(listed.data.total, 2)
  const labels = listed.data.columns.map((column) => column.label)
  for (const label of headers) assert.ok(labels.includes(label), `Expected workbook column: ${label}`)
  for (const budgetColumn of BUDGET_SHEET_COLUMNS) {
    assert.ok(
      resolveBudgetSourceColumn(listed.data.columns, budgetColumn),
      `Expected a source mapping for ${budgetColumn.label}`,
    )
  }

  const notesColumn = listed.data.columns.find((column) => column.label === 'Budget Notes')
  const unusedColumn = listed.data.columns.find((column) => column.label === 'Unused Budget Column')
  const blankRecord = listed.data.items.find((item) => item.projectId === 'QA-COLSET-1')
  const budgetValue = (key) => {
    const standard = BUDGET_SHEET_COLUMNS.find((column) => column.key === key)
    const source = resolveBudgetSourceColumn(listed.data.columns, standard)
    return blankRecord.values[source.key]
  }
  assert.equal(budgetValue('memo'), 'Quarterly budget')
  assert.equal(budgetValue('description'), 'Item description')
  assert.equal(budgetValue('employeeGl'), 'E-1001')
  assert.equal(budgetValue('vendorName'), 'QA Vendor')
  assert.equal(budgetValue('q1_2026_actual'), 123.45)
  assert.equal(budgetValue('q2_2026_actual'), 10)
  assert.equal(budgetValue('q3_2026_forecast'), 20)
  assert.equal(budgetValue('q4_2026_forecast'), 30)
  assert.equal(blankRecord.values[notesColumn.key], null)
  assert.equal(blankRecord.values[unusedColumn.key], null)
  assert.equal(listed.data.items.find((item) => item.projectId === 'QA-COLSET-2').values[notesColumn.key], 'Tail-only value')

  const sorted = await request(
    `/api/assessments/source?search=QA-COLSET&sort=${encodeURIComponent(notesColumn.key)}&dir=asc&pageSize=5`,
    { cookie: adminCookie },
  )
  assert.equal(sorted.data.total, 2)
  assert.equal(sorted.data.items[0].values[notesColumn.key], 'Tail-only value')

  const exported = await fetch(`${BASE}/api/assessments/export?scope=all`, { headers: { Cookie: adminCookie } })
  assert.equal(exported.status, 200)
  assert.ok((await exported.arrayBuffer()).byteLength > 0)

  for (const format of ['xlsx', 'ods']) {
    const response = await fetch(
      `${BASE}/api/assessments/source?download=all&format=${format}&search=QA-COLSET`,
      { headers: { Cookie: adminCookie } },
    )
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type'), format === 'ods' ? /opendocument\.spreadsheet/ : /spreadsheetml/)
    assert.match(response.headers.get('content-disposition'), new RegExp(`Application_Budget_Data_.*\\.${format}`))
    assert.equal(response.headers.get('x-record-count'), '2')

    const book = XLSX.read(Buffer.from(await response.arrayBuffer()), { type: 'buffer' })
    const rows = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { header: 1, raw: true })
    const exportHeaders = rows[0]
    const first = rows.find((row) => row[exportHeaders.indexOf('Project ID')] === 'QA-COLSET-1')
    assert.deepEqual(exportHeaders.slice(0, REQUIRED_BUDGET_HEADERS.length), REQUIRED_BUDGET_HEADERS)
    // The removed generic cost columns never come back.
    for (const removed of ['Cost - Q1', 'Cost - Q2', 'Cost - Q3', 'Cost - Q4', 'Cost Q1', 'Total of Q1-Q4', 'Difference of Total Budget vs Spend', 'Excess of Total Budget vs Spend', 'Memo Header / Description']) {
      assert.equal(exportHeaders.includes(removed), false, `Unexpected column in the Budget export: ${removed}`)
    }
    assert.equal(first[exportHeaders.indexOf('Memo Header')], 'Quarterly budget')
    assert.equal(first[exportHeaders.indexOf('Description')], 'Item description')
    assert.equal(first[exportHeaders.indexOf('Employee ID / GL')], 'E-1001')
    assert.equal(first[exportHeaders.indexOf("Q1'26 A")], 123.45)
    assert.equal(first[exportHeaders.indexOf("Q2'26 A")], 10)
    assert.equal(first[exportHeaders.indexOf("Q3'26 F")], 20)
    assert.equal(first[exportHeaders.indexOf("Q4'26 F")], 30)
    assert.equal(first[exportHeaders.indexOf('Total Budget FY')], 0)
    assert.equal(first[exportHeaders.indexOf('Spend FY')], 25)
    assert.equal(first[exportHeaders.indexOf('Savings')], 5)
    assert.equal(first[exportHeaders.indexOf('Excess')], 15)
    assert.equal(first[exportHeaders.indexOf('PO Date')], 46096)
    assert.equal(first[exportHeaders.indexOf('PR Date')], 46127)
  }

  const selectedRecord = listed.data.items.find((item) => item.projectId === 'QA-COLSET-1')
  for (const format of ['xlsx', 'ods']) {
    const selectedExport = await fetch(
      `${BASE}/api/assessments/source?download=all&format=${format}&ids=${encodeURIComponent(selectedRecord.id)}`,
      { headers: { Cookie: adminCookie } },
    )
    assert.equal(selectedExport.status, 200)
    assert.equal(selectedExport.headers.get('x-record-count'), '1')
    assert.match(selectedExport.headers.get('content-type'), format === 'ods' ? /opendocument\.spreadsheet/ : /spreadsheetml/)
    const selectedBook = XLSX.read(Buffer.from(await selectedExport.arrayBuffer()), { type: 'buffer' })
    const selectedRows = XLSX.utils.sheet_to_json(selectedBook.Sheets[selectedBook.SheetNames[0]], { header: 1 })
    assert.deepEqual(selectedRows[0].slice(0, REQUIRED_BUDGET_HEADERS.length), REQUIRED_BUDGET_HEADERS)
    assert.equal(selectedRows.length, 2)
    assert.equal(selectedRows[1][REQUIRED_BUDGET_HEADERS.indexOf('Project ID')], 'QA-COLSET-1')
  }

  const pdfResponse = await fetch(
    `${BASE}/api/assessments/source?download=all&format=pdf&search=QA-COLSET`,
    { headers: { Cookie: adminCookie } },
  )
  assert.equal(pdfResponse.status, 200)
  assert.match(pdfResponse.headers.get('content-type'), /application\/pdf/)
  assert.equal(pdfResponse.headers.get('x-record-count'), '2')
  const pdfBuffer = Buffer.from(await pdfResponse.arrayBuffer())
  assert.equal(pdfBuffer.subarray(0, 5).toString(), '%PDF-')
  assert.match(pdfResponse.headers.get('content-disposition'), /Application_Budget_Data_.*\.pdf/)

  const periodColumn = listed.data.columns.find((column) => column.kind === 'period' && column.label === "Q1'26 A")
  assert.ok(periodColumn, 'dynamic quarterly columns are available to Download by Column')
  const multiColumnQuery = new URLSearchParams({
    download: 'column',
    columnKeys: [`budget|department`, periodColumn.key].join(','),
    ids: selectedRecord.id,
  })
  const multiColumnResponse = await fetch(`${BASE}/api/assessments/source?${multiColumnQuery}`, {
    headers: { Cookie: adminCookie },
  })
  assert.equal(multiColumnResponse.status, 200)
  assert.equal(multiColumnResponse.headers.get('x-record-count'), '1')
  const multiColumnBook = XLSX.read(Buffer.from(await multiColumnResponse.arrayBuffer()), { type: 'buffer', cellNF: true })
  const multiColumnSheet = multiColumnBook.Sheets.Budget
  const multiColumnRows = XLSX.utils.sheet_to_json(multiColumnSheet, { header: 1, defval: '' })
  assert.deepEqual(multiColumnRows, [['Department', "Q1'26 A"], ['Finance', 123.45]])
  assert.equal(multiColumnSheet.B2.z, '"₹"#,##0.00')

  const departmentExport = await fetch(
    `${BASE}/api/assessments/source?download=column&columnKey=${encodeURIComponent('budget|department')}&search=QA-COLSET-1`,
    { headers: { Cookie: adminCookie } },
  )
  assert.equal(departmentExport.status, 200)
  const departmentBook = XLSX.read(Buffer.from(await departmentExport.arrayBuffer()), { type: 'buffer' })
  const departmentRows = XLSX.utils.sheet_to_json(departmentBook.Sheets[departmentBook.SheetNames[0]], { header: 1 })
  assert.deepEqual(departmentRows, [['Department'], ['Finance']])

  // A removed generic cost column is no longer a Budget column, so it cannot
  // be downloaded under its old key.
  const removedColumnExport = await fetch(
    `${BASE}/api/assessments/source?download=column&columnKey=${encodeURIComponent('budget|budgetSpendDifference')}&search=QA-COLSET-1`,
    { headers: { Cookie: adminCookie } },
  )
  assert.equal(removedColumnExport.status, 422)

  const missingQuarterExport = await fetch(
    `${BASE}/api/assessments/source?download=column&columnKey=${encodeURIComponent('budget|q3_2026_forecast')}&search=QA-COLSET-2`,
    { headers: { Cookie: adminCookie } },
  )
  assert.equal(missingQuarterExport.status, 200)
  const missingQuarterBook = XLSX.read(Buffer.from(await missingQuarterExport.arrayBuffer()), { type: 'buffer' })
  const missingQuarterRows = XLSX.utils.sheet_to_json(missingQuarterBook.Sheets[missingQuarterBook.SheetNames[0]], { header: 1, defval: '' })
  assert.equal(missingQuarterRows[0][0], "Q3'26 F")
  assert.equal(missingQuarterRows[1]?.[0] ?? '', '')
})

test('Budget and SAM Excel imports remain isolated and reject a mismatched module', async () => {
  const samBuffer = workbook([
    ['Software Name', 'Software Vendor', 'Software Status', 'Purchase Date', 'Expire Date'],
    ['QA-ISOLATION-SAM', 'Isolation Vendor', 'Active', '2026-01-01', '2030-01-01'],
  ])
  const wrongSamContext = await upload(samBuffer, 'qa-sam-wrong-context.xlsx', '/api/software/import/commit', 'assessments')
  assert.equal(wrongSamContext.response.status, 422)
  const samCommit = await upload(samBuffer, 'qa-sam-isolation.xlsx', '/api/software/import/commit', 'software')
  assert.equal(samCommit.response.status, 200, JSON.stringify(samCommit.data))
  assert.equal(samCommit.data.summary.imported, 1)

  const samRows = await request('/api/software?search=QA-ISOLATION-SAM', { cookie: adminCookie })
  const leakedSamBudget = await request('/api/assessments/source?search=QA-ISOLATION-SAM', { cookie: adminCookie })
  assert.equal(samRows.data.summary.total, 1)
  assert.equal(leakedSamBudget.data.total, 0)

  const budgetBuffer = workbook([
    ['Department', 'Cost Type', 'Project ID', 'Project Name'],
    ['Engineering', 'OPEX', 'QA-ISOLATION-BUDGET', 'Budget Isolation'],
  ])
  const wrongBudgetContext = await upload(budgetBuffer, 'qa-budget-wrong-context.xlsx', '/api/assessments/import/commit', 'software')
  assert.equal(wrongBudgetContext.response.status, 422)
  const budgetCommit = await upload(budgetBuffer, 'qa-budget-isolation.xlsx', '/api/assessments/import/commit', 'assessments')
  assert.equal(budgetCommit.response.status, 201, JSON.stringify(budgetCommit.data))
  assert.equal(budgetCommit.data.summary.imported, 1)

  const budgetRows = await request('/api/assessments/source?search=QA-ISOLATION-BUDGET', { cookie: adminCookie })
  const leakedBudgetSam = await request('/api/software?search=QA-ISOLATION-BUDGET', { cookie: adminCookie })
  assert.equal(budgetRows.data.total, 1)
  assert.equal(leakedBudgetSam.data.summary.total, 0)

  const blankManualRecord = await request('/api/assessments', {
    method: 'POST',
    body: {},
    cookie: adminCookie,
  })
  assert.equal(blankManualRecord.response.status, 201, JSON.stringify(blankManualRecord.data))
  const persistedBlank = await request(`/api/assessments/${blankManualRecord.data.item.id}`, { cookie: adminCookie })
  assert.equal(persistedBlank.response.status, 200)
  assert.equal(persistedBlank.data.item.poDate, null)

  const optionalColumn = await request('/api/custom-fields', {
    method: 'POST',
    body: { module: 'assessments', label: 'QA Optional Budget Field', type: 'text', required: true },
    cookie: adminCookie,
  })
  assert.equal(optionalColumn.response.status, 201)
  assert.equal(optionalColumn.data.item.required, false)
})
