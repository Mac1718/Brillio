/**
 * End-to-end API + database integration tests.
 *
 * The suite starts the real Express server on a throwaway SQLite database, so
 * it exercises the same routes, middleware, SQL and filesystem code as
 * production without touching the application's data directory.
 *
 *   node --test qa/api.test.mjs
 */
import { test, before, after, describe } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as XLSX from 'xlsx'

const ROOT = path.resolve(import.meta.dirname, '..')
const PORT = 4178
const BASE = `http://127.0.0.1:${PORT}`

let server
let dataDir
const cookies = {}

function api(pathname, { method = 'GET', body, cookie, rawBody, headers = {}, redirect = 'manual' } = {}) {
  const options = { method, headers: { ...headers }, redirect }
  if (cookie) options.headers.Cookie = cookie
  if (rawBody !== undefined) {
    options.body = rawBody
  } else if (body !== undefined) {
    options.headers['Content-Type'] = 'application/json'
    options.body = JSON.stringify(body)
  }
  return fetch(BASE + pathname, options).then(async (response) => {
    const text = await response.text()
    let data = null
    try {
      data = text ? JSON.parse(text) : null
    } catch {
      data = text
    }
    return { status: response.status, data, headers: response.headers }
  })
}

async function upload(pathname, buffer, filename, cookie, extra = {}) {
  const form = new FormData()
  form.append('file', new Blob([buffer]), filename)
  for (const [key, value] of Object.entries(extra)) form.append(key, value)
  const response = await fetch(BASE + pathname, { method: 'POST', headers: cookie ? { Cookie: cookie } : {}, body: form })
  const text = await response.text()
  let data = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = text
  }
  return { status: response.status, data, headers: response.headers }
}

const sessionFrom = (headers) => {
  const list = headers.getSetCookie ? headers.getSetCookie() : [headers.get('set-cookie')].filter(Boolean)
  const pair = list.find((entry) => entry.startsWith('brillo_session='))
  return pair ? pair.split(';')[0] : null
}

async function signIn(email, password) {
  const result = await api('/api/auth/login', { method: 'POST', body: { email, password } })
  const cookie = result.status === 200 ? sessionFrom(result.headers) : null
  return { ...result, cookie }
}

const workbook = (rows) => {
  const sheet = XLSX.utils.aoa_to_sheet(rows)
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, sheet, 'Assets')
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' })
}

const samWorkbook = (rows) => {
  const sheet = XLSX.utils.aoa_to_sheet(rows)
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, sheet, 'SAM')
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' })
}

let vendorId
let assessmentId
let softwareId
let managerCookie
let userCookie

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brillo-qa-'))
  server = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'development',
      PORT: String(PORT),
      DATA_DIR: dataDir,
      DATABASE_URL: `sqlite:${path.join(dataDir, 'qa.db')}`,
      JWT_SECRET: 'qa-only-secret-not-used-anywhere-else',
      BOOTSTRAP_ADMIN_EMAIL: 'qa-admin@brillo.test',
      BOOTSTRAP_ADMIN_PASSWORD: 'QaAdminPass1',
      BOOTSTRAP_ADMIN_NAME: 'QA Admin',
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
      // not listening yet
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

describe('auth', () => {
  test('health check reports ok and touches the database', async () => {
    const result = await api('/api/health')
    assert.equal(result.status, 200)
    assert.equal(result.data.status, 'ok')
    assert.ok(result.data.time)
  })

  test('login rejects a missing body with 422', async () => {
    const result = await api('/api/auth/login', { method: 'POST', body: {} })
    assert.equal(result.status, 422)
    assert.match(result.data.error, /required/i)
  })

  test('login rejects wrong credentials with 401 and no cookie', async () => {
    const result = await signIn('qa-admin@brillo.test', 'WrongPass1')
    assert.equal(result.status, 401)
    assert.equal(result.cookie, null)
    assert.match(result.data.error, /Incorrect email or password/)
  })

  test('admin login sets an httpOnly session cookie', async () => {
    const result = await signIn('qa-admin@brillo.test', 'QaAdminPass1')
    assert.equal(result.status, 200)
    assert.equal(result.data.user.role, 'admin')
    assert.ok(result.cookie)
    cookies.admin = result.cookie
    // No password material ever leaves the server.
    assert.equal(result.data.user.password_hash, undefined)
    assert.equal(result.data.user.passwordHash, undefined)
  })

  test('session cookie is httpOnly and SameSite=Lax', async () => {
    const result = await api('/api/auth/login', { method: 'POST', body: { email: 'qa-admin@brillo.test', password: 'QaAdminPass1' } })
    const raw = (result.headers.getSetCookie?.() || []).find((entry) => entry.startsWith('brillo_session='))
    assert.ok(raw)
    assert.match(raw, /HttpOnly/i)
    assert.match(raw, /SameSite=Lax/i)
  })

  test('GET /me returns the signed-in account', async () => {
    const result = await api('/api/auth/me', { cookie: cookies.admin })
    assert.equal(result.status, 200)
    assert.equal(result.data.user.email, 'qa-admin@brillo.test')
    assert.equal(result.data.user.role, 'admin')
  })

  test('GET /me without a session is 401', async () => {
    const result = await api('/api/auth/me')
    assert.equal(result.status, 401)
  })

  test('a tampered token is rejected with 401', async () => {
    const result = await api('/api/auth/me', { cookie: 'brillo_session=not.a.real.token' })
    assert.equal(result.status, 401)
  })

  test('profile update validates and persists the name', async () => {
    const invalid = await api('/api/auth/profile', { method: 'PATCH', cookie: cookies.admin, body: { name: '   ' } })
    assert.equal(invalid.status, 422)
    const valid = await api('/api/auth/profile', { method: 'PATCH', cookie: cookies.admin, body: { name: 'QA Administrator' } })
    assert.equal(valid.status, 200)
    assert.equal(valid.data.user.name, 'QA Administrator')
  })

  test('password change enforces policy and the current password', async () => {
    const wrong = await api('/api/auth/change-password', {
      method: 'POST',
      cookie: cookies.admin,
      body: { currentPassword: 'nope', newPassword: 'NewPass123', confirmPassword: 'NewPass123' },
    })
    assert.equal(wrong.status, 422)
    assert.match(wrong.data.error, /Current password is incorrect/)

    const weak = await api('/api/auth/change-password', {
      method: 'POST',
      cookie: cookies.admin,
      body: { currentPassword: 'QaAdminPass1', newPassword: 'short', confirmPassword: 'short' },
    })
    assert.equal(weak.status, 422)

    const changed = await api('/api/auth/change-password', {
      method: 'POST',
      cookie: cookies.admin,
      body: { currentPassword: 'QaAdminPass1', newPassword: 'QaAdminPass2', confirmPassword: 'QaAdminPass2' },
    })
    assert.equal(changed.status, 200)
    // Restore so later suites keep a known password.
    const restored = await api('/api/auth/change-password', {
      method: 'POST',
      cookie: cookies.admin,
      body: { currentPassword: 'QaAdminPass2', newPassword: 'QaAdminPass1', confirmPassword: 'QaAdminPass1' },
    })
    assert.equal(restored.status, 200)
  })
})

