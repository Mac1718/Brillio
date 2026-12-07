import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as XLSX from 'xlsx'

const ROOT = path.resolve(import.meta.dirname, '..')
const PORT = 4191
const BASE = `http://127.0.0.1:${PORT}`
let server, dataDir, cookie

const api = async (pathname, { method='GET', body } = {}) => {
  const headers = cookie ? { Cookie: cookie } : {}
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const r = await fetch(BASE + pathname, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined })
  const text = await r.text()
  let data = null
  try { data = text ? JSON.parse(text) : null } catch { data = text }
  return { status: r.status, data, headers: r.headers }
}

const sessionFrom = (headers) => {
  const list = headers.getSetCookie ? headers.getSetCookie() : [headers.get('set-cookie')].filter(Boolean)
  const pair = list.find((entry) => entry.startsWith('brillo_session='))
  return pair ? pair.split(';')[0] : null
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brillo-export-'))
  server = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: { ...process.env, NODE_ENV: 'development', PORT: String(PORT), DATA_DIR: dataDir, DATABASE_URL: `sqlite:${path.join(dataDir, 'qa.db')}`, JWT_SECRET: 'qa-only-secret', BOOTSTRAP_ADMIN_EMAIL: 'qa-admin@brillo.test', BOOTSTRAP_ADMIN_PASSWORD: 'QaAdminPass1', BOOTSTRAP_ADMIN_NAME: 'QA Admin', LOG_LEVEL: 'error' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stderr = ''
  server.stderr.on('data', (chunk) => { stderr += String(chunk) })
  const deadline = Date.now() + 20000
  for (;;) {
    if (server.exitCode !== null) throw new Error(`Server exited early:\n${stderr}`)
    try { const r = await fetch(`${BASE}/api/health`); if (r.ok) break } catch {}
    if (Date.now() > deadline) throw new Error(`Server did not become healthy:\n${stderr}`)
    await new Promise((r) => setTimeout(r, 150))
  }
  const login = await api('/api/auth/login', { method: 'POST', body: { email: 'qa-admin@brillo.test', password: 'QaAdminPass1' } })
  assert.equal(login.status, 200)
  cookie = sessionFrom(login.headers)
})

after(async () => {
  if (server && server.exitCode === null) {
    server.kill('SIGTERM')
    await new Promise((r) => { server.once('exit', r); setTimeout(r, 3000) })
  }
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true })
})

test('Budget custom column and custom row export', async () => {
  const col = await api('/api/custom-fields', { method: 'POST', body: { module: 'assessments', label: 'QA_Custom_Budget_Column', type: 'text' } })
  assert.equal(col.status, 201)
  const budgetCol = col.data.item
  const r1 = await api('/api/assessments', { method: 'POST', body: { assetId: 'QA-BUD-1', poDate: '2025-04-12', remarks: 'Budget custom row one' } })
  const r2 = await api('/api/assessments', { method: 'POST', body: { assetId: 'QA-BUD-2', poDate: '2025-04-13', remarks: 'Budget custom row two' } })
  assert.equal(r1.status, 201)
  assert.equal(r2.status, 201)
  await api(`/api/assessments/${r1.data.item.id}`, { method: 'PATCH', body: { custom: { [budgetCol.key]: 'BudgetVal1' } } })
  await api(`/api/assessments/${r2.data.item.id}`, { method: 'PATCH', body: { custom: { [budgetCol.key]: 'BudgetVal2' } } })

  const resp = await fetch(BASE + '/api/assessments/source?download=all&format=xlsx', { headers: { Cookie: cookie } })
  assert.equal(resp.status, 200)
  const buf = Buffer.from(await resp.arrayBuffer())
  const wb = XLSX.read(buf, { type: 'buffer' })
  const ws = wb.Sheets['Budget']
  const matrix = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' })
  const headers = matrix[0].map(String)
  assert.ok(headers.includes('QA_Custom_Budget_Column'), 'budget custom header missing')
  const projIdx = headers.indexOf('Project ID')
  const customIdx = headers.indexOf('QA_Custom_Budget_Column')
  const remarksIdx = headers.indexOf('Remarks')
  const row1 = matrix.find((line) => String(line[remarksIdx]) === 'Budget custom row one')
  const row2 = matrix.find((line) => String(line[remarksIdx]) === 'Budget custom row two')
  assert.ok(row1, 'budget row1 missing')
  assert.ok(row2, 'budget row2 missing')
  assert.equal(row1[customIdx], 'BudgetVal1')
  assert.equal(row2[customIdx], 'BudgetVal2')
  assert.equal(headers.filter((h) => h === 'QA_Custom_Budget_Column').length, 1)
})

test('SAM custom column and custom row export', async () => {
  const col = await api('/api/custom-fields', { method: 'POST', body: { module: 'software', label: 'QA_Custom_SAM_Column', type: 'text' } })
  assert.equal(col.status, 201)
  const samCol = col.data.item

  const s1 = await api('/api/software', { method: 'POST', body: { name: 'QA-SAM-1', softwareStatus: 'Active', custom: { [samCol.key]: 'SamVal1' } } })
  const s2 = await api('/api/software', { method: 'POST', body: { name: 'QA-SAM-2', softwareStatus: 'Active', custom: { [samCol.key]: 'SamVal2' } } })
  assert.equal(s1.status, 201)
  assert.equal(s2.status, 201)

  const resp = await fetch(BASE + '/api/software/export?format=xlsx', { headers: { Cookie: cookie } })
  assert.equal(resp.status, 200)
  const buf = Buffer.from(await resp.arrayBuffer())
  const wb = XLSX.read(buf, { type: 'buffer' })
  const ws = wb.Sheets['Software Records']
  const matrix = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' })
  const headers = matrix[0].map(String)
  assert.ok(headers.includes('QA_Custom_SAM_Column'), 'sam custom header missing')
  const nameIdx = headers.indexOf('Software Name')
  const customIdx = headers.indexOf('QA_Custom_SAM_Column')
  const row1 = matrix.find((line) => line[nameIdx] === 'QA-SAM-1')
  const row2 = matrix.find((line) => line[nameIdx] === 'QA-SAM-2')
  assert.ok(row1, 'sam row1 missing')
  assert.ok(row2, 'sam row2 missing')
  assert.equal(row1[customIdx], 'SamVal1')
  assert.equal(row2[customIdx], 'SamVal2')
  assert.equal(headers.filter((h) => h === 'QA_Custom_SAM_Column').length, 1)
  assert.equal(headers.includes('QA_Custom_Budget_Column'), false)
})

test('Budget export excludes SAM custom column', async () => {
  const resp = await fetch(BASE + '/api/assessments/source?download=all&format=xlsx', { headers: { Cookie: cookie } })
  const buf = Buffer.from(await resp.arrayBuffer())
  const wb = XLSX.read(buf, { type: 'buffer' })
  const headers = XLSX.utils.sheet_to_json(wb.Sheets['Budget'], { header: 1, defval: '' })[0].map(String)
  assert.equal(headers.includes('QA_Custom_SAM_Column'), false)
})
