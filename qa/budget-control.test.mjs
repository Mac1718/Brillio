import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as XLSX from 'xlsx'

const ROOT = path.resolve(import.meta.dirname, '..')
const PORT = 4187
const BASE = `http://127.0.0.1:${PORT}`

let server
let dataDir
let adminCookie
let fyKey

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

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brillo-budget-'))
  server = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'development',
      PORT: String(PORT),
      DATA_DIR: dataDir,
      DATABASE_URL: `sqlite:${path.join(dataDir, 'qa.db')}`,
      JWT_SECRET: 'budget-qa-only-secret',
      BOOTSTRAP_ADMIN_EMAIL: 'budget-admin@brillo.test',
      BOOTSTRAP_ADMIN_PASSWORD: 'BudgetAdminPass1',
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
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  if (Date.now() >= deadline) throw new Error(`Test API did not become ready:\n${stderr}`)

  const login = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'budget-admin@brillo.test', password: 'BudgetAdminPass1' }),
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

const FY = 'FY 2026-27'
const AUTH = { email: 'budget-admin@brillo.test', password: 'BudgetAdminPass1' }

test('configure annual budget', async () => {
  const res = await request('/api/budget/configure', { method: 'POST', body: { financialYear: FY, initialAmount: 100000000, reason: 'initial', ...AUTH } })
  assert.equal(res.response.status, 200)
  assert.equal(res.data.summary.availableBudget, 100000000)
  assert.equal(res.data.summary.initialAmount, 100000000)
  const column = await request('/api/custom-fields', { method: 'POST', body: { module: 'assessments', label: 'FY 26', type: 'currency' } })
  assert.equal(column.response.status, 201)
  fyKey = column.data.item.key
})

test('add funds increases available', async () => {
  const res = await request('/api/budget/funds/add', { method: 'POST', body: { financialYear: FY, amount: 20000000, reason: 'extra', ...AUTH } })
  assert.equal(res.response.status, 200)
  assert.equal(res.data.summary.availableBudget, 120000000)
})

test('deduct funds decreases available', async () => {
  const res = await request('/api/budget/funds/deduct', { method: 'POST', body: { financialYear: FY, amount: 5000000, reason: 'cut', ...AUTH } })
  assert.equal(res.response.status, 200)
  assert.equal(res.data.summary.availableBudget, 115000000)
})

test('wrong password rejected', async () => {
  const res = await request('/api/budget/funds/add', { method: 'POST', body: { financialYear: FY, amount: 1000, reason: 'x', email: AUTH.email, password: 'wrong' } })
  assert.equal(res.response.status, 401)
})

test('allocation create reduces available', async () => {
  const rec = await request('/api/assessments', { method: 'POST', body: { totalBudgetFy: 30000000, custom: { [fyKey]: 30000000 }, poDate: '2026-06-15', assetId: 'A1' } })
  assert.equal(rec.response.status, 201)
  const sum = await request(`/api/budget/summary?financialYear=${encodeURIComponent(FY)}`)
  assert.equal(sum.data.availableBudget, 85000000)
  assert.equal(sum.data.totalAllocations, 30000000)
})

test('allocation edit adjusts by difference only', async () => {
  const list = await request('/api/assessments?pageSize=50')
  const rec = list.data.items.find((r) => r.assetId === 'A1')
  await request(`/api/assessments/${rec.id}`, { method: 'PATCH', body: { totalBudgetFy: 40000000, custom: { [fyKey]: 40000000 } } })
  const sum = await request(`/api/budget/summary?financialYear=${encodeURIComponent(FY)}`)
  assert.equal(sum.data.availableBudget, 75000000)
  assert.equal(sum.data.totalAllocations, 40000000)
})