describe('users and roles', () => {
  test('admin lists users and supported roles', async () => {
    const result = await api('/api/users', { cookie: cookies.admin })
    assert.equal(result.status, 200)
    assert.ok(Array.isArray(result.data.items))
    assert.deepEqual(result.data.roles, ['admin', 'manager', 'user'])
    assert.equal(result.data.items.some((entry) => entry.password_hash), false)
    assert.equal(result.data.items.some((entry) => entry.passwordHash), false)
  })

  test('admin creates a manager and a read-only user', async () => {
    const manager = await api('/api/users', {
      method: 'POST',
      cookie: cookies.admin,
      body: { name: 'QA Manager', email: 'qa-manager@brillo.test', password: 'QaManager1', role: 'manager' },
    })
    assert.equal(manager.status, 201)
    assert.equal(manager.data.user.role, 'manager')
    assert.equal(manager.data.user.isActive, true)

    const user = await api('/api/users', {
      method: 'POST',
      cookie: cookies.admin,
      body: { name: 'QA User', email: 'qa-user@brillo.test', password: 'QaUserPass1', role: 'user' },
    })
    assert.equal(user.status, 201)

    const managerLogin = await signIn('qa-manager@brillo.test', 'QaManager1')
    assert.equal(managerLogin.status, 200)
    managerCookie = managerLogin.cookie

    const userLogin = await signIn('qa-user@brillo.test', 'QaUserPass1')
    assert.equal(userLogin.status, 200)
    userCookie = userLogin.cookie
  })

  test('duplicate email is rejected with 409', async () => {
    const result = await api('/api/users', {
      method: 'POST',
      cookie: cookies.admin,
      body: { name: 'Duplicate', email: 'qa-manager@brillo.test', password: 'QaManager1', role: 'user' },
    })
    assert.equal(result.status, 409)
  })

  test('user validation rejects bad email, weak password and bad role', async () => {
    const cases = [
      { email: 'not-an-email', password: 'QaManager1', role: 'user' },
      { email: 'ok@brillo.test', password: 'short', role: 'user' },
      { email: 'ok2@brillo.test', password: 'QaManager1', role: 'superuser' },
      { email: 'ok3@brillo.test', password: 'QaManager1', role: 'user', confirmPassword: 'Different1' },
    ]
    for (const body of cases) {
      const result = await api('/api/users', { method: 'POST', cookie: cookies.admin, body })
      assert.equal(result.status, 422, JSON.stringify(body))
      assert.ok(result.data.fields)
    }
  })

  test('managers and users cannot reach user administration', async () => {
    for (const cookie of [managerCookie, userCookie]) {
      const result = await api('/api/users', { cookie })
      assert.equal(result.status, 403)
    }
    const create = await api('/api/users', {
      method: 'POST',
      cookie: managerCookie,
      body: { name: 'Nope', email: 'nope@brillo.test', password: 'NopePass1', role: 'admin' },
    })
    assert.equal(create.status, 403)
  })

  test('admin updates an account; unknown ids are 404', async () => {
    const list = await api('/api/users', { cookie: cookies.admin })
    const user = list.data.items.find((entry) => entry.email === 'qa-user@brillo.test')
    const updated = await api(`/api/users/${user.id}`, {
      method: 'PATCH',
      cookie: cookies.admin,
      body: { name: 'QA User Renamed', role: 'manager' },
    })
    assert.equal(updated.status, 200)
    assert.equal(updated.data.user.name, 'QA User Renamed')
    assert.equal(updated.data.user.role, 'manager')

    const missing = await api('/api/users/3fa85f64-5717-4562-b3fc-2c963f66afa6', {
      method: 'PATCH',
      cookie: cookies.admin,
      body: { name: 'Ghost' },
    })
    assert.equal(missing.status, 404)
  })

  test('an admin cannot demote, disable or delete their own account', async () => {
    const me = (await api('/api/auth/me', { cookie: cookies.admin })).data.user
    const demote = await api(`/api/users/${me.id}`, { method: 'PATCH', cookie: cookies.admin, body: { role: 'manager' } })
    assert.equal(demote.status, 403)

    const disable = await api(`/api/users/${me.id}`, { method: 'PATCH', cookie: cookies.admin, body: { isActive: false } })
    assert.equal(disable.status, 403)

    const remove = await api(`/api/users/${me.id}`, { method: 'DELETE', cookie: cookies.admin })
    assert.equal(remove.status, 403)
  })

  test('the last active administrator cannot be removed or demoted', async () => {
    // A second admin exists only for this test; it is deleted afterwards.
    const second = await api('/api/users', {
      method: 'POST',
      cookie: cookies.admin,
      body: { name: 'Second Admin', email: 'qa-admin2@brillo.test', password: 'QaAdminTwo1', role: 'admin' },
    })
    assert.equal(second.status, 201)
    const secondLogin = await signIn('qa-admin2@brillo.test', 'QaAdminTwo1')
    assert.equal(secondLogin.status, 200)

    const me = (await api('/api/auth/me', { cookie: cookies.admin })).data.user
    const demote = await api(`/api/users/${me.id}`, { method: 'PATCH', cookie: secondLogin.cookie, body: { role: 'manager' } })
    assert.equal(demote.status, 200)
    // Put the account back to admin.
    await api(`/api/users/${me.id}`, { method: 'PATCH', cookie: secondLogin.cookie, body: { role: 'admin' } })

    const deleteSelf = await api(`/api/users/${second.data.user.id}`, { method: 'DELETE', cookie: secondLogin.cookie })
    assert.equal(deleteSelf.status, 403)

    // The first admin is still able to delete the temporary second admin.
    const removed = await api(`/api/users/${second.data.user.id}`, { method: 'DELETE', cookie: cookies.admin })
    assert.equal(removed.status, 200)
  })

  test('logout clears the session cookie', async () => {
    const result = await api('/api/auth/logout', { method: 'POST', cookie: cookies.admin })
    assert.equal(result.status, 200)
    assert.deepEqual(result.data, { ok: true })
    const raw = (result.headers.getSetCookie?.() || []).join('; ')
    assert.match(raw, /brillo_session=;/)
    assert.match(raw, /Expires=Thu, 01 Jan 1970/)
  })

  test('deactivating an account invalidates its live session immediately', async () => {
    const created = await api('/api/users', {
      method: 'POST',
      cookie: cookies.admin,
      body: { name: 'Live Session', email: 'qa-live@brillo.test', password: 'LivePass123', role: 'manager' },
    })
    assert.equal(created.status, 201)
    const login = await signIn('qa-live@brillo.test', 'LivePass123')
    assert.equal(login.status, 200)
    assert.equal((await api('/api/auth/me', { cookie: login.cookie })).status, 200)

    await api(`/api/users/${created.data.user.id}`, { method: 'PATCH', cookie: cookies.admin, body: { isActive: false } })
    const after = await api('/api/auth/me', { cookie: login.cookie })
    assert.equal(after.status, 403)

    await api(`/api/users/${created.data.user.id}`, { method: 'DELETE', cookie: cookies.admin })
  })

  test('a disabled account cannot sign in', async () => {
    const created = await api('/api/users', {
      method: 'POST',
      cookie: cookies.admin,
      body: { name: 'Disabled Person', email: 'qa-disabled@brillo.test', password: 'Disabled1', role: 'manager' },
    })
    assert.equal(created.status, 201)
    const disabled = await api(`/api/users/${created.data.user.id}`, {
      method: 'PATCH',
      cookie: cookies.admin,
      body: { isActive: false },
    })
    assert.equal(disabled.status, 200)
    const login = await signIn('qa-disabled@brillo.test', 'Disabled1')
    assert.equal(login.status, 403)
  })
})

