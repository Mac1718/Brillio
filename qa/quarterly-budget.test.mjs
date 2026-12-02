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

test('year-specific quarter headers map to canonical fields and preserve analytics/export years', async () => {
  const cases = [
    { shortYear: '26', year: 2026, projectId: 'QA-QTR-2026', values: [11, 22, 33, 44] },
    { shortYear: '27', year: 2027, projectId: 'QA-QTR-2027', values: [111, 222, 333, 444] },
  ]

  for (const entry of cases) {
    const quarterHeaders = ['Q1', 'Q2', 'Q3', 'Q4'].map((quarter) => `${quarter} ${entry.shortYear}`)
    const headers = [
      quarterHeaders[0], 'Department', 'Cost Type', 'Project ID', 'Project Name',
      'Vendor Name', 'PO', 'PO Date', ...quarterHeaders.slice(1),
    ]
    const buffer = workbook([
      headers,
      [
        entry.values[0], 'Engineering', 'OPEX', entry.projectId, `Quarter test ${entry.year}`,
        'QA Quarter Vendor', `PO-${entry.year}`, `${entry.year}-04-15`, ...entry.values.slice(1),
      ],
    ])

    const preview = await upload(buffer, `qa-quarter-${entry.year}.xlsx`, '/api/assessments/import/preview')
    assert.equal(preview.response.status, 200)
    for (let index = 0; index < 4; index += 1) {
      assert.equal(preview.data.mapping[`costQ${index + 1}`], headers.indexOf(quarterHeaders[index]))
    }
    assert.deepEqual(preview.data.extraColumns, [])
    assert.deepEqual(preview.data.periodColumns.map((column) => column.year), Array(4).fill(entry.year))
    assert.deepEqual(preview.data.rows[0].record.periods.map((period) => period.amount), entry.values)

    const before = await request(`/api/financial/summary?year=${entry.year}&quarter=Q1&type=OPEX`)
    assert.equal(before.response.status, 200)
    const committed = await upload(buffer, `qa-quarter-${entry.year}.xlsx`)
    assert.equal(committed.response.status, 201)
    assert.equal(committed.data.summary.imported, 1)

    const listing = await request(`/api/assessments?search=${entry.projectId}`)
    assert.equal(listing.data.total, 1)
    const id = listing.data.items[0].id
    const detail = await request(`/api/assessments/${id}`)
    assert.deepEqual(
      detail.data.item.periods.filter((period) => period.kind === 'quarter').map(({ year, quarter, amount }) => [year, quarter, amount]),
      entry.values.map((amount, index) => [entry.year, `Q${index + 1}`, amount]),
    )

    const source = await request('/api/assessments/source?pageSize=200')
    const labels = source.data.columns.map((column) => column.label)
    for (let index = 1; index <= 4; index += 1) {
      assert.equal(labels.filter((label) => label === `Cost Q${index}`).length, 1)
      assert.equal(labels.some((label) => new RegExp(`^Q${index} ${entry.shortYear}$`).test(label)), false)
      assert.equal(labels.some((label) => new RegExp(`^Q${index}'${entry.shortYear}`).test(label)), false)
    }
    const sourceRecord = source.data.items.find((item) => item.projectId === entry.projectId)
    for (let index = 1; index <= 4; index += 1) {
      assert.equal(sourceRecord.values[`raw|Cost Q${index}`], entry.values[index - 1])
    }

    const after = await request(`/api/financial/summary?year=${entry.year}&quarter=Q1&type=OPEX`)
    assert.equal(after.data.summary.cost - before.data.summary.cost, entry.values[0])

    const budget = await download(`/api/assessments/export?scope=selected&ids=${id}`)
    assert.equal(budget.response.status, 200)
    const budgetRows = XLSX.utils.sheet_to_json(XLSX.read(budget.buffer, { type: 'buffer' }).Sheets.Budget, { header: 1, defval: '' })
    const budgetHeaders = budgetRows[0].map((cell) => String(cell).trim())
    assert.equal(budgetHeaders[0], 'Department')
    for (let index = 1; index <= 4; index += 1) {
      assert.equal(budgetHeaders.filter((label) => label === `Cost Q${index}`).length, 1)
      assert.equal(budgetHeaders.some((label) => new RegExp(`^Q${index} ?['’]?${entry.shortYear}`).test(label)), false)
      assert.equal(Number(budgetRows[1][budgetHeaders.indexOf(`Cost Q${index}`)]), entry.values[index - 1])
    }

    const full = await download(`/api/excel/export?scope=selection&ids=${id}`)
    assert.equal(full.response.status, 200)
    const fullBook = XLSX.read(full.buffer, { type: 'buffer' })
    const fullHeaders = XLSX.utils.sheet_to_json(fullBook.Sheets['Consolidated Data'], { header: 1, defval: '' })[0]
    assert.equal(fullHeaders[0], 'Department')
    for (let index = 1; index <= 4; index += 1) {
      assert.equal(fullHeaders.filter((label) => label === `Cost Q${index}`).length, 1)
    }
    assert.equal(fullHeaders.some((label) => /^Q[1-4]['’]?\d{2}/.test(String(label))), false)
  }
})
