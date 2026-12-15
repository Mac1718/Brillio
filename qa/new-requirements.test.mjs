import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as XLSX from 'xlsx'

const ROOT = path.resolve(import.meta.dirname, '..')
const PORT = 4217
const BASE = `http://127.0.0.1:${PORT}`
let server
let dataDir
let dbPath
let adminCookie
let engineerCookie

async function request(pathname, { method = 'GET', body, cookie = adminCookie } = {}) {
  const response = await fetch(`${BASE}${pathname}`, {
    method,
    headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await response.text()
  let data = null
  try { data = text ? JSON.parse(text) : null } catch { data = text }
  return { response, data }
}

async function login(email, password) {
  const response = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  })
  assert.equal(response.status, 200)
  const cookies = response.headers.getSetCookie ? response.headers.getSetCookie() : [response.headers.get('set-cookie')]
  return cookies.find((value) => value?.startsWith('brillo_session='))?.split(';')[0]
}

function startServer() {
  server = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env, NODE_ENV: 'development', PORT: String(PORT), DATA_DIR: dataDir,
      DATABASE_URL: `sqlite:${dbPath}`, JWT_SECRET: 'new-requirements-qa-secret',
      BOOTSTRAP_ADMIN_EMAIL: 'new-req-admin@brillo.test', BOOTSTRAP_ADMIN_PASSWORD: 'NewReqAdminPass1',
      SMTP_HOST: '', SMTP_FROM: '', SMTP_USER: '', SMTP_PASS: '', LOG_LEVEL: 'error',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

async function waitForHealth() {
  const deadline = Date.now() + 20000
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error('Isolated QA server exited early')
    try { if ((await fetch(`${BASE}/api/health`)).ok) return } catch {}
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  throw new Error('Isolated QA server did not become healthy')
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
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brillo-new-requirements-'))
  dbPath = path.join(dataDir, 'qa.db')
  startServer()
  await waitForHealth()
  adminCookie = await login('new-req-admin@brillo.test', 'NewReqAdminPass1')
  const created = await request('/api/users', {
    method: 'POST', body: { name: 'Hardware Engineer', email: 'engineer@brillo.test', password: 'EngineerPass1', confirmPassword: 'EngineerPass1', role: 'engineer' },
  })
  assert.equal(created.response.status, 201, JSON.stringify(created.data))
  engineerCookie = await login('engineer@brillo.test', 'EngineerPass1')
})

after(async () => {
  await stopServer()
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true })
})

test('Engineer has Hardware-only API access and can manage Hardware records and columns', async () => {
  const hardware = await request('/api/hardware', { cookie: engineerCookie })
  assert.equal(hardware.response.status, 200)
  const importBook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(importBook, XLSX.utils.aoa_to_sheet([
    ['Asset Tag', 'Model Category', 'Serial Number', 'Model'],
    ['ENG-IMPORT-1', 'Laptop', 'ENG-IMPORT-SN-1', 'Imported Engineer Laptop'],
  ]), 'Hardware')
  const importForm = new FormData()
  importForm.append('module', 'hardware')
  importForm.append('file', new Blob([XLSX.write(importBook, { type: 'buffer', bookType: 'xlsx' })]), 'engineer-hardware.xlsx')
  const imported = await fetch(`${BASE}/api/hardware/import/commit`, { method: 'POST', headers: { Cookie: engineerCookie }, body: importForm })
  assert.equal(imported.status, 200, await imported.text())
  const created = await request('/api/hardware', {
    method: 'POST', cookie: engineerCookie,
    body: { assetTag: 'ENG-QA-1', serialNumber: 'ENG-SN-1', modelCategory: 'Laptop', modelDisplayName: 'QA Laptop', quantity: 1 },
  })
  assert.equal(created.response.status, 201, JSON.stringify(created.data))
  const changed = await request(`/api/hardware/${created.data.item.id}`, {
    method: 'PATCH', cookie: engineerCookie, body: { location: 'Bengaluru' },
  })
  assert.equal(changed.response.status, 200)
  assert.equal(changed.data.item.location, 'Bengaluru')
  const exported = await fetch(`${BASE}/api/hardware/export?format=xlsx&scope=all`, { headers: { Cookie: engineerCookie } })
  assert.equal(exported.status, 200)
  const custom = await request('/api/custom-fields', {
    method: 'POST', cookie: engineerCookie,
    body: { module: 'hardware', label: 'Engineer QA column', type: 'text' },
  })
  assert.equal(custom.response.status, 201, JSON.stringify(custom.data))
  const forbiddenModule = await request('/api/custom-fields?module=assessments', { cookie: engineerCookie })
  assert.equal(forbiddenModule.response.status, 403)

  for (const endpoint of [
    '/api/assessments', '/api/budget/summary?financialYear=FY%202026-27', '/api/software',
    '/api/vendors', '/api/financial/summary?year=2026', '/api/analytics', '/api/recycle-bin',
    '/api/users', '/api/dataset', '/api/excel/export?scope=all',
  ]) {
    const denied = await request(endpoint, { cookie: engineerCookie })
    assert.equal(denied.response.status, 403, `${endpoint} should be forbidden, got ${denied.response.status}`)
    assert.match(denied.data.error, /Engineer/i)
  }
  const forbiddenBudgetColumn = await request('/api/custom-fields', {
    method: 'POST', cookie: engineerCookie, body: { module: 'assessments', label: 'forbidden', type: 'text' },
  })
  assert.equal(forbiddenBudgetColumn.response.status, 403)
  const removed = await request(`/api/hardware/${created.data.item.id}`, { method: 'DELETE', cookie: engineerCookie })
  assert.equal(removed.response.status, 200)
})