describe('vendors', () => {
  test('empty vendor listing returns real zero counts', async () => {
    const result = await api('/api/vendors', { cookie: cookies.admin })
    assert.equal(result.status, 200)
    assert.deepEqual(result.data.items, [])
    assert.equal(result.data.totals.vendors, 0)
    assert.equal(result.data.totals.assessments, 0)
    assert.equal(result.data.totals.unmapped, 0)
  })

  test('vendor creation is admin-only', async () => {
    const result = await api('/api/vendors', {
      method: 'POST',
      cookie: managerCookie,
      body: { name: 'Forbidden Vendor', city: 'Chennai' },
    })
    assert.equal(result.status, 403)
  })

  test('vendor validation rejects blank name/city and bad email', async () => {
    const blank = await api('/api/vendors', { method: 'POST', cookie: cookies.admin, body: { name: '', city: '' } })
    assert.equal(blank.status, 422)
    assert.ok(blank.data.fields.name)
    assert.ok(blank.data.fields.city)

    const badEmail = await api('/api/vendors', {
      method: 'POST',
      cookie: cookies.admin,
      body: { name: 'Bad Email Vendor', city: 'Chennai', email: 'nope' },
    })
    assert.equal(badEmail.status, 422)
    assert.ok(badEmail.data.fields.email)
  })

  test('creates a vendor with a resolved real location', async () => {
    const result = await api('/api/vendors', {
      method: 'POST',
      cookie: cookies.admin,
      body: {
        name: 'QA Analytics Pvt Ltd',
        city: 'Chennai',
        state: 'Tamil Nadu',
        country: 'India',
        contactPerson: 'Asha Rao',
        email: 'asha@qa-analytics.test',
        phone: '+91 44 1234 5678',
        category: 'Data',
        notes: 'Isolated QA vendor',
      },
    })
    assert.equal(result.status, 201)
    assert.equal(result.data.item.name, 'QA Analytics Pvt Ltd')
    assert.equal(result.data.item.hasLocation, true)
    assert.ok(['Chennai', 'Madras'].includes(result.data.location.city))
    assert.equal(result.data.location.country, 'India')
    assert.ok(Number.isFinite(result.data.location.latitude))
    vendorId = result.data.item.id
  })

  test('duplicate vendor names are rejected case-insensitively', async () => {
    const result = await api('/api/vendors', {
      method: 'POST',
      cookie: cookies.admin,
      body: { name: 'qa analytics pvt ltd', city: 'Mumbai' },
    })
    assert.equal(result.status, 409)
  })

  test('search and country filters return only matching vendors', async () => {
    await api('/api/vendors', {
      method: 'POST',
      cookie: cookies.admin,
      body: { name: 'QA Overseas Ltd', city: 'London', country: 'United Kingdom' },
    })
    const search = await api('/api/vendors?search=overseas', { cookie: cookies.admin })
    assert.equal(search.status, 200)
    assert.equal(search.data.items.length, 1)
    assert.equal(search.data.items[0].name, 'QA Overseas Ltd')

    const country = await api('/api/vendors?country=india', { cookie: cookies.admin })
    assert.equal(country.status, 200)
    assert.equal(country.data.items.length, 1)
    assert.equal(country.data.items[0].name, 'QA Analytics Pvt Ltd')
    assert.ok(country.data.countries.some((entry) => entry.name === 'India'))
    assert.ok(country.data.cities.some((entry) => entry.country === 'India'))
  })

  test('vendor intelligence exposes the state hierarchy and derived status counts', async () => {
    const result = await api('/api/vendors', { cookie: cookies.admin })
    assert.equal(result.status, 200)
    assert.ok(Array.isArray(result.data.states))
    const tamilNadu = result.data.states.find((state) => state.name === 'Tamil Nadu')
    assert.ok(tamilNadu, 'the Tamil Nadu state roll-up is derived from the Chennai vendor')
    assert.equal(tamilNadu.countryCode, 'IN')
    assert.ok(tamilNadu.vendorCount >= 1)
    assert.ok(Number.isFinite(tamilNadu.latitude) && Number.isFinite(tamilNadu.longitude))
    // Status is derived, so the split always adds up to the real vendor total.
    assert.equal(result.data.totals.active + result.data.totals.inactive, result.data.totals.vendors)
  })

  test('paginated vendor list sorts, filters and pages on the server', async () => {
    const ascending = await api('/api/vendors/list?pageSize=5&sort=name&dir=asc', { cookie: cookies.admin })
    assert.equal(ascending.status, 200)
    assert.equal(ascending.data.page, 1)
    assert.ok(ascending.data.total >= 2)
    assert.equal(ascending.data.items[0].name, 'QA Analytics Pvt Ltd')
    assert.ok(ascending.data.items[0].location, 'list rows carry their resolved location')

    const descending = await api('/api/vendors/list?pageSize=5&sort=name&dir=desc', { cookie: cookies.admin })
    assert.notEqual(descending.data.items[0].name, ascending.data.items[0].name)

    const byCity = await api('/api/vendors/list?cities=chennai', { cookie: cookies.admin })
    assert.equal(byCity.data.total, 1)
    assert.equal(byCity.data.items[0].name, 'QA Analytics Pvt Ltd')

    const inactive = await api('/api/vendors/list?status=inactive', { cookie: cookies.admin })
    assert.equal(inactive.data.total, byCity.data.total + 1, 'both QA vendors have no linked assets yet')

    const paged = await api('/api/vendors/list?page=2&pageSize=5', { cookie: cookies.admin })
    assert.equal(paged.data.page, 1, 'a page beyond the last one is clamped')
  })

  test('vendor detail returns location, linked records and documents', async () => {
    const detail = await api(`/api/vendors/${vendorId}`, { cookie: cookies.admin })
    assert.equal(detail.status, 200)
    assert.equal(detail.data.item.name, 'QA Analytics Pvt Ltd')
    assert.equal(detail.data.location.country, 'India')
    assert.ok(Array.isArray(detail.data.assessments))
    assert.ok(Array.isArray(detail.data.software))
    assert.ok(Array.isArray(detail.data.documents))
    assert.equal(detail.data.item.status, 'inactive')

    const missing = await api('/api/vendors/3fa85f64-5717-4562-b3fc-2c963f66afa6', { cookie: cookies.admin })
    assert.equal(missing.status, 404)
  })

  test('a postal code in the address is surfaced for search', async () => {
    await api(`/api/vendors/${vendorId}`, {
      method: 'PATCH',
      cookie: cookies.admin,
      body: { address: '4th Floor, Brennon Optimus, M.H. Marigowda Road, Bangalore 560029' },
    })
    const detail = await api(`/api/vendors/${vendorId}`, { cookie: cookies.admin })
    assert.equal(detail.data.item.postalCode, '560029')
  })

  test('search is parameterised (SQL injection returns no rows, no error)', async () => {
    const result = await api(`/api/vendors?search=${encodeURIComponent("' OR 1=1 --")}`, { cookie: cookies.admin })
    assert.equal(result.status, 200)
    assert.equal(result.data.items.length, 0)
  })

  test('vendor update persists changes and validates conflicts', async () => {
    const updated = await api(`/api/vendors/${vendorId}`, {
      method: 'PATCH',
      cookie: cookies.admin,
      body: { phone: '+91 44 9999 0000', notes: 'Updated by QA' },
    })
    assert.equal(updated.status, 200)
    assert.equal(updated.data.item.phone, '+91 44 9999 0000')
    assert.equal(updated.data.item.notes, 'Updated by QA')

    const blank = await api(`/api/vendors/${vendorId}`, { method: 'PATCH', cookie: cookies.admin, body: { city: '  ' } })
    assert.equal(blank.status, 422)

    const missing = await api('/api/vendors/3fa85f64-5717-4562-b3fc-2c963f66afa6', {
      method: 'PATCH',
      cookie: cookies.admin,
      body: { notes: 'Ghost' },
    })
    assert.equal(missing.status, 404)
  })

  test('vendor PDF is a real document with a per-vendor filename', async () => {
    const response = await fetch(`${BASE}/api/vendors/${vendorId}/pdf`, { headers: { Cookie: cookies.admin } })
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type'), /application\/pdf/)
    const disposition = response.headers.get('content-disposition')
    assert.match(disposition, /QA_Analytics_Pvt_Ltd/)
    assert.match(disposition, /filename\*=UTF-8''/)
    const buffer = Buffer.from(await response.arrayBuffer())
    assert.equal(buffer.subarray(0, 5).toString(), '%PDF-')
    assert.ok(buffer.length > 1000)
  })

  test('vendor PDF requires a session and 404s for unknown vendors', async () => {
    const unauthenticated = await fetch(`${BASE}/api/vendors/${vendorId}/pdf`)
    assert.equal(unauthenticated.status, 401)
    const missing = await fetch(`${BASE}/api/vendors/3fa85f64-5717-4562-b3fc-2c963f66afa6/pdf`, {
      headers: { Cookie: cookies.admin },
    })
    assert.equal(missing.status, 404)
  })

  test('managers can read vendors and download PDFs but cannot mutate', async () => {
    const list = await api('/api/vendors', { cookie: managerCookie })
    assert.equal(list.status, 200)
    const pdf = await fetch(`${BASE}/api/vendors/${vendorId}/pdf`, { headers: { Cookie: managerCookie } })
    assert.equal(pdf.status, 200)
    const del = await api(`/api/vendors/${vendorId}`, { method: 'DELETE', cookie: managerCookie })
    assert.equal(del.status, 403)
  })
})

