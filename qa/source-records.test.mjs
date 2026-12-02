import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as XLSX from 'xlsx'
import { formatBudgetValue, isMissingValue } from '../src/lib/format.js'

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

async function upload(buffer, filename) {
  const form = new FormData()
  form.append('file', new Blob([buffer]), filename)
  const response = await fetch(`${BASE}/api/assessments/import/commit`, {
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
  assert.equal(formatBudgetValue(false, 'sheet', 'INR'), 'false')
  assert.equal(isMissingValue(0), false)
  assert.equal(isMissingValue(false), false)
  assert.equal(formatBudgetValue(0, 'period', 'INR'), '₹0')
  assert.equal(formatBudgetValue('2026-03-15T00:00:00.000Z', 'sheet', 'INR'), '2026-03-15')
  assert.equal(formatBudgetValue('Active', 'sheet', 'INR'), 'Active')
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
  for (const label of [
    'Department', 'Cost Type', 'Project ID', 'Project Name', 'Category',
    'Memo header/Description', 'BAU', 'Vendor Name', 'Remarks',
    'Cost Q1', 'Cost Q2', 'Cost Q3', 'Cost Q4',
    'Total Budget FY', 'Spend FY', 'Savings', 'Excess',
    'PO', 'PO Date', 'PR', 'PR Date', 'Asset ID', 'Serial Number',
  ]) {
    assert.ok(emptyLabels.includes(label), `Expected supported column without records: ${label}`)
  }

  const headers = [
    'Department', 'Cost Type', 'Project ID', 'Project Name', 'Category',
    'Memo / Description', 'BAU', 'Vendor Name', 'Remarks',
    'Cost Q1', 'Cost Q2', 'Cost Q3', 'Cost Q4',
    'Total Budget FY', 'Spend FY', 'Savings', 'Excess',
    'PO', 'PO Date', 'PR', 'PR Date', 'Budget Notes', 'Unused Budget Column',
  ]
  const buffer = workbook([
    headers,
    ...[
      { Department: 'Finance', 'Cost Type': 'CAPEX', 'Project ID': 'QA-COLSET-1', 'Project Name': 'Budget one', 'PO Date': '2026-03-15' },
      { 'Cost Type': 'OPEX', 'Project ID': 'QA-COLSET-2', 'Project Name': 'Budget two', 'PO Date': '2026-03-16', 'Budget Notes': 'Tail-only value' },
    ].map((row) => headers.map((header) => row[header] ?? '')),
  ])
  const imported = await upload(buffer, 'qa-budget-columns.xlsx')
  assert.equal(imported.response.status, 201)
  assert.equal(imported.data.summary.imported, 2)

  const listed = await request('/api/assessments/source?search=QA-COLSET&page=1&pageSize=5', { cookie: adminCookie })
  assert.equal(listed.response.status, 200)
  assert.equal(listed.data.total, 2)
  const labels = listed.data.columns.map((column) => column.label)
  for (const label of headers) assert.ok(labels.includes(label), `Expected workbook column: ${label}`)

  const notesColumn = listed.data.columns.find((column) => column.label === 'Budget Notes')
  const unusedColumn = listed.data.columns.find((column) => column.label === 'Unused Budget Column')
  const blankRecord = listed.data.items.find((item) => item.projectId === 'QA-COLSET-1')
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
})