test('Admin exchange rate defaults to 82, audits changes, and persists through a server restart', async () => {
  const initial = await request('/api/budget/exchange-rate')
  assert.equal(initial.response.status, 200)
  assert.equal(initial.data.rate, 82)
  for (const rate of [85, 80]) {
    const saved = await request('/api/budget/exchange-rate', { method: 'PUT', body: { rate } })
    assert.equal(saved.response.status, 200)
    assert.equal(saved.data.rate, rate)
  }
  const denied = await request('/api/budget/exchange-rate', { method: 'PUT', cookie: engineerCookie, body: { rate: 90 } })
  assert.equal(denied.response.status, 403)
  const history = await request('/api/budget/exchange-rate/history')
  assert.equal(history.response.status, 200)
  assert.ok(history.data.items.some((item) => Number(item.previous_rate) === 82 && Number(item.new_rate) === 85 && item.updated_by))
  await stopServer()
  startServer()
  await waitForHealth()
  adminCookie = await login('new-req-admin@brillo.test', 'NewReqAdminPass1')
  const afterRestart = await request('/api/budget/exchange-rate')
  assert.equal(afterRestart.data.rate, 80)
})

test('Budget column filters combine, filter numeric and date values, and apply to exports', async () => {
  const rows = [
    { projectId: 'FILTER-A', projectName: 'Alpha', department: 'Engineering', costType: 'CAPEX', vendorName: 'Acme', totalBudgetFy: 600, spendFy: 100, poDate: '2026-03-10' },
    { projectId: 'FILTER-B', projectName: 'Beta', department: 'Engineering', costType: 'OPEX', vendorName: 'Acme', totalBudgetFy: 400, spendFy: 300, poDate: '2026-06-10' },
    { projectId: 'FILTER-C', projectName: 'Gamma', department: 'Finance', costType: 'CAPEX', vendorName: 'Other', totalBudgetFy: 900, spendFy: 500, poDate: '2027-03-10' },
  ]
  const ids = []
  for (const row of rows) {
    const saved = await request('/api/assessments', { method: 'POST', body: row })
    assert.equal(saved.response.status, 201, JSON.stringify(saved.data))
    ids.push(saved.data.item.id)
  }
  const source = await request('/api/assessments/source')
  const key = (label) => source.data.columns.find((column) => column.label === label)?.key
  const filters = {
    [key('Department')]: { operator: 'select', value: 'Engineering' },
    [key('Cost Type')]: { operator: 'select', value: 'CAPEX' },
    [key('Total Budget FY')]: { operator: 'gt', value: '500' },
    [key('PO Date')]: { operator: 'dateBetween', value: '2026-03-01', valueTo: '2026-03-31' },
  }
  assert.ok(Object.keys(filters).every((columnKey) => columnKey && columnKey !== 'undefined'))
  const query = encodeURIComponent(JSON.stringify(filters))
  const filtered = await request(`/api/assessments/source?columnFilters=${query}&pageSize=5`)
  assert.equal(filtered.response.status, 200)
  assert.equal(filtered.data.total, 1)
  assert.equal(filtered.data.items[0].id, ids[0])

  const exported = await fetch(`${BASE}/api/assessments/source?download=all&format=xlsx&columnFilters=${query}`, { headers: { Cookie: adminCookie } })
  assert.equal(exported.status, 200)
  const book = XLSX.read(Buffer.from(await exported.arrayBuffer()), { type: 'buffer' })
  const values = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]])
  assert.equal(values.length, 1)
  assert.equal(values[0]['Project ID'], 'FILTER-A')

  const cleared = await request('/api/assessments/source')
  assert.equal(cleared.data.total >= 3, true)
})

test('CAPEX and OPEX summaries use saved Spend FY and reflect record edits', async () => {
  const readSpend = async () => {
    const { data } = await request('/api/financial/summary?year=2026')
    return Object.fromEntries(data.byType.map((item) => [item.name, item.spend]))
  }
  const baseline = await readSpend()
  const columns = (await request('/api/custom-fields?module=assessments')).data.items
  const fyColumn = columns.find((column) => /^FY\s*26$/i.test(column.label))
    || (await request('/api/custom-fields', { method: 'POST', body: { module: 'assessments', label: 'FY 26', type: 'currency' } })).data.item
  const create = async (projectId, costType, spendFy) => request('/api/assessments', {
    method: 'POST', body: { projectId, projectName: projectId, costType, custom: { [fyColumn.key]: spendFy }, poDate: '2026-08-01', totalBudgetFy: 1000 },
  })
  const capex = await create('SPEND-CAPEX', 'CAPEX', 120)
  const opex = await create('SPEND-OPEX', 'OPEX', 80)
  assert.equal(capex.response.status, 201)
  assert.equal(opex.response.status, 201)
  let totals = await readSpend()
  assert.equal(totals.CAPEX, baseline.CAPEX + 120)
  assert.equal(totals.OPEX, baseline.OPEX + 80)
  await request(`/api/assessments/${capex.data.item.id}`, { method: 'PATCH', body: { costType: 'OPEX', custom: { [fyColumn.key]: 150 } } })
  totals = await readSpend()
  assert.equal(totals.CAPEX, baseline.CAPEX)
  assert.equal(totals.OPEX, baseline.OPEX + 230)
  await request(`/api/assessments/${opex.data.item.id}`, { method: 'DELETE' })
  totals = await readSpend()
  assert.equal(totals.OPEX, baseline.OPEX + 150)
})