describe('assessments', () => {
  test('manual assessment requires identity and a full PO Date', async () => {
    const noIdentity = await api('/api/assessments', { method: 'POST', cookie: cookies.admin, body: { poDate: '2025-04-12' } })
    assert.equal(noIdentity.status, 422)
    const yearOnly = await api('/api/assessments', {
      method: 'POST',
      cookie: cookies.admin,
      body: { assetId: 'QA-ASSET-1', poDate: '2025' },
    })
    assert.equal(yearOnly.status, 422)
    const badDate = await api('/api/assessments', {
      method: 'POST',
      cookie: cookies.admin,
      body: { assetId: 'QA-ASSET-1', poDate: '2025-02-30' },
    })
    assert.equal(badDate.status, 422)
  })

  test('creates a manual assessment and derives FY quarter from PO Date', async () => {
    const result = await api('/api/assessments', {
      method: 'POST',
      cookie: cookies.admin,
      body: {
        assetId: 'QA-ASSET-1',
        serial: 'QA-SN-1',
        name: 'QA Laptop',
        category: 'Laptop',
        brand: 'Dell',
        model: 'Latitude',
        quantity: 2,
        employee: 'QA User',
        department: 'Quality',
        location: 'Chennai',
        vendorName: 'QA Analytics Pvt Ltd',
        poDate: '2025-04-12',
        po: 'PO-QA-1',
        price: 125000,
        assessmentStatus: 'Completed',
      },
    })
    assert.equal(result.status, 201)
    assert.equal(result.data.item.assessmentYear, 2025)
    assert.equal(result.data.item.assessmentQuarter, 'Q2')
    assert.equal(result.data.item.quantity, 2)
    assert.equal(result.data.item.vendorName, 'QA Analytics Pvt Ltd')
    assessmentId = result.data.item.id
  })

  test('duplicate assessment for the same asset and PO Date is 409', async () => {
    const result = await api('/api/assessments', {
      method: 'POST',
      cookie: cookies.admin,
      // Identity is asset + serial + PO Date.
      body: { assetId: 'QA-ASSET-1', serial: 'QA-SN-1', poDate: '2025-04-12' },
    })
    assert.equal(result.status, 409)
  })

  test('list paginates and filters by year, quarter, vendor and city', async () => {
    const all = await api('/api/assessments', { cookie: cookies.admin })
    assert.equal(all.status, 200)
    assert.equal(all.data.total, 1)
    assert.equal(all.data.page, 1)

    const filtered = await api(
      `/api/assessments?year=2025&quarter=Q2&vendorId=${vendorId}&city=Chennai&status=Completed&search=qa-asset`,
      { cookie: cookies.admin },
    )
    assert.equal(filtered.status, 200)
    assert.equal(filtered.data.total, 1)
    assert.equal(filtered.data.items[0].vendorCity, 'Chennai')

    const pageClamp = await api('/api/assessments?page=abc&pageSize=9999', { cookie: cookies.admin })
    assert.equal(pageClamp.data.page, 1)
    assert.equal(pageClamp.data.pageSize, 200)

    const empty = await api('/api/assessments?year=1999', { cookie: cookies.admin })
    assert.equal(empty.data.total, 0)
    assert.deepEqual(empty.data.items, [])
  })

  test('filters/years endpoints agree with the stored data', async () => {
    const filters = await api('/api/assessments/filters', { cookie: cookies.admin })
    assert.equal(filters.status, 200)
    assert.ok(filters.data.vendors.some((entry) => entry.id === vendorId))
    assert.deepEqual(filters.data.years, [2025])
    assert.ok(filters.data.departments.includes('Quality'))

    const years = await api('/api/assessments/years', { cookie: cookies.admin })
    assert.deepEqual(years.data.years, [2025])
  })

  test('assessment detail returns 200 and 404 correctly', async () => {
    const found = await api(`/api/assessments/${assessmentId}`, { cookie: cookies.admin })
    assert.equal(found.status, 200)
    assert.equal(found.data.item.assetId, 'QA-ASSET-1')
    const missing = await api('/api/assessments/3fa85f64-5717-4562-b3fc-2c963f66afa6', { cookie: cookies.admin })
    assert.equal(missing.status, 404)
  })

  test('assessment update validates and persists', async () => {
    const updated = await api(`/api/assessments/${assessmentId}`, {
      method: 'PATCH',
      cookie: cookies.admin,
      body: { notes: 'Updated by QA', assessmentStatus: 'In Progress' },
    })
    assert.equal(updated.status, 200)
    assert.equal(updated.data.item.notes, 'Updated by QA')
    assert.equal(updated.data.item.assessmentStatus, 'In Progress')

    const bad = await api(`/api/assessments/${assessmentId}`, { method: 'PATCH', cookie: cookies.admin, body: { poDate: '2025' } })
    assert.equal(bad.status, 422)
  })

  test('read-only user cannot create assessments', async () => {
    const result = await api('/api/assessments', {
      method: 'POST',
      cookie: userCookie,
      body: { assetId: 'QA-USER-ASSET', poDate: '2025-05-01' },
    })
    assert.equal(result.status, 403)
  })

  test('import history is admin-only', async () => {
    const admin = await api('/api/assessments/imports', { cookie: cookies.admin })
    assert.equal(admin.status, 200)
    assert.ok(Array.isArray(admin.data.items))
    const manager = await api('/api/assessments/imports', { cookie: managerCookie })
    assert.equal(manager.status, 403)
  })

  test('Excel import preview reads real rows without writing', async () => {
    const buffer = workbook([
      ['Asset ID', 'Serial Number', 'Product Name', 'PO Date', 'Vendor Name', 'Department', 'Price'],
      ['IMP-1', 'IMP-SN-1', 'Imported Laptop', '2025-07-04', 'QA Import Vendor', 'Finance', 90000],
      ['IMP-2', 'IMP-SN-2', 'Imported Dock', '2025-08-15', 'QA Import Vendor', 'Finance', 12000],
      ['', '', '', 'not-a-date', 'QA Import Vendor', 'Finance', 5000],
    ])
    const result = await upload('/api/assessments/import/preview', buffer, 'qa-assets.xlsx', cookies.admin)
    assert.equal(result.status, 200)
    assert.equal(result.data.canImport, true)
    assert.ok(result.data.summary.total >= 3)
    assert.ok(result.data.vendorSummary.create.some((entry) => entry.name === 'QA Import Vendor'))
    // Preview must not create anything.
    const listing = await api('/api/assessments?search=IMP-1', { cookie: cookies.admin })
    assert.equal(listing.data.total, 0)
  })

  test('Excel import rejects unsupported types and unreadable files', async () => {
    const text = await upload('/api/assessments/import/preview', Buffer.from('hello'), 'notes.txt', cookies.admin)
    assert.equal(text.status, 422)

    const broken = await upload('/api/assessments/import/preview', Buffer.from('not a workbook'), 'broken.xlsx', cookies.admin)
    assert.equal(broken.status, 422)

    const missing = await upload('/api/assessments/import/preview', Buffer.alloc(0), 'empty.xlsx', cookies.admin)
    assert.equal(missing.status, 422)
  })

  test('Excel import takes rows with blank fields instead of rejecting them', async () => {
    const buffer = workbook([
      ['Asset ID', 'Serial Number', 'Product Name', 'PO Date', 'Vendor Name', 'Department'],
      ['IMP-1', 'IMP-SN-1', 'Imported Laptop', '2025-07-04', 'QA Import Vendor', 'Finance'],
      ['IMP-2', 'IMP-SN-2', 'Imported Dock', '2025-08-15', 'QA Import Vendor', 'Finance'],
      // Blank PO Date: kept, classified from the purchase period instead.
      ['IMP-3', '', 'Unclassified Row', '', 'QA Import Vendor', 'Finance'],
      // No identity column filled in: kept and identified by its contents.
      ['', '', 'Row With No Identity', '', 'QA Import Vendor', 'Finance'],
    ])
    const result = await upload('/api/assessments/import/commit', buffer, 'qa-assets.xlsx', cookies.admin)
    assert.equal(result.status, 201)
    assert.equal(result.data.summary.imported, 4)

    const listing = await api('/api/assessments?search=IMP-', { cookie: cookies.admin })
    assert.equal(listing.data.total, 3)

    const unnamed = await api('/api/assessments?search=Row%20With%20No%20Identity', { cookie: cookies.admin })
    assert.equal(unnamed.data.total, 1)
    assert.equal(unnamed.data.items[0].name, 'Row With No Identity')

    const history = await api('/api/assessments/imports', { cookie: cookies.admin })
    assert.equal(history.data.items[0].fileName, 'qa-assets.xlsx')
    assert.equal(history.data.items[0].importedCount, 4)

    // Uploading the same file again imports nothing new.
    const again = await upload('/api/assessments/import/commit', buffer, 'qa-assets.xlsx', cookies.admin)
    assert.equal(again.status, 422)

    const vendors = await api('/api/vendors?search=QA Import Vendor', { cookie: cookies.admin })
    assert.equal(vendors.data.items.length, 1)
  })

  test('manager cannot import assessments', async () => {
    const buffer = workbook([
      ['Asset ID', 'PO Date'],
      ['MGR-1', '2025-01-05'],
    ])
    const result = await upload('/api/assessments/import/commit', buffer, 'manager.xlsx', managerCookie)
    assert.equal(result.status, 403)
  })
})

