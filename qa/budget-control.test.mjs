import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..')
const PORT = 4187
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
  const rec = await request('/api/assessments', { method: 'POST', body: { totalBudgetFy: 30000000, poDate: '2026-06-15', assetId: 'A1' } })
  assert.equal(rec.response.status, 201)
  const sum = await request(`/api/budget/summary?financialYear=${encodeURIComponent(FY)}`)
  assert.equal(sum.data.availableBudget, 85000000)
  assert.equal(sum.data.totalAllocations, 30000000)
})

test('allocation edit adjusts by difference only', async () => {
  const list = await request('/api/assessments?pageSize=50')
  const rec = list.data.items.find((r) => r.assetId === 'A1')
  await request(`/api/assessments/${rec.id}`, { method: 'PATCH', body: { totalBudgetFy: 40000000 } })
  const sum = await request(`/api/budget/summary?financialYear=${encodeURIComponent(FY)}`)
  assert.equal(sum.data.availableBudget, 75000000)
  assert.equal(sum.data.totalAllocations, 40000000)
})

test('allocation delete restores amount', async () => {
  const list = await request('/api/assessments?pageSize=50')
  const rec = list.data.items.find((r) => r.assetId === 'A1')
  await request(`/api/assessments/${rec.id}`, { method: 'DELETE' })
  const sum = await request(`/api/budget/summary?financialYear=${encodeURIComponent(FY)}`)
  assert.equal(sum.data.availableBudget, 115000000)
  assert.equal(sum.data.totalAllocations, 0)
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