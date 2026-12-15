import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, before, test } from 'node:test'

const ROOT = path.resolve(import.meta.dirname, '..')
const PORT = 4193
const BASE = `http://127.0.0.1:${PORT}`
const DB_FILE_NAME = 'legacy-import-qa.db'
let server
let dataDir
let adminCookie

async function startServer() {
  server = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'development',
      PORT: String(PORT),
      DATA_DIR: dataDir,
      DATABASE_URL: `sqlite:${path.join(dataDir, DB_FILE_NAME)}`,
      JWT_SECRET: 'legacy-import-qa-secret',
      BOOTSTRAP_ADMIN_EMAIL: 'legacy-admin@brillo.test',
      BOOTSTRAP_ADMIN_PASSWORD: 'LegacyAdminPass1',
      SMTP_HOST: '', SMTP_FROM: '', SMTP_USER: '', SMTP_PASS: '',
      LOG_LEVEL: 'error',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stderr = ''
  server.stderr.on('data', (chunk) => { stderr += String(chunk) })
  const deadline = Date.now() + 20000
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`API exited early:\n${stderr}`)
    try {
      const response = await fetch(`${BASE}/api/health`)
      if (response.ok) break
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  assert.ok(Date.now() < deadline, `API did not become ready:\n${stderr}`)
  const login = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'legacy-admin@brillo.test', password: 'LegacyAdminPass1' }),
  })
  assert.equal(login.status, 200)
  const cookies = login.headers.getSetCookie ? login.headers.getSetCookie() : [login.headers.get('set-cookie')]
  adminCookie = cookies.find((value) => value?.startsWith('brillo_session='))?.split(';')[0]
}

async function stopServer() {
  if (!server || server.exitCode !== null) return
  await new Promise((resolve) => {
    server.once('exit', resolve)
    server.kill('SIGTERM')
    setTimeout(resolve, 3000)
  })
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brillo-legacy-import-'))
  await startServer()
})

after(async () => {
  await stopServer()
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true })
})

test('migration reclassifies legacy Hardware import metadata without changing records or files', async () => {
  await stopServer()
  const database = new DatabaseSync(path.join(dataDir, DB_FILE_NAME))
  database.prepare(`INSERT INTO imports (id, file_name, headers, created_at, module)
    VALUES (?, ?, ?, ?, 'assessments')`).run(
    'legacy-hardware-import',
    'old-hardware.xlsx',
    JSON.stringify(['Asset Tag', 'Serial Number', 'Assigned Employee', 'Department', 'Location']),
    '2099-01-01T00:00:00.000Z',
  )
  database.prepare("DELETE FROM schema_migrations WHERE id = '025_reclassify_legacy_hardware_imports'").run()
  database.close()

  await startServer()
  const headers = { Cookie: adminCookie }
  const datasetResponse = await fetch(`${BASE}/api/dataset`, { headers })
  assert.equal(datasetResponse.status, 200)
  const dataset = await datasetResponse.json()
  assert.equal(dataset.meta, null, 'legacy Hardware headers must not become Budget workbook metadata')

  const historyResponse = await fetch(`${BASE}/api/assessments/imports`, { headers })
  assert.equal(historyResponse.status, 200)
  const history = await historyResponse.json()
  assert.equal(history.items.some((item) => item.fileName === 'old-hardware.xlsx'), false)

  const db = new DatabaseSync(path.join(dataDir, DB_FILE_NAME))
  const migrated = db.prepare("SELECT module, file_name, headers FROM imports WHERE id = 'legacy-hardware-import'").get()
  assert.equal(migrated.module, 'hardware')
  assert.equal(migrated.file_name, 'old-hardware.xlsx')
  assert.equal(JSON.parse(migrated.headers).length, 5)
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM assessments').get().count, 0)
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM hardware_assets').get().count, 0)
  db.close()
})