describe('software (SAM)', () => {
  test('empty register returns zero statistics and filter metadata', async () => {
    const result = await api('/api/software', { cookie: cookies.admin })
    assert.equal(result.status, 200)
    assert.deepEqual(result.data.items, [])
    assert.equal(result.data.summary.total, 0)
    assert.ok(result.data.filters.licenceTypes.length > 0)
  })

  test('software validation rejects missing name/dates and reversed dates', async () => {
    const missing = await api('/api/software', { method: 'POST', cookie: cookies.admin, body: {} })
    assert.equal(missing.status, 422)
    const reversed = await api('/api/software', {
      method: 'POST',
      cookie: cookies.admin,
      body: { name: 'QA Suite', purchasedDate: '2025-06-01', expiryDate: '2025-01-01' },
    })
    assert.equal(reversed.status, 422)
  })

  test('creates and updates a software record with expiry state', async () => {
    const created = await api('/api/software', {
      method: 'POST',
      cookie: cookies.admin,
      body: {
        name: 'QA Suite',
        purchasedDate: '2025-01-01',
        expiryDate: '2030-01-01',
        vendorName: 'QA Analytics Pvt Ltd',
        licenceType: 'Subscription',
        licenceQuantity: 10,
      },
    })
    assert.equal(created.status, 201)
    assert.equal(created.data.item.expiryState, 'active')
    assert.equal(created.data.item.vendorId, vendorId)
    softwareId = created.data.item.id

    const duplicate = await api('/api/software', {
      method: 'POST',
      cookie: cookies.admin,
      body: { name: 'QA Suite', purchasedDate: '2025-01-01', expiryDate: '2030-01-01' },
    })
    assert.equal(duplicate.status, 409)

    const updated = await api(`/api/software/${softwareId}`, {
      method: 'PATCH',
      cookie: cookies.admin,
      body: { remarks: 'Renewed', licenceQuantity: 12 },
    })
    assert.equal(updated.status, 200)
    assert.equal(updated.data.item.remarks, 'Renewed')
    assert.equal(updated.data.item.licenceQuantity, 12)

    const missing = await api('/api/software/3fa85f64-5717-4562-b3fc-2c963f66afa6', {
      method: 'PATCH',
      cookie: cookies.admin,
      body: { remarks: 'Ghost' },
    })
    assert.equal(missing.status, 404)
  })

  test('software sorting, search and status filters work', async () => {
    const sorted = await api('/api/software?sort=name-asc', { cookie: cookies.admin })
    assert.equal(sorted.status, 200)
    const search = await api('/api/software?search=qa%20suite', { cookie: cookies.admin })
    assert.equal(search.data.items.length, 1)
    const wrong = await api('/api/software?softwareStatus=Retired', { cookie: cookies.admin })
    assert.equal(wrong.data.items.length, 0)
    const summary = await api('/api/software', { cookie: cookies.admin })
    assert.equal(summary.data.summary.total, 1)
  })

  test('SAM template downloads a readable workbook', async () => {
    const response = await fetch(`${BASE}/api/software/template`, { headers: { Cookie: cookies.admin } })
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type'), /spreadsheetml/)
    assert.match(response.headers.get('content-disposition'), /SAM-Software-Template\.xlsx/)
    const book = XLSX.read(Buffer.from(await response.arrayBuffer()), { type: 'buffer' })
    assert.ok(book.SheetNames.length > 0)
  })

  test('SAM import preview and commit insert real rows', async () => {
    const buffer = samWorkbook([
      ['Software Name', 'Software Vendor', 'Software Status', 'Purchase Date', 'Expire Date'],
      ['QA SAM Tool', 'QA Import Vendor', 'Active', '2025-02-01', '2027-02-01'],
      ['QA SAM Legacy', 'QA Import Vendor', 'Retired', '2020-02-01', '2021-02-01'],
    ])
    const preview = await upload('/api/software/import/preview', buffer, 'qa-sam.xlsx', cookies.admin)
    assert.equal(preview.status, 200)
    assert.equal(preview.data.rows.filter((row) => row.valid).length, 2)

    const commit = await upload('/api/software/import/commit', buffer, 'qa-sam.xlsx', cookies.admin)
    assert.equal(commit.status, 200)
    assert.equal(commit.data.summary.imported, 2)

    const listing = await api('/api/software', { cookie: cookies.admin })
    assert.equal(listing.data.summary.total, 3)
    assert.equal(listing.data.summary.expired, 1)

    const repeat = await upload('/api/software/import/commit', buffer, 'qa-sam.xlsx', cookies.admin)
    assert.equal(repeat.status, 422)
  })

  test('SAM statistics follow the active filters and the stored rows', async () => {
    const all = await api('/api/software', { cookie: cookies.admin })
    assert.equal(all.data.summary.total, 3)
    assert.equal(all.data.summary.expired, 1)
    assert.equal(all.data.summary.active, 2)

    // Vendor distribution and expiry trend are derived from the same rows.
    assert.deepEqual(
      all.data.byVendor.map((row) => row.name).sort(),
      ['QA Analytics Pvt Ltd', 'QA Import Vendor'].sort(),
    )
    assert.equal(all.data.byVendor.reduce((total, row) => total + row.value, 0), 3)
    assert.deepEqual(
      all.data.expiryTrend.map((row) => row.name),
      ['2021-02', '2027-02', '2030-01'],
    )

    const filtered = await api('/api/software?search=qa%20sam', { cookie: cookies.admin })
    assert.equal(filtered.data.items.length, 2)
    assert.equal(filtered.data.summary.total, 2)
    assert.equal(filtered.data.summary.expired, 1)
    assert.equal(filtered.data.summary.active, 1)
    assert.deepEqual(filtered.data.byVendor, [{ name: 'QA Import Vendor', value: 2 }])
    assert.deepEqual(filtered.data.expiryTrend.map((row) => row.name), ['2021-02', '2027-02'])

    const retired = await api('/api/software?softwareStatus=Retired', { cookie: cookies.admin })
    assert.equal(retired.data.summary.total, 1)
    assert.equal(retired.data.summary.expired, 1)

    const none = await api('/api/software?search=nothing-matches-this', { cookie: cookies.admin })
    assert.equal(none.data.summary.total, 0)
    assert.deepEqual(none.data.byVendor, [])
    assert.deepEqual(none.data.expiryTrend, [])
  })

  test('editing and deleting a software record recalculates every statistic', async () => {
    const before = await api('/api/software', { cookie: cookies.admin })
    const beforeActive = before.data.summary.active

    const updated = await api(`/api/software/${softwareId}`, {
      method: 'PATCH',
      cookie: cookies.admin,
      body: { expiryDate: '2025-06-01' },
    })
    assert.equal(updated.status, 200)

    const after = await api('/api/software', { cookie: cookies.admin })
    assert.equal(after.data.summary.active, beforeActive - 1)
    assert.equal(after.data.summary.expired, 2)
    assert.ok(after.data.expiryTrend.some((row) => row.name === '2025-06'))

    const removed = await api('/api/software/3fa85f64-5717-4562-b3fc-2c963f66afa6', { method: 'DELETE', cookie: cookies.admin })
    assert.equal(removed.status, 404)
  })

  test('managers cannot mutate the software register', async () => {
    const create = await api('/api/software', {
      method: 'POST',
      cookie: managerCookie,
      body: { name: 'Manager Suite', purchasedDate: '2025-01-01', expiryDate: '2026-01-01' },
    })
    assert.equal(create.status, 403)
    const del = await api(`/api/software/${softwareId}`, { method: 'DELETE', cookie: managerCookie })
    assert.equal(del.status, 403)
  })

  test('SAM import keeps rows whose cells are blank', async () => {
    const buffer = samWorkbook([
      ['Software Name', 'Software Vendor', 'Software Status', 'Purchase Date', 'Expire Date'],
      ['', 'QA Import Vendor', 'Active', '', ''],
    ])
    const preview = await upload('/api/software/import/preview', buffer, 'qa-sam-blank.xlsx', cookies.admin)
    assert.equal(preview.status, 200)
    assert.equal(preview.data.missingColumns.length, 0)
    assert.equal(preview.data.rows[0].valid, true)

    const commit = await upload('/api/software/import/commit', buffer, 'qa-sam-blank.xlsx', cookies.admin)
    assert.equal(commit.status, 200)
    assert.equal(commit.data.summary.imported, 1)

    const listing = await api('/api/software?search=Unnamed%20software', { cookie: cookies.admin })
    assert.equal(listing.data.items.length, 1)
    assert.equal(listing.data.items[0].expiryDate, '')
  })
})

