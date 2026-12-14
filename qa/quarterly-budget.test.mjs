import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as XLSX from 'xlsx'

const ROOT = path.resolve(import.meta.dirname, '..')
const PORT = 4182
const BASE = `http://127.0.0.1:${PORT}`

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
  return { response, data: await response.json() }
}

function workbook(rows) {
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), 'Budget')
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' })
}

async function upload(buffer, filename, endpoint = '/api/assessments/import/commit') {
  const form = new FormData()
  form.append('file', new Blob([buffer]), filename)
  if (endpoint.startsWith('/api/assessments/import/')) form.append('module', 'assessments')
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

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brillo-quarterly-'))
  server = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'development',
      PORT: String(PORT),
      DATA_DIR: dataDir,
      DATABASE_URL: `sqlite:${path.join(dataDir, 'qa.db')}`,
      JWT_SECRET: 'quarterly-qa-only-secret',
      BOOTSTRAP_ADMIN_EMAIL: 'quarterly-admin@brillo.test',
      BOOTSTRAP_ADMIN_PASSWORD: 'QuarterlyAdminPass1',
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
    } catch {
      // Wait until the isolated test server is ready.
    }
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  if (Date.now() >= deadline) throw new Error(`Test API did not become ready:\n${stderr}`)

  const login = await request('/api/auth/login', {
    method: 'POST',
    body: { email: 'quarterly-admin@brillo.test', password: 'QuarterlyAdminPass1' },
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
  if (dataDir && server?.exitCode !== null) fs.rmSync(dataDir, { recursive: true, force: true })
})