test('edited Budget Excel reimport reconciles FY allocation and Cost Type in place', async () => {
  const exported = await fetch(`${BASE}/api/excel/export?scope=all`, { headers: { Cookie: adminCookie } })
  assert.equal(exported.status, 200)
  const workbook = XLSX.read(Buffer.from(await exported.arrayBuffer()), { type: 'buffer' })
  const sheet = workbook.Sheets['Consolidated Data']
  const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' })
  const headerRow = rows.findIndex((candidate) => candidate.includes('Record ID'))
  assert.ok(headerRow >= 0)
  const headers = rows[headerRow]
  const recordIdColumn = headers.indexOf('Record ID')
  const budgetColumn = headers.indexOf('FY 26')
  const costTypeColumn = headers.indexOf('Cost Type')
  assert.ok(recordIdColumn >= 0 && budgetColumn >= 0 && costTypeColumn >= 0)
  const row = rows.findIndex((candidate, index) => index > headerRow && candidate[recordIdColumn])
  assert.ok(row > headerRow)
  rows[row][budgetColumn] = 50000000
  rows[row][costTypeColumn] = 'CAPEX'
  workbook.Sheets['Consolidated Data'] = XLSX.utils.aoa_to_sheet(rows)
  const file = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' })
  const form = new FormData()
  form.append('module', 'assessments')
  form.append('file', new Blob([file]), 'budget-edited.xlsx')
  const previewResponse = await fetch(`${BASE}/api/excel/preview`, { method: 'POST', headers: { Cookie: adminCookie }, body: form })
  assert.equal(previewResponse.status, 200)
  const preview = await previewResponse.json()
  assert.equal(preview.summary.updated, 1)
  const commitForm = new FormData()
  commitForm.append('module', 'assessments')
  commitForm.append('file', new Blob([file]), 'budget-edited.xlsx')
  const committedResponse = await fetch(`${BASE}/api/excel/commit`, { method: 'POST', headers: { Cookie: adminCookie }, body: commitForm })
  assert.equal(committedResponse.status, 201)
  const committed = await committedResponse.json()
  assert.equal(committed.summary.updated, 1)
  const summary = await request(`/api/budget/summary?financialYear=${encodeURIComponent(FY)}`)
  assert.equal(summary.data.totalAllocations, 50000000)
  assert.equal(summary.data.availableBudget, 65000000)
  const capex = await request('/api/assessments?costType=CAPEX&pageSize=50')
  const opex = await request('/api/assessments?costType=OPEX&pageSize=50')
  assert.equal(capex.data.items.filter((item) => item.assetId === 'A1').length, 1)
  assert.equal(opex.data.items.filter((item) => item.assetId === 'A1').length, 0)
  const ledger = await request(`/api/budget/transactions?financialYear=${encodeURIComponent(FY)}&type=allocation`)
  assert.ok(ledger.data.items.some((item) => item.source === 'Excel Reimport' && item.difference === 10000000))
  const priorLedgerCount = ledger.data.items.length
  const repeatForm = new FormData()
  repeatForm.append('module', 'assessments')
  repeatForm.append('file', new Blob([file]), 'budget-edited.xlsx')
  const repeat = await fetch(`${BASE}/api/excel/commit`, { method: 'POST', headers: { Cookie: adminCookie }, body: repeatForm })
  assert.equal(repeat.status, 422, 'an unchanged reupload does not apply another allocation')
  const afterRepeat = await request(`/api/budget/summary?financialYear=${encodeURIComponent(FY)}`)
  assert.equal(afterRepeat.data.totalAllocations, 50000000)
  const ledgerAfterRepeat = await request(`/api/budget/transactions?financialYear=${encodeURIComponent(FY)}&type=allocation`)
  assert.equal(ledgerAfterRepeat.data.items.length, priorLedgerCount)
})

test('allocation delete restores amount', async () => {
  const list = await request('/api/assessments?pageSize=50')
  const rec = list.data.items.find((r) => r.assetId === 'A1')
  const deleted = await request(`/api/assessments/${rec.id}`, { method: 'DELETE' })
  assert.equal(deleted.response.status, 200)
  const sum = await request(`/api/budget/summary?financialYear=${encodeURIComponent(FY)}`)
  assert.equal(sum.data.availableBudget, 115000000)
  assert.equal(sum.data.totalAllocations, 0)
  const restored = await request(`/api/recycle-bin/${deleted.data.recycleId}/restore`, { method: 'POST', body: {} })
  assert.equal(restored.response.status, 200)
  const afterRestore = await request(`/api/budget/summary?financialYear=${encodeURIComponent(FY)}`)
  assert.equal(afterRestore.data.availableBudget, 65000000)
  const ledger = await request(`/api/budget/transactions?financialYear=${encodeURIComponent(FY)}&type=allocation`)
  assert.ok(ledger.data.items.some((item) => /restore/i.test(String(item.source || item.reason)) && Number(item.difference) > 0))
})