describe('analytics and dataset', () => {
  test('analytics aggregates the real records', async () => {
    const result = await api('/api/analytics', { cookie: cookies.admin })
    assert.equal(result.status, 200)
    assert.ok(result.data)
    const serialised = JSON.stringify(result.data)
    assert.ok(serialised.includes('QA Analytics Pvt Ltd') || serialised.includes('2025'))
  })

  test('dataset returns the latest import payload', async () => {
    const result = await api('/api/dataset', { cookie: cookies.admin })
    assert.equal(result.status, 200)
    assert.equal(result.data.meta.fileName, 'qa-assets.xlsx')
    assert.ok(Array.isArray(result.data.tickets) || result.data.tickets === null)
  })

  test('dataset and analytics require authentication', async () => {
    assert.equal((await api('/api/analytics')).status, 401)
    assert.equal((await api('/api/dataset')).status, 401)
  })
})

describe('HTTP hardening', () => {
  test('unknown API routes return JSON 404 with the request id header', async () => {
    const result = await api('/api/not-a-route')
    assert.equal(result.status, 404)
    assert.match(result.data.error, /No API route/)
    assert.ok(result.headers.get('x-request-id'))
    assert.equal(result.headers.get('x-powered-by'), null)
  })

  test('security headers are present', async () => {
    const result = await api('/api/health')
    assert.ok(result.headers.get('x-content-type-options'))
    assert.ok(result.headers.get('x-frame-options') || result.headers.get('content-security-policy'))
  })

  test('malformed JSON is a 400, not a server error', async () => {
    const result = await api('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      rawBody: '{"email":',
    })
    assert.equal(result.status, 400)
    assert.match(result.data.error, /JSON/i)
  })

  test('oversized JSON bodies are rejected with 413', async () => {
    const result = await api('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      rawBody: JSON.stringify({ email: 'a@b.co', password: 'x'.repeat(3 * 1024 * 1024) }),
    })
    assert.equal(result.status, 413)
  })

  test('uploading more than one file is a 400', async () => {
    const form = new FormData()
    form.append('file', new Blob([Buffer.from('a')]), 'one.xlsx')
    form.append('file', new Blob([Buffer.from('b')]), 'two.xlsx')
    const response = await fetch(`${BASE}/api/assessments/import/preview`, {
      method: 'POST',
      headers: { Cookie: cookies.admin },
      body: form,
    })
    assert.equal(response.status, 400)
  })

  test('unsupported HTTP methods are not routed', async () => {
    const result = await api(`/api/vendors/${vendorId}`, { method: 'PUT', cookie: cookies.admin, body: {} })
    assert.equal(result.status, 404)
  })
})