test('quarterly imports stay year-specific through Budget, analytics and exports', async () => {
  const projectId = 'QA-DYNAMIC-PERIODS'
  const headers = [
    'Department', 'Cost Type', 'Project ID', 'Project Name', 'Vendor Name', 'PO', 'PO Date',
    'Q1 26 A', 'Q2 26 A', 'Q2 26 A (2)', 'Q1 27 F', 'Q4 2034 A', 'Q3 26 A', 'Q2 2042 A', 'Q4 26 X',
  ]
  const values = [
    'Engineering', 'OPEX', projectId, 'Dynamic year test', 'QA Quarter Vendor', 'PO-DYN',
    '2025-04-15', 11, 22, 22, 111, 444, '', '', 999,
  ]
  const buffer = workbook([headers, values])
  const preview = await upload(buffer, 'qa-dynamic-periods.xlsx', '/api/assessments/import/preview')
  assert.equal(preview.response.status, 200)
  assert.equal(Object.keys(preview.data.mapping).some((key) => /^costQ[1-4]$/.test(key)), false)
  assert.deepEqual(
    preview.data.periodColumns.map(({ label, year, quarter, valueType }) => [label, year, quarter, valueType]),
    [
      ['Q1 26 A', 2026, 'Q1', 'actual'],
      ['Q2 26 A', 2026, 'Q2', 'actual'],
      ['Q2 26 A (2)', 2026, 'Q2', 'actual'],
      ['Q1 27 F', 2027, 'Q1', 'forecast'],
      ['Q4 2034 A', 2034, 'Q4', 'actual'],
      ['Q3 26 A', 2026, 'Q3', 'actual'],
      ['Q2 2042 A', 2042, 'Q2', 'actual'],
    ],
  )
  assert.equal(preview.data.duplicates.periods.length, 1)
  assert.ok(preview.data.extraColumns.includes('Q4 26 X'))

  const committed = await upload(buffer, 'qa-dynamic-periods.xlsx')
  assert.equal(committed.response.status, 201, JSON.stringify(committed.data))
  assert.equal(committed.data.summary.imported, 1)
  const listing = await request(`/api/assessments?search=${projectId}`)
  assert.equal(listing.data.total, 1)
  const id = listing.data.items[0].id
  const detail = await request(`/api/assessments/${id}`)
  const periods = detail.data.item.periods
  assert.deepEqual(
    periods.map(({ year, quarter, valueType, amount }) => [year, quarter, valueType, amount]),
    [
      [2026, 'Q1', 'actual', 11],
      [2026, 'Q2', 'actual', 22],
      [2027, 'Q1', 'forecast', 111],
      [2034, 'Q4', 'actual', 444],
    ],
  )

  const analytics2026 = await request('/api/analytics?year=2026')
  assert.equal(analytics2026.response.status, 200)
  assert.ok(analytics2026.data.availableYears.includes(2034))
  assert.ok(analytics2026.data.availableYears.includes(2042))
  assert.equal(analytics2026.data.financial.quarters.find((row) => row.name === 'Q1').cost, 11)
  assert.equal(analytics2026.data.financial.quarters.find((row) => row.name === 'Q2').cost, 22)
  assert.equal(analytics2026.data.financial.quarters.find((row) => row.name === 'Q3').cost, 0)
  const analytics2027 = await request('/api/analytics?year=2027')
  assert.equal(analytics2027.data.financial.quarters.find((row) => row.name === 'Q1').forecast, 111)
  const financial2042 = await request('/api/financial/summary?year=2042')
  assert.ok(financial2042.data.availableYears.includes(2042))
  assert.ok(financial2042.data.periodColumns.some((column) => column.label === "Q2'42 A"))

  const source = await request('/api/assessments/source?pageSize=200')
  const dynamicLabels = source.data.columns.filter((column) => column.kind === 'period').map((column) => column.label)
  // The four approved quarters always exist; other years follow their own
  // columns. No generic Cost Q1-Q4 column is created.
  assert.deepEqual(dynamicLabels, [
    "Q1'26 A", "Q2'26 A", "Q3'26 A", "Q3'26 F", "Q4'26 F", "Q1'27 F", "Q4'34 A", "Q2'42 A",
  ])
  assert.equal(dynamicLabels.some((label) => /^Cost Q[1-4]$/.test(label)), false)
  const sourceRecord = source.data.items.find((item) => item.projectId === projectId)
  const q1Column = source.data.columns.find((column) => column.label === "Q1'26 A" && column.kind === 'period')
  const q3Column = source.data.columns.find((column) => column.label === "Q3'26 A" && column.kind === 'period')
  assert.equal(sourceRecord.values[q1Column.key], 11)
  assert.equal(sourceRecord.values[q3Column.key] ?? null, null)

  const budget = await download(`/api/assessments/source?download=all&format=xlsx&ids=${id}`)
  assert.equal(budget.response.status, 200)
  const budgetRows = XLSX.utils.sheet_to_json(XLSX.read(budget.buffer, { type: 'buffer' }).Sheets.Budget, { header: 1, defval: '' })
  const budgetHeaders = budgetRows[0].map((cell) => String(cell).trim())
  assert.equal(budgetRows.length, 2)
  assert.equal(budgetHeaders.includes('Cost - Q1'), false)
  assert.equal(budgetHeaders.includes('Total of Q1-Q4'), false)
  // The approved quarters come first, in their approved order.
  assert.deepEqual(budgetHeaders.slice(0, 24), [
    'Department', 'Cost Type', 'Project ID', 'Project Name', 'Employee ID / GL', 'Category',
    'Memo Header', 'Description', 'BAU', 'Vendor Name', 'Location', 'Remarks',
    'PO #', 'PO Date', 'PR #', 'PR Date', 'Total Budget FY', 'Spend FY', 'Savings', 'Excess',
    "Q1'26 A", "Q2'26 A", "Q3'26 F", "Q4'26 F",
  ])
  for (const label of dynamicLabels) assert.ok(budgetHeaders.includes(label))
  assert.equal(budgetRows[1][budgetHeaders.indexOf("Q1'26 A")], 11)
  assert.equal(budgetRows[1][budgetHeaders.indexOf("Q1'27 F")], 111)

  const full = await download(`/api/excel/export?scope=selection&ids=${id}`)
  assert.equal(full.response.status, 200)
  const fullBook = XLSX.read(full.buffer, { type: 'buffer' })
  const fullHeaders = XLSX.utils.sheet_to_json(fullBook.Sheets['Consolidated Data'], { header: 1, defval: '' })[0]
  assert.equal(fullHeaders.includes('Cost Q1'), false)
  // The consolidated export lists the quarters that carry data; the Budget
  // sheet export above always lists all four approved quarters.
  for (const label of dynamicLabels) {
    const column = source.data.columns.find((entry) => entry.kind === 'period' && entry.label === label)
    if (sourceRecord.values[column.key] == null) continue
    assert.ok(fullHeaders.includes(label), `Missing ${label} in the consolidated export`)
  }
})