test('audit history and export', async () => {
  const tx = await request(`/api/budget/transactions?financialYear=${encodeURIComponent(FY)}`)
  assert.ok(tx.data.items.length >= 4)
  const exp = await fetch(`${BASE}/api/budget/export?financialYear=${encodeURIComponent(FY)}`, { headers: { Cookie: adminCookie } })
  assert.equal(exp.status, 200)
})

test('manager notification recorded when manager exists', async () => {
  // create a manager
  await request('/api/users', { method: 'POST', body: { email: 'mgr@brillo.test', password: 'ManagerPass1', role: 'manager' } })
  // reconfigure to trigger notification
  const res = await request('/api/budget/configure', { method: 'POST', body: { financialYear: FY, initialAmount: 100000000, reason: 'reconfig', ...AUTH } })
  assert.equal(res.response.status, 200)
  assert.ok(res.data.notifications.skipped >= 0 || res.data.notifications.sent >= 0)
  const notifs = await request(`/api/budget/notifications?transactionId=${res.data.transactionId}`)
  assert.ok(notifs.data.items.length >= 1)
  assert.equal(notifs.data.items[0].recipient_email, 'mgr@brillo.test')
})

test('budget adjustments, allocations and Cost Type persist across API restart', async () => {
  await new Promise((resolve) => {
    if (!server || server.exitCode !== null) return resolve()
    server.once('exit', resolve)
    server.kill('SIGTERM')
    setTimeout(resolve, 3000)
  })
  server = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'development',
      PORT: String(PORT),
      DATA_DIR: dataDir,
      DATABASE_URL: `sqlite:${path.join(dataDir, 'qa.db')}`,
      JWT_SECRET: 'budget-qa-only-secret',
      BOOTSTRAP_ADMIN_EMAIL: 'budget-admin@brillo.test',
      BOOTSTRAP_ADMIN_PASSWORD: 'BudgetAdminPass1',
      LOG_LEVEL: 'error',
      SMTP_HOST: '', SMTP_FROM: '', SMTP_USER: '', SMTP_PASS: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stderr = ''
  server.stderr.on('data', (chunk) => { stderr += String(chunk) })
  const deadline = Date.now() + 20000
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`Restarted API exited early:\n${stderr}`)
    try {
      const response = await fetch(`${BASE}/api/health`)
      if (response.ok) break
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  assert.ok(Date.now() < deadline, `Restarted API did not become ready:\n${stderr}`)
  const login = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'budget-admin@brillo.test', password: 'BudgetAdminPass1' }),
  })
  assert.equal(login.status, 200)
  const cookies = login.headers.getSetCookie ? login.headers.getSetCookie() : [login.headers.get('set-cookie')]
  adminCookie = cookies.find((value) => value?.startsWith('brillo_session='))?.split(';')[0]
  assert.ok(adminCookie)
  const summary = await request(`/api/budget/summary?financialYear=${encodeURIComponent(FY)}`)
  assert.equal(summary.data.availableBudget, 65000000)
  assert.equal(summary.data.totalAllocations, 50000000)
  const transactions = await request(`/api/budget/transactions?financialYear=${encodeURIComponent(FY)}`)
  assert.ok(transactions.data.items.some((item) => item.type === 'addition' && item.amount === 20000000))
  assert.ok(transactions.data.items.some((item) => item.type === 'deduction' && item.amount === -5000000))
  const capex = await request('/api/assessments?costType=CAPEX&pageSize=50')
  assert.equal(capex.data.items.filter((item) => item.assetId === 'A1').length, 1)
})
