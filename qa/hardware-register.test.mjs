import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { DatabaseSync } from 'node:sqlite'

const require = createRequire(import.meta.url)
const XLSX = require('xlsx')
const ROOT = path.resolve(import.meta.dirname, '..')
const PORT = 4203
const BASE = `http://127.0.0.1:${PORT}`
let server
let dataDir
let db
let cookie

async function request(pathname, { method = 'GET', body } = {}) {
  const response = await fetch(`${BASE}${pathname}`, {
    method,
    headers: { Cookie: cookie, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await response.text()
  return { response, data: text ? JSON.parse(text) : null }
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brillo-hardware-'))
  const dbPath = path.join(dataDir, 'hardware.db')
  server = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'development',
      PORT: String(PORT),
      DATA_DIR: dataDir,
      DATABASE_URL: `sqlite:${dbPath}`,
      JWT_SECRET: 'hardware-qa-only-secret',
      BOOTSTRAP_ADMIN_EMAIL: 'hardware-admin@brillo.test',
      BOOTSTRAP_ADMIN_PASSWORD: 'HardwarePass1',
      LOG_LEVEL: 'error',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stderr = ''
  server.stderr.on('data', (chunk) => { stderr += String(chunk) })
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`Test API exited early:\n${stderr}`)
    try { if ((await fetch(`${BASE}/api/health`)).ok) break } catch {}
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  const login = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'hardware-admin@brillo.test', password: 'HardwarePass1' }),
  })
  assert.equal(login.status, 200)
  const cookies = login.headers.getSetCookie ? login.headers.getSetCookie() : [login.headers.get('set-cookie')]
  cookie = cookies.find((value) => value?.startsWith('brillo_session='))?.split(';')[0]
  assert.ok(cookie)
  db = new DatabaseSync(dbPath)
})

after(async () => {
  if (db) { try { db.close() } catch {} }
  if (server && server.exitCode === null) {
    await new Promise((resolve) => {
      server.once('exit', resolve)
      server.kill('SIGTERM')
      setTimeout(resolve, 3000)
    })
  }
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true })
})

test('manual hardware records are stored in their own register and can be viewed and edited', async () => {
  const budgetBefore = db.prepare('SELECT COUNT(*) AS total FROM assessments').get().total
  const created = await request('/api/hardware', {
    method: 'POST',
    body: { assetId: 'HW-MANUAL-1', name: 'QA Laptop', category: 'Laptop', serial: 'QA-SN-1', quantity: 1 },
  })
  assert.equal(created.response.status, 201)
  const id = created.data.item.id
  const count = db.prepare('SELECT COUNT(*) AS total FROM hardware_assets').get().total
  assert.equal(count, 1)
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM assessments').get().total, budgetBefore)

  const listed = await request('/api/hardware')
  assert.equal(listed.data.total, 1)
  assert.equal(listed.data.items[0].name, 'QA Laptop')
  const viewed = await request(`/api/hardware/${id}`)
  assert.equal(viewed.data.item.serial, 'QA-SN-1')
  const edited = await request(`/api/hardware/${id}`, { method: 'PATCH', body: { location: 'Chennai' } })
  assert.equal(edited.response.status, 200)
  assert.equal(edited.data.item.location, 'Chennai')
  assert.equal(edited.data.item.name, 'QA Laptop')
})

test('Hardware Excel import keeps existing spreadsheet entry support in the Hardware register', async () => {
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
    ['Asset ID', 'Asset Name', 'Category', 'Serial Number', 'Manufacturer', 'Location', 'Warranty Expiry'],
    ['HW-EXCEL-1', 'QA Monitor', 'Monitor', 'QA-MON-1', 'Example', 'Bengaluru', '2030-01-01'],
  ]), 'Hardware')
  const form = new FormData()
  form.append('file', new Blob([XLSX.write(book, { type: 'buffer', bookType: 'xlsx' })]), 'hardware.xlsx')
  const response = await fetch(`${BASE}/api/hardware/import`, { method: 'POST', headers: { Cookie: cookie }, body: form })
  const result = await response.json()
  assert.equal(response.status, 201, JSON.stringify(result))
  assert.equal(result.imported, 1)
  const listed = await request('/api/hardware')
  assert.equal(listed.data.total, 2)
  const imported = listed.data.items.find((item) => item.assetId === 'HW-EXCEL-1')
  assert.equal(imported.name, 'QA Monitor')
  assert.equal(imported.location, 'Bengaluru')
})