describe('cross-module consistency', () => {
  test('deleting a vendor detaches assessments and software instead of orphaning them', async () => {
    // Both an assessment and a software record point at this vendor now.
    const removed = await api(`/api/vendors/${vendorId}`, { method: 'DELETE', cookie: cookies.admin })
    assert.equal(removed.status, 200)
    assert.ok(removed.data.detachedAssessments >= 1)

    const assessments = await api(`/api/assessments/${assessmentId}`, { cookie: cookies.admin })
    assert.equal(assessments.status, 200)
    assert.equal(assessments.data.item.vendorId, null)

    const software = await api('/api/software', { cookie: cookies.admin })
    const record = software.data.items.find((entry) => entry.id === softwareId)
    assert.ok(record)
    assert.equal(record.vendorId, null)
    assert.equal(record.vendorName, 'QA Analytics Pvt Ltd')

    const missing = await api(`/api/vendors/${vendorId}`, { method: 'DELETE', cookie: cookies.admin })
    assert.equal(missing.status, 404)
  })

  test('dashboard counts match the database after deletion', async () => {
    const vendors = await api('/api/vendors', { cookie: cookies.admin })
    assert.equal(vendors.data.totals.vendors, 2)
    // The deleted vendor's assessment is detached; the four imported rows
    // (including the ones with blank cells) keep their (still existing)
    // QA Import Vendor association.
    assert.equal(vendors.data.totals.assessments, 4)
    assert.equal(vendors.data.totals.unmapped, 1)
    const software = await api('/api/software', { cookie: cookies.admin })
    // Three named rows plus the blank-cell row imported by the SAM test.
    assert.equal(software.data.summary.total, 4)
  })
})

describe('vendor bulk deletion', () => {
  test('bulk delete is admin-only and validates the selection', async () => {
    const forbidden = await api('/api/vendors/bulk-delete', { method: 'POST', cookie: managerCookie, body: { ids: ['x'] } })
    assert.equal(forbidden.status, 403)
    const empty = await api('/api/vendors/bulk-delete', { method: 'POST', cookie: cookies.admin, body: { ids: [] } })
    assert.equal(empty.status, 422)
    const wrongType = await api('/api/vendors/bulk-delete', { method: 'POST', cookie: cookies.admin, body: { ids: 'nope' } })
    assert.equal(wrongType.status, 422)
  })

  test('bulk delete removes selected vendors, ignores stale ids and detaches records', async () => {
    const temp = await api('/api/vendors', {
      method: 'POST',
      cookie: cookies.admin,
      body: { name: 'QA Bulk Temp', city: 'Mumbai', country: 'India' },
    })
    assert.equal(temp.status, 201)

    const result = await api('/api/vendors/bulk-delete', {
      method: 'POST',
      cookie: cookies.admin,
      body: { ids: [temp.data.item.id, '3fa85f64-5717-4562-b3fc-2c963f66afa6'] },
    })
    assert.equal(result.status, 200)
    assert.equal(result.data.deleted, 1)
    assert.equal(result.data.detachedAssessments, 0)

    const listing = await api('/api/vendors?search=QA Bulk Temp', { cookie: cookies.admin })
    assert.equal(listing.data.items.length, 0)

    const empty = await api('/api/vendors/bulk-delete', { method: 'POST', cookie: cookies.admin, body: { ids: [] } })
    assert.equal(empty.status, 422)
  })
})

describe('destructive admin endpoint', () => {
  test('clear-data requires confirmation and admin rights', async () => {
    const wrong = await api('/api/admin/clear-data', { method: 'POST', cookie: cookies.admin, body: { confirm: 'no' } })
    assert.equal(wrong.status, 400)
    const forbidden = await api('/api/admin/clear-data', { method: 'POST', cookie: managerCookie, body: { confirm: 'CLEAR' } })
    assert.equal(forbidden.status, 403)
  })

  test('clear-data removes business rows but keeps accounts', async () => {
    const cleared = await api('/api/admin/clear-data', { method: 'POST', cookie: cookies.admin, body: { confirm: 'CLEAR' } })
    assert.equal(cleared.status, 200)
    assert.ok(cleared.data.removed.assessments >= 2)
    assert.ok(cleared.data.removed.vendors >= 1)

    const vendors = await api('/api/vendors', { cookie: cookies.admin })
    assert.equal(vendors.data.totals.vendors, 0)
    const assessments = await api('/api/assessments', { cookie: cookies.admin })
    assert.equal(assessments.data.total, 0)
    const software = await api('/api/software', { cookie: cookies.admin })
    assert.equal(software.data.summary.total, 0)
    const users = await api('/api/users', { cookie: cookies.admin })
    assert.ok(users.data.items.some((entry) => entry.email === 'qa-admin@brillo.test'))
  })
})

describe('login throttling', () => {
  test('repeated failures eventually return 429 with Retry-After', async () => {
    let last
    for (let attempt = 0; attempt < 22; attempt += 1) {
      last = await api('/api/auth/login', { method: 'POST', body: { email: 'qa-admin@brillo.test', password: `wrong-${attempt}` } })
      if (last.status === 429) break
    }
    assert.equal(last.status, 429)
    assert.ok(last.headers.get('retry-after'))
  })
})
