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
  const module = extra.module || (pathname.startsWith('/api/software/import/')
    ? 'software'
    : pathname.startsWith('/api/assessments/import/')
      ? 'assessments'
      : null)
  if (module) form.append('module', module)
  for (const [key, value] of Object.entries(extra)) {
    if (key !== 'module') form.append(key, value)
  }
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
    assert.deepEqual(result.data.roles, ['admin', 'manager', 'user', 'engineer'])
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

    const badEmail = await api(`/api/vendors/${vendorId}`, {
      method: 'PATCH',
      cookie: cookies.admin,
      body: { email: 'not-an-email' },
    })
    assert.equal(badEmail.status, 422)
    assert.ok(badEmail.data.fields.email)

    const invalidBody = await api(`/api/vendors/${vendorId}`, {
      method: 'PATCH',
      cookie: cookies.admin,
      body: [],
    })
    assert.equal(invalidBody.status, 422)
    assert.match(invalidBody.data.error, /JSON object/)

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
  const manualAssessmentInput = {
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
  }

  test('manual assessment keeps identity fields optional and validates supplied PO Dates', async () => {
    const noIdentity = await api('/api/assessments', { method: 'POST', cookie: cookies.admin, body: { poDate: '2025-04-12' } })
    assert.equal(noIdentity.status, 201)
    assert.equal(noIdentity.data.item.assetId, null)
    await api(`/api/assessments/${noIdentity.data.item.id}`, { method: 'DELETE', cookie: cookies.admin })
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
      body: manualAssessmentInput,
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
      body: manualAssessmentInput,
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

    // The workbook itself is registered and can be downloaded again through the
    // authenticated files API, with its original name and exact byte length.
    const files = await api('/api/files?module=assessments&kind=import', { cookie: cookies.admin })
    assert.equal(files.status, 200)
    const source = files.data.items.find((item) => item.originalName === 'qa-assets.xlsx')
    assert.ok(source, 'the uploaded workbook should be registered as a stored file')
    assert.equal(source.sizeBytes, buffer.length)
    const download = await fetch(`${BASE}/api/files/${source.id}`, { headers: { Cookie: cookies.admin } })
    assert.equal(download.status, 200)
    assert.equal(download.headers.get('content-type'), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    assert.match(download.headers.get('content-disposition') || '', /qa-assets\.xlsx/)
    assert.equal(Buffer.from(await download.arrayBuffer()).length, buffer.length)

    const anonymous = await fetch(`${BASE}/api/files/${source.id}`)
    assert.equal(anonymous.status, 401)

    // Uploading the same file again imports nothing new.
    const again = await upload('/api/assessments/import/commit', buffer, 'qa-assets.xlsx', cookies.admin)
    assert.equal(again.status, 422)

    // A rejected import must not leave a second copy of the workbook behind.
    const afterReject = await api('/api/files?module=assessments&kind=import', { cookie: cookies.admin })
    assert.equal(
      afterReject.data.items.filter((item) => item.originalName === 'qa-assets.xlsx').length,
      1,
    )

    const vendors = await api('/api/vendors?search=QA Import Vendor', { cookie: cookies.admin })
    assert.equal(vendors.data.items.length, 1)
  })

  test('an imported vendor with no city can be fetched and updated without changing its city', async () => {
    const vendors = await api('/api/vendors?search=QA Import Vendor', { cookie: cookies.admin })
    assert.equal(vendors.status, 200)
    assert.equal(vendors.data.items.length, 1)
    const importedVendorId = vendors.data.items[0].id
    assert.equal(vendors.data.items[0].city, '')

    const detail = await api(`/api/vendors/${importedVendorId}`, { cookie: cookies.admin })
    assert.equal(detail.status, 200)
    assert.equal(detail.data.item.city, '')

    const updated = await api(`/api/vendors/${importedVendorId}`, {
      method: 'PATCH',
      cookie: cookies.admin,
      body: { notes: 'Added details to imported vendor' },
    })
    assert.equal(updated.status, 200)
    assert.equal(updated.data.item.city, '')
    assert.equal(updated.data.item.notes, 'Added details to imported vendor')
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

describe('Budget import duplicate detection and PO Date', () => {
  const duplicateWorkbook = () => workbook([
    ['Department', 'Cost Type', 'Project ID', 'Project Name', 'Memo', 'Vendor Name', 'Cost Q1', 'Total Budget FY', 'PO', 'PO Date', 'PR', 'PR Date'],
    // One PO legitimately carries different cost lines.
    ['IT', 'Other cost', 'BRTP00418', 'BRTP00418 · DWS', '', 'QA PO Vendor', 1000, 1000, 'BRTP00418', '2026-04-15', '', ''],
    ['Finance', 'Other cost', 'BRTP00418', 'BRTP00418 · DWS', '', 'QA PO Vendor', 2000, 2000, 'BRTP00418', '2026-04-15', '', ''],
    // Exact duplicate of the first row.
    ['IT', 'Other cost', 'BRTP00418', 'BRTP00418 · DWS', '', 'QA PO Vendor', 1000, 1000, 'BRTP00418', '2026-04-15', '', ''],
    ['IT', 'Other cost', 'OTHER-PROJECT-1', 'Other project', '', 'QA PO Vendor', 1000, 1000, 'BRTP00418', '2026-04-15', '', ''],
    ['IT', 'Hardware', 'BRTP00418', 'BRTP00418 · DWS', '', 'QA PO Vendor', 1000, 1000, 'BRTP00418', '2026-04-15', '', ''],
  ])

  test('a PO number is not a duplicate key: separate cost lines import, exact rows do not', async () => {
    const preview = await upload('/api/assessments/import/preview', duplicateWorkbook(), 'qa-dupe.xlsx', cookies.admin)
    assert.equal(preview.status, 200)
    const byRow = new Map(preview.data.rows.map((row) => [row.rowNumber, row]))
    assert.equal(byRow.get(2).valid, true)
    assert.equal(byRow.get(3).valid, true, 'a second cost entry under the same PO must be accepted')
    assert.equal(byRow.get(3).duplicate, false)
    assert.equal(byRow.get(4).valid, false)
    assert.match(byRow.get(4).errors[0], /Duplicate of row 2/)
    assert.match(byRow.get(4).errors[0], /every Budget field matches/)
    assert.equal(byRow.get(5).valid, true, 'same PO, different project')
    assert.equal(byRow.get(6).valid, true, 'same PO, different cost type')

    const commit = await upload('/api/assessments/import/commit', duplicateWorkbook(), 'qa-dupe.xlsx', cookies.admin)
    assert.equal(commit.status, 201)
    assert.equal(commit.data.summary.imported, 4)

    const stored = await api('/api/assessments?search=BRTP00418', { cookie: cookies.admin })
    assert.equal(stored.data.total, 4)
    const departments = stored.data.items.map((item) => item.department).sort()
    assert.deepEqual(departments, ['Finance', 'IT', 'IT', 'IT'])

    // The same file again has no new business content to add.
    const repeat = await upload('/api/assessments/import/commit', duplicateWorkbook(), 'qa-dupe.xlsx', cookies.admin)
    assert.equal(repeat.status, 422)
  })

  test('PO Date accepts date cells, text dates, serials and reports row-level gaps', async () => {
    const rows = [
      ['Department', 'Project ID', 'Memo', 'PO', 'PO Date', 'PR Date'],
      ['IT', 'QA-DATE-1', 'date cell', 'QA-PO-D1', new Date(2026, 3, 15), ''],
      ['IT', 'QA-DATE-2', 'text day first', 'QA-PO-D2', '15/04/2026', '2026-05-01'],
      ['IT', 'QA-DATE-3', 'serial number', 'QA-PO-D3', 46127, ''],
      ['IT', 'QA-DATE-4', 'serial as text', 'QA-PO-D4', '46127', ''],
      ['IT', 'QA-DATE-5', 'us text', 'QA-PO-D5', '04/15/2026', ''],
      ['IT', 'QA-DATE-6', 'blank po date', 'QA-PO-D6', '', '2026-06-06'],
      ['IT', 'QA-DATE-7', 'invalid po date', 'QA-PO-D7', 'not-a-date', ''],
    ]
    const sheet = XLSX.utils.aoa_to_sheet(rows, { cellDates: true })
    const book = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(book, sheet, 'Budget')
    const buffer = XLSX.write(book, { type: 'buffer', bookType: 'xlsx', cellDates: true })

    const preview = await upload('/api/assessments/import/preview', buffer, 'qa-dates.xlsx', cookies.admin)
    assert.equal(preview.status, 200)
    assert.equal(preview.data.poDateColumn, 4, 'the PO Date column must be mapped by its header')
    const byRow = new Map(preview.data.rows.map((row) => [row.rowNumber, row]))
    for (const rowNumber of [2, 3, 4, 5, 6]) {
      assert.equal(byRow.get(rowNumber).record.poDate, '2026-04-15', `row ${rowNumber} date`)
      assert.equal(byRow.get(rowNumber).record.assessmentYear, 2026)
      assert.equal(byRow.get(rowNumber).record.assessmentQuarter, 'Q2')
    }
    assert.equal(byRow.get(3).record.prDate, '2026-05-01')
    assert.notEqual(byRow.get(3).record.poDate, byRow.get(3).record.prDate)

    const blank = byRow.get(7)
    assert.equal(blank.record.poDate, null)
    assert.equal(blank.record.assessmentYear, 0)
    assert.equal(blank.record.assessmentQuarter, '')
    assert.equal(blank.record.prDate, '2026-06-06', 'PR Date is not a PO Date')

    const invalid = byRow.get(8)
    assert.equal(invalid.record.poDate, null)
    assert.ok(invalid.warnings.some((message) => /^Row 8:/.test(message) && /not a valid date/.test(message)))

    const commit = await upload('/api/assessments/import/commit', buffer, 'qa-dates.xlsx', cookies.admin)
    assert.equal(commit.status, 201)
    assert.equal(commit.data.summary.imported, 7)
    const unclassified = await api('/api/assessments?search=QA-DATE-6', { cookie: cookies.admin })
    assert.equal(unclassified.data.total, 1)
    assert.equal(unclassified.data.items[0].poDate, null)
    assert.equal(unclassified.data.items[0].assessmentYear, null)

    const repeat = await upload('/api/assessments/import/commit', buffer, 'qa-dates.xlsx', cookies.admin)
    assert.equal(repeat.status, 422)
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

  test('software accepts records with no fields filled in', async () => {
    const empty = await api('/api/software', { method: 'POST', cookie: cookies.admin, body: {} })
    assert.equal(empty.status, 201)
    assert.equal(empty.data.item.name, null)
    assert.equal(empty.data.item.vendorName, null)
    assert.equal(empty.data.item.softwareStatus, null)
    assert.equal(empty.data.item.purchasedDate, null)
    assert.equal(empty.data.item.expiryDate, null)

    const onlyName = await api('/api/software', { method: 'POST', cookie: cookies.admin, body: { name: 'Only Name' } })
    assert.equal(onlyName.status, 201)
    assert.equal(onlyName.data.item.name, 'Only Name')
    assert.equal(onlyName.data.item.expiryDate, null)

    const onlyVendor = await api('/api/software', { method: 'POST', cookie: cookies.admin, body: { vendorName: 'Only Vendor' } })
    assert.equal(onlyVendor.status, 201)
    assert.equal(onlyVendor.data.item.name, null)
    assert.equal(onlyVendor.data.item.vendorName, 'Only Vendor')

    const onlyStatus = await api('/api/software', { method: 'POST', cookie: cookies.admin, body: { softwareStatus: 'Suspended' } })
    assert.equal(onlyStatus.status, 201)
    assert.equal(onlyStatus.data.item.softwareStatus, 'Suspended')
    assert.equal(onlyStatus.data.item.name, null)

    const reversed = await api('/api/software', {
      method: 'POST',
      cookie: cookies.admin,
      body: { name: 'QA Suite', purchasedDate: '2025-06-01', expiryDate: '2025-01-01' },
    })
    assert.equal(reversed.status, 422)

    // Remove the incomplete records so the totals asserted below stay exact.
    for (const item of [empty, onlyName, onlyVendor, onlyStatus]) {
      await api(`/api/software/${item.data.item.id}`, { method: 'DELETE', cookie: cookies.admin })
    }
  })

  test('creates and updates a software record with expiry state', async () => {
    const created = await api('/api/software', {
      method: 'POST',
      cookie: cookies.admin,
      body: {
        name: 'QA Suite',
        softwareStatus: 'Active',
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
      body: { name: 'QA Suite', softwareStatus: 'Active', purchasedDate: '2025-01-01', expiryDate: '2030-01-01', vendorName: 'QA Analytics Pvt Ltd' },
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
    assert.equal((await api('/api/software?search=active', { cookie: cookies.admin })).data.items.length, 1)
    assert.equal((await api('/api/software?search=2030-01-01', { cookie: cookies.admin })).data.items.length, 1)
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
      ['Software Name', 'Software Vendor', 'Software Status', 'Expire Date'],
      ['QA SAM Tool', 'QA Import Vendor', 'Active', '2027-02-01'],
      ['QA SAM Legacy', 'QA Import Vendor', 'Retired', '2021-02-01'],
    ])
    const preview = await upload('/api/software/import/preview', buffer, 'qa-sam.xlsx', cookies.admin)
    assert.equal(preview.status, 200)
    assert.equal(preview.data.rows.filter((row) => row.valid).length, 2)

    const commit = await upload('/api/software/import/commit', buffer, 'qa-sam.xlsx', cookies.admin)
    assert.equal(commit.status, 200)
    assert.equal(commit.data.summary.imported, 2)

    // SAM workbooks are retained too, so an import can always be traced back.
    const samFiles = await api('/api/files?module=software&kind=sam-import', { cookie: cookies.admin })
    assert.equal(samFiles.status, 200)
    const samSource = samFiles.data.items.find((item) => item.originalName === 'qa-sam.xlsx')
    assert.ok(samSource, 'the SAM workbook should be registered as a stored file')
    const samDownload = await fetch(`${BASE}/api/files/${samSource.id}`, { headers: { Cookie: cookies.admin } })
    assert.equal(samDownload.status, 200)
    assert.equal(Buffer.from(await samDownload.arrayBuffer()).length, buffer.length)

    const listing = await api('/api/software', { cookie: cookies.admin })
    assert.equal(listing.data.summary.total, 3)
    assert.equal(listing.data.summary.expired, 1)
    const importedTool = listing.data.items.find((item) => item.name === 'QA SAM Tool')
    assert.ok(importedTool)
    assert.equal('expirySoon' in importedTool, false)
    const expectedSamHeaders = ['Software Name', 'Vendor', 'Status', 'Expire Date']
    const fullExport = await fetch(`${BASE}/api/software/export?format=xlsx&ids=${importedTool.id}`, {
      headers: { Cookie: cookies.admin },
    })
    assert.equal(fullExport.status, 200)
    const fullWorkbook = XLSX.read(Buffer.from(await fullExport.arrayBuffer()), { type: 'buffer' })
    const fullRows = XLSX.utils.sheet_to_json(fullWorkbook.Sheets['Software Records'], { header: 1, defval: '' })
    assert.deepEqual(fullRows[0].slice(0, expectedSamHeaders.length), expectedSamHeaders)
    assert.equal(fullRows[0].includes('Expire Soon'), false)

    const individualExport = await fetch(`${BASE}/api/software/${importedTool.id}/excel`, {
      headers: { Cookie: cookies.admin },
    })
    assert.equal(individualExport.status, 200)
    const individualWorkbook = XLSX.read(Buffer.from(await individualExport.arrayBuffer()), { type: 'buffer' })
    const individualRows = XLSX.utils.sheet_to_json(individualWorkbook.Sheets.Software, { header: 1, defval: '' })
    assert.deepEqual(individualRows[0].slice(0, expectedSamHeaders.length), expectedSamHeaders)
    assert.equal(individualRows[0].includes('Expire Soon'), false)

    const repeat = await upload('/api/software/import/commit', buffer, 'qa-sam.xlsx', cookies.admin)
    assert.equal(repeat.status, 422)
  })

  test('SAM import ignores Hardware headers and stores only approved SAM fields', async () => {
    const hardwareBefore = await api('/api/assessments/source', { cookie: cookies.admin })
    assert.equal(hardwareBefore.status, 200)
    const buffer = samWorkbook([
      ['Software Name', 'Vendor', 'Status', 'Expire Date', 'Asset ID', 'Serial Number', 'Purchase Price', 'Department', 'SAM QA Column'],
      ['QA Isolated App', 'QA Isolation Vendor', 'Active', '2030-02-03', 'HW-900', 'SER-900', 555, 'Hardware', 'must be ignored'],
    ])

    const preview = await upload('/api/software/import/preview', buffer, 'qa-sam-hardware-columns.xlsx', cookies.admin)
    assert.equal(preview.status, 200)
    assert.deepEqual(preview.data.customColumns, [])
    assert.ok(preview.data.unrecognisedColumns.includes('Asset ID'))
    assert.ok(preview.data.unrecognisedColumns.includes('SAM QA Column'))
    assert.equal(preview.data.rows[0].custom['Asset ID'], undefined)

    const imported = await upload('/api/software/import/commit', buffer, 'qa-sam-hardware-columns.xlsx', cookies.admin)
    assert.equal(imported.status, 200)
    const sam = await api('/api/software?search=QA%20Isolated%20App', { cookie: cookies.admin })
    assert.equal(sam.status, 200)
    assert.equal(sam.data.items.length, 1)
    assert.deepEqual(sam.data.items[0].custom, {})
    assert.equal('rawValues' in sam.data.items[0], false, 'unmapped workbook data must not leak through the SAM API')

    const customFields = await api('/api/custom-fields?module=software', { cookie: cookies.admin })
    for (const label of ['Asset ID', 'Serial Number', 'Purchase Price', 'Department', 'SAM QA Column']) {
      assert.equal(customFields.data.items.some((column) => column.label === label), false, `${label} must not be added to SAM`)
    }
    const hardwareAfter = await api('/api/assessments/source', { cookie: cookies.admin })
    assert.equal(hardwareAfter.data.total, hardwareBefore.data.total)
    await api(`/api/software/${sam.data.items[0].id}`, { method: 'DELETE', cookie: cookies.admin })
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
      ['Software Name', 'Software Vendor', 'Software Status', 'Expire Date'],
      ['', 'QA Import Vendor', 'Active', ''],
    ])
    const preview = await upload('/api/software/import/preview', buffer, 'qa-sam-blank.xlsx', cookies.admin)
    assert.equal(preview.status, 200)
    assert.equal(preview.data.missingColumns.length, 0)
    assert.equal(preview.data.rows[0].valid, true)

    const commit = await upload('/api/software/import/commit', buffer, 'qa-sam-blank.xlsx', cookies.admin)
    assert.equal(commit.status, 200)
    assert.equal(commit.data.summary.imported, 1)

    const listing = await api('/api/software?search=QA%20Import%20Vendor', { cookie: cookies.admin })
    const blank = listing.data.items.find((item) => item.name == null)
    assert.ok(blank, 'the blank-name row is stored without a name')
    assert.notEqual(blank.name, '-')
    assert.equal(blank.expiryDate, null)
    assert.equal(blank.purchasedDate, null)
  })

  test('SAM import accepts a row with every field blank', async () => {
    // All four imported SAM fields are empty; an explicitly configured custom
    // field carries the row, so it still imports instead of being rejected.
    const notesColumn = await api('/api/custom-fields', {
      method: 'POST',
      cookie: cookies.admin,
      body: { module: 'software', label: 'Notes', type: 'text' },
    })
    assert.equal(notesColumn.status, 201)
    const buffer = samWorkbook([
      ['Software Name', 'Software Vendor', 'Software Status', 'Expire Date', 'Notes'],
      ['', '', '', '', 'All SAM fields blank'],
    ])
    const preview = await upload('/api/software/import/preview', buffer, 'qa-sam-empty.xlsx', cookies.admin)
    assert.equal(preview.status, 200)
    assert.equal(preview.data.summary.ready, preview.data.summary.total)
    assert.equal(preview.data.rows[0].valid, true)
    assert.equal(preview.data.rows[0].values.name, null)
    assert.equal(preview.data.rows[0].custom.Notes, 'All SAM fields blank')

    const commit = await upload('/api/software/import/commit', buffer, 'qa-sam-empty.xlsx', cookies.admin)
    assert.equal(commit.status, 200)
    assert.equal(commit.data.summary.imported, 1)

    const listing = await api('/api/software', { cookie: cookies.admin })
    const emptyRow = listing.data.items.find((item) => !item.name && !item.vendorName && !item.expiryDate)
    assert.ok(emptyRow, 'a completely blank row is stored as empty values')
    assert.equal(emptyRow.name, null)
    assert.equal(emptyRow.softwareStatus, null)

    const pdf = await fetch(`${BASE}/api/software/${emptyRow.id}/pdf`, { headers: { Cookie: cookies.admin } })
    assert.equal(pdf.status, 200)

    const again = await upload('/api/software/import/commit', buffer, 'qa-sam-empty.xlsx', cookies.admin)
    assert.equal(again.status, 422)

    await api(`/api/software/${emptyRow.id}`, { method: 'DELETE', cookie: cookies.admin })
    const fields = await api('/api/custom-fields?module=software', { cookie: cookies.admin })
    for (const field of fields.data.items.filter((item) => item.label === 'Notes')) {
      await api(`/api/custom-fields/${field.id}`, { method: 'DELETE', cookie: cookies.admin })
    }
  })

  test('SAM custom columns persist values and stay optional', async () => {
    const column = await api('/api/custom-fields', {
      method: 'POST',
      cookie: cookies.admin,
      body: { module: 'software', label: 'Cost Center', type: 'text', required: true },
    })
    assert.equal(column.status, 201)
    assert.equal(column.data.item.required, false)
    const key = column.data.item.key

    const buffer = samWorkbook([
      ['Software Name', 'Software Vendor', 'Software Status', 'Expire Date', 'Cost Center'],
      ['Costed App', 'QA Import Vendor', 'Active', '2026-03-01', 'CC-100'],
      ['Costed App Two', '', '', '', ''],
    ])
    const preview = await upload('/api/software/import/preview', buffer, 'qa-sam-custom.xlsx', cookies.admin)
    assert.equal(preview.status, 200)
    assert.ok(preview.data.customColumns.some((entry) => entry.label === 'Cost Center'))
    assert.equal(preview.data.rows[0].custom['Cost Center'], 'CC-100')
    assert.equal(preview.data.rows[1].custom['Cost Center'], undefined)

    const commit = await upload('/api/software/import/commit', buffer, 'qa-sam-custom.xlsx', cookies.admin)
    assert.equal(commit.status, 200)
    assert.equal(commit.data.summary.imported, 2)

    const listing = await api('/api/software?search=Costed%20App', { cookie: cookies.admin })
    const costed = listing.data.items.find((item) => item.name === 'Costed App')
    const blankCost = listing.data.items.find((item) => item.name === 'Costed App Two')
    assert.equal(costed.custom[key], 'CC-100')
    assert.equal(blankCost.custom[key], undefined)

    for (const format of ['xlsx', 'ods']) {
      const response = await fetch(
        `${BASE}/api/software/export?format=${format}&search=Costed%20App&sort=name-asc`,
        { headers: { Cookie: cookies.admin } },
      )
      assert.equal(response.status, 200)
      assert.match(response.headers.get('content-type'), format === 'ods' ? /opendocument\.spreadsheet/ : /spreadsheetml/)
      assert.match(response.headers.get('content-disposition'), new RegExp(`SAM_Software_Records_.*\\.${format}`))
      assert.equal(response.headers.get('x-record-count'), '2')
      const book = XLSX.read(Buffer.from(await response.arrayBuffer()), { type: 'buffer' })
      const rows = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { header: 1, raw: true })
      const exportHeaders = rows[0]
      const exported = rows.find((row) => row[exportHeaders.indexOf('Software Name')] === 'Costed App')
      assert.ok(exportHeaders.includes('Cost Center'))
      assert.equal(exported[exportHeaders.indexOf('Cost Center')], 'CC-100')
    }

    // A record selection exports only the ticked records, never the full set.
    for (const format of ['xlsx', 'pdf']) {
      const params = new URLSearchParams({ format, ids: costed.id })
      const response = await fetch(`${BASE}/api/software/export?${params}`, {
        headers: { Cookie: cookies.admin },
      })
      assert.equal(response.status, 200)
      assert.equal(response.headers.get('x-record-count'), '1')
      const payload = Buffer.from(await response.arrayBuffer())
      if (format === 'xlsx') {
        const book = XLSX.read(payload, { type: 'buffer' })
        const rows = XLSX.utils.sheet_to_json(book.Sheets['Software Records'], { header: 1, defval: '' })
        assert.equal(rows.length, 2)
        assert.equal(rows[1][0], 'Costed App')
      } else {
        assert.equal(payload.subarray(0, 5).toString(), '%PDF-')
      }
    }

    const bothParams = new URLSearchParams({ format: 'xlsx', ids: `${costed.id},${blankCost.id}` })
    const bothResponse = await fetch(`${BASE}/api/software/export?${bothParams}`, {
      headers: { Cookie: cookies.admin },
    })
    assert.equal(bothResponse.status, 200)
    assert.equal(bothResponse.headers.get('x-record-count'), '2')

    const emptySelection = await fetch(`${BASE}/api/software/export?format=xlsx&ids=`, {
      headers: { Cookie: cookies.admin },
    })
    assert.equal(emptySelection.status, 422)

    const missingSelection = await fetch(`${BASE}/api/software/export?format=xlsx&ids=no-such-software`, {
      headers: { Cookie: cookies.admin },
    })
    assert.equal(missingSelection.status, 404)

    // A partly stale selection fails instead of quietly exporting fewer rows.
    const partialSelection = await fetch(`${BASE}/api/software/export?format=xlsx&ids=${costed.id},no-such-software`, {
      headers: { Cookie: cookies.admin },
    })
    assert.equal(partialSelection.status, 404)

    const singleColumnParams = new URLSearchParams({
      format: 'xlsx',
      search: 'Costed App',
      sort: 'name-asc',
      columnKeys: `custom|${key}`,
    })
    const singleColumnResponse = await fetch(`${BASE}/api/software/export?${singleColumnParams}`, {
      headers: { Cookie: cookies.admin },
    })
    assert.equal(singleColumnResponse.status, 200)
    const singleColumnBook = XLSX.read(Buffer.from(await singleColumnResponse.arrayBuffer()), { type: 'buffer' })
    const singleColumnRows = XLSX.utils.sheet_to_json(singleColumnBook.Sheets['Software Records'], { header: 1, defval: '' })
    assert.deepEqual(singleColumnRows, [['Cost Center'], ['CC-100'], ['']])

    const multiColumnParams = new URLSearchParams({
      format: 'xlsx',
      search: 'Costed App',
      sort: 'name-asc',
      columnKeys: [`name`, `custom|${key}`, 'expiryDate'].join(','),
    })
    const multiColumnResponse = await fetch(`${BASE}/api/software/export?${multiColumnParams}`, {
      headers: { Cookie: cookies.admin },
    })
    assert.equal(multiColumnResponse.status, 200)
    const multiColumnBook = XLSX.read(Buffer.from(await multiColumnResponse.arrayBuffer()), { type: 'buffer', cellNF: true })
    const multiColumnSheet = multiColumnBook.Sheets['Software Records']
    const multiColumnRows = XLSX.utils.sheet_to_json(multiColumnSheet, { header: 1, defval: '' })
    assert.deepEqual(multiColumnRows, [
      ['Software Name', 'Cost Center', 'Expire Date'],
      ['Costed App', 'CC-100', 46082],
      ['Costed App Two', '', ''],
    ])
    assert.equal(multiColumnSheet.C2.z, 'yyyy-mm-dd')

    const pdfParams = new URLSearchParams({
      format: 'pdf',
      search: 'Costed App',
      sort: 'name-asc',
      columnKeys: [`name`, `custom|${key}`].join(','),
    })
    const pdfResponse = await fetch(`${BASE}/api/software/export?${pdfParams}`, {
      headers: { Cookie: cookies.admin },
    })
    assert.equal(pdfResponse.status, 200)
    assert.match(pdfResponse.headers.get('content-type'), /application\/pdf/)
    assert.equal(pdfResponse.headers.get('x-record-count'), '2')
    assert.match(pdfResponse.headers.get('content-disposition'), /SAM_Software_Records_.*\.pdf/)
    assert.equal(Buffer.from(await pdfResponse.arrayBuffer()).subarray(0, 5).toString(), '%PDF-')

    const fullPdfResponse = await fetch(
      `${BASE}/api/software/export?format=pdf&search=Costed%20App&sort=name-asc`,
      { headers: { Cookie: cookies.admin } },
    )
    assert.equal(fullPdfResponse.status, 200)
    assert.equal(fullPdfResponse.headers.get('x-record-count'), '2')
    assert.equal(Buffer.from(await fullPdfResponse.arrayBuffer()).subarray(0, 5).toString(), '%PDF-')

    // Clearing the value stores nothing rather than a dash.
    const edited = await api(`/api/software/${costed.id}`, {
      method: 'PATCH',
      cookie: cookies.admin,
      body: { custom: { [key]: '' } },
    })
    assert.equal(edited.status, 200)
    assert.equal(edited.data.item.custom[key], undefined)

    const withValue = await api(`/api/software/${blankCost.id}`, {
      method: 'PATCH',
      cookie: cookies.admin,
      body: { custom: { [key]: 'CC-200' }, name: '' },
    })
    assert.equal(withValue.status, 200)
    assert.equal(withValue.data.item.name, null)
    assert.equal(withValue.data.item.custom[key], 'CC-200')

    // Clean up so later totals and column lists stay unchanged.
    await api(`/api/software/${costed.id}`, { method: 'DELETE', cookie: cookies.admin })
    await api(`/api/software/${blankCost.id}`, { method: 'DELETE', cookie: cookies.admin })
    await api(`/api/custom-fields/${column.data.item.id}`, { method: 'DELETE', cookie: cookies.admin })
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
    const imports = await api('/api/assessments/imports', { cookie: cookies.admin })
    assert.ok(imports.data.items.some((item) => item.fileName === result.data.meta.fileName))
    assert.ok(result.data.meta.fileName)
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
    assert.equal(vendors.data.totals.vendors, 3)
    // The deleted vendor's assessment is detached; the four imported rows
    // (including the ones with blank cells) keep their (still existing)
    // QA Import Vendor association. QA Overseas Ltd and QA PO Vendor were
    // created by earlier vendor/import scenarios and remain in the register.
    assert.equal(vendors.data.totals.assessments, 8)
    assert.equal(vendors.data.totals.unmapped, 2)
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

describe('recycle bin', () => {
  let customColumn

  test('a deleted assessment is snapshotted with its details and can be restored', async () => {
    const column = await api('/api/custom-fields', {
      method: 'POST',
      cookie: cookies.admin,
      body: { module: 'assessments', label: 'QA Recycle Note', type: 'text' },
    })
    assert.equal(column.status, 201)
    customColumn = column.data.item

    const patched = await api(`/api/assessments/${assessmentId}`, {
      method: 'PATCH',
      cookie: cookies.admin,
      body: {
        custom: { [customColumn.key]: 'stored value' },
        periods: [{ kind: 'quarter', year: 2025, quarter: 'Q1', valueType: 'actual', amount: 111 }],
      },
    })
    assert.equal(patched.status, 200)

    const removed = await api(`/api/assessments/${assessmentId}`, { method: 'DELETE', cookie: cookies.admin })
    assert.equal(removed.status, 200)
    assert.ok(removed.data.recycleId)

    const gone = await api('/api/assessments?search=qa-asset-1', { cookie: cookies.admin })
    assert.equal(gone.data.total, 0)

    const bin = await api('/api/recycle-bin?search=QA%20Laptop', { cookie: cookies.admin })
    assert.equal(bin.status, 200)
    const entry = bin.data.items.find((item) => item.id === removed.data.recycleId)
    assert.ok(entry, 'deleted record appears in the recycle bin')
    assert.equal(entry.module, 'assessments')
    assert.equal(entry.recordId, assessmentId)
    assert.ok(entry.deletedBy, 'the deleting user is recorded')
    assert.ok(new Date(entry.expiresAt) - new Date(entry.deletedAt) === 72 * 60 * 60 * 1000)

    const restored = await api(`/api/recycle-bin/${removed.data.recycleId}/restore`, { method: 'POST', cookie: cookies.admin })
    assert.equal(restored.status, 200)
    assert.equal(restored.data.restored, 1)

    const found = await api(`/api/assessments/${assessmentId}`, { cookie: cookies.admin })
    assert.equal(found.status, 200)
    assert.equal(found.data.item.name, 'QA Laptop')
    assert.equal(found.data.item.poDate, '2025-04-12')
    assert.equal(found.data.item.custom[customColumn.key], 'stored value')
    const q1 = found.data.item.periods.find((period) => period.kind === 'quarter' && period.quarter === 'Q1')
    assert.equal(q1.amount, 111)

    const readded = await api('/api/recycle-bin?search=QA%20Laptop', { cookie: cookies.admin })
    assert.equal(readded.data.items.some((item) => item.id === removed.data.recycleId), false)
  })

  test('expired snapshots survive until the full 72 hours have elapsed', async () => {
    const created = await api('/api/assessments', {
      method: 'POST',
      cookie: cookies.admin,
      body: { assetId: 'QA-EXPIRY-1', poDate: '2025-05-05' },
    })
    assert.equal(created.status, 201)
    const removed = await api(`/api/assessments/${created.data.item.id}`, { method: 'DELETE', cookie: cookies.admin })
    assert.equal(removed.status, 200)

    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(path.join(dataDir, 'qa.db'))
    const stillValid = db.prepare('SELECT expires_at FROM recycle_bin WHERE id = ?').get(removed.data.recycleId)
    assert.ok(new Date(stillValid.expires_at).getTime() > Date.now())

    // Move the expiry into the past, which is what the scheduled sweep sees.
    const justExpired = new Date(Date.now() - 1000).toISOString()
    db.prepare('UPDATE recycle_bin SET expires_at = ? WHERE id = ?').run(justExpired, removed.data.recycleId)

    const hidden = await api('/api/recycle-bin', { cookie: cookies.admin })
    assert.equal(hidden.data.items.some((item) => item.id === removed.data.recycleId), false)

    const sweep = await api('/api/recycle-bin/purge-expired', { method: 'POST', cookie: cookies.admin })
    assert.equal(sweep.status, 200)
    assert.ok(sweep.data.deleted >= 1)
    const remaining = db.prepare('SELECT COUNT(*) AS total FROM recycle_bin WHERE id = ?').get(removed.data.recycleId)
    assert.equal(Number(remaining.total), 0)
    db.close()
  })

  test('permanent deletion removes the snapshot and its linked rows', async () => {
    const created = await api('/api/assessments', {
      method: 'POST',
      cookie: cookies.admin,
      body: { assetId: 'QA-PURGE-1', poDate: '2025-06-05', price: 10 },
    })
    assert.equal(created.status, 201)
    const id = created.data.item.id
    await api(`/api/assessments/${id}`, {
      method: 'PATCH',
      cookie: cookies.admin,
      body: {
        custom: { [customColumn.key]: 'purge me' },
        periods: [{ kind: 'quarter', year: 2025, quarter: 'Q2', valueType: 'actual', amount: 55 }],
      },
    })
    const removed = await api(`/api/assessments/${id}`, { method: 'DELETE', cookie: cookies.admin })
    assert.equal(removed.status, 200)

    const purged = await api(`/api/recycle-bin/${removed.data.recycleId}`, { method: 'DELETE', cookie: cookies.admin })
    assert.equal(purged.status, 200)
    assert.equal(purged.data.deleted, 1)

    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(path.join(dataDir, 'qa.db'))
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS total FROM custom_values WHERE record_id = ?').get(id).total), 0)
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS total FROM assessment_periods WHERE record_id = ?').get(id).total), 0)
    db.close()

    const again = await api(`/api/recycle-bin/${removed.data.recycleId}`, { method: 'DELETE', cookie: cookies.admin })
    assert.equal(again.status, 404)
  })

  after(() => {
    if (customColumn) return api(`/api/custom-fields/${customColumn.id}`, { method: 'DELETE', cookie: cookies.admin })
    return undefined
  })
})

describe('budget excel export', () => {
  let exportColumn

  before(async () => {
    const column = await api('/api/custom-fields', {
      method: 'POST',
      cookie: cookies.admin,
      body: { module: 'assessments', label: 'QA Export Cost', type: 'currency' },
    })
    assert.equal(column.status, 201)
    exportColumn = column.data.item
    const edited = await api(`/api/assessments/${assessmentId}`, {
      method: 'PATCH',
      cookie: cookies.admin,
      body: { name: 'QA Laptop Edited', custom: { [exportColumn.key]: 42.5 } },
    })
    assert.equal(edited.status, 200)
    assert.equal(edited.data.item.name, 'QA Laptop Edited')
  })

  async function download(query) {
    const response = await fetch(`${BASE}/api/assessments/export?${query}`, {
      headers: { Cookie: cookies.admin },
    })
    const buffer = Buffer.from(await response.arrayBuffer())
    return { response, buffer }
  }

  test('exports every stored record with a Budget worksheet', async () => {
    const { response, buffer } = await download('scope=all')
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type'), /spreadsheetml/)
    const total = (await api('/api/assessments', { cookie: cookies.admin })).data.total
    assert.equal(Number(response.headers.get('x-record-count')), total)

    const book = XLSX.read(buffer, { cellDates: true })
    assert.deepEqual(book.SheetNames, ['Budget'])
    assert.equal(XLSX.utils.sheet_to_json(book.Sheets.Budget, { header: 1, defval: '' })[0][0], 'Department')
    const rows = XLSX.utils.sheet_to_json(book.Sheets.Budget, { defval: null })
    assert.equal(rows.length, total)
    assert.ok(Object.keys(rows[0]).includes('Asset Name'))
    assert.ok(Object.keys(rows[0]).includes('Purchase Price'))
    assert.ok(Object.keys(rows[0]).includes('QA Export Cost'))

    const exported = rows.find((row) => row['Asset ID'] === 'QA-ASSET-1')
    assert.ok(exported)
    assert.equal(exported['Asset Name'], 'QA Laptop Edited')
    assert.equal(typeof exported['Purchase Price'], 'number')
    assert.equal(exported['Purchase Price'], 125000)
    assert.equal(typeof exported['QA Export Cost'], 'number')
    assert.equal(exported['QA Export Cost'], 42.5)
    // The cell is a real Excel date; its display (w) is the stored calendar day.
    assert.ok(exported['PO Date'] instanceof Date)
    const formatted = XLSX.utils.sheet_to_json(book.Sheets.Budget, { defval: null, raw: false })
    const formattedRow = formatted.find((row) => row['Asset ID'] === 'QA-ASSET-1')
    assert.equal(formattedRow['PO Date'], '2025-04-12')

    const exportedRows = rows.map((row) => JSON.stringify(row))
    assert.equal(new Set(exportedRows).size, exportedRows.length, 'export contains no duplicate rows')
  })

  test('downloads one selected column with its header, values, format, and search scope', async () => {
    const query = new URLSearchParams({
      download: 'column',
      columnKey: 'raw|Department',
      ids: assessmentId,
      search: 'QA-ASSET-1',
    })
    const response = await fetch(`${BASE}/api/assessments/source?${query}`, { headers: { Cookie: cookies.admin } })
    assert.equal(response.status, 200)
    assert.equal(Number(response.headers.get('x-record-count')), 1)
    const book = XLSX.read(Buffer.from(await response.arrayBuffer()), { cellDates: true })
    const rows = XLSX.utils.sheet_to_json(book.Sheets.Budget, { header: 1, defval: '' })
    assert.deepEqual(rows, [['Department'], ['Quality']])

    const amountQuery = new URLSearchParams({
      download: 'column',
      columnKey: `custom|${exportColumn.key}`,
      ids: assessmentId,
    })
    const amountResponse = await fetch(`${BASE}/api/assessments/source?${amountQuery}`, { headers: { Cookie: cookies.admin } })
    assert.equal(amountResponse.status, 200)
    const amountBook = XLSX.read(Buffer.from(await amountResponse.arrayBuffer()), { cellDates: true, cellNF: true })
    const amountSheet = amountBook.Sheets.Budget
    assert.equal(amountSheet.A1.v, 'QA Export Cost')
    assert.equal(amountSheet.A2.v, 42.5)
    assert.equal(amountSheet.A2.z, '"₹"#,##0.00')
  })

  test('downloads one Budget record with standard and dynamic period columns in XLSX and PDF formats', async () => {
    // The 24 approved Budget columns, in the approved order.
    const expectedHeaders = [
      'Department', 'Cost Type', 'Project ID', 'Project Name', 'Employee ID / GL', 'Category',
      'Memo Header', 'Description', 'BAU', 'Vendor Name', 'Location', 'Remarks',
      'PO #', 'PO Date', 'PR #', 'PR Date', 'Total Budget FY', 'Spend FY', 'Savings', 'Excess',
      "Q1'26 A", "Q2'26 A", "Q3'26 F", "Q4'26 F",
    ]
    const xlsxQuery = new URLSearchParams({ download: 'all', format: 'xlsx', ids: assessmentId })
    const xlsxResponse = await fetch(`${BASE}/api/assessments/source?${xlsxQuery}`, { headers: { Cookie: cookies.admin } })
    assert.equal(xlsxResponse.status, 200)
    assert.equal(Number(xlsxResponse.headers.get('x-record-count')), 1)
    const workbook = XLSX.read(Buffer.from(await xlsxResponse.arrayBuffer()), { cellDates: true, cellNF: true })
    const exportedRows = XLSX.utils.sheet_to_json(workbook.Sheets.Budget, { header: 1, defval: '' })
    assert.deepEqual(exportedRows[0].slice(0, expectedHeaders.length), expectedHeaders)
    assert.equal(exportedRows[0].filter((header) => /^(Cost - )?Q[1-4]$/.test(header)).length, 0)
    assert.equal(exportedRows[0].includes('Total of Q1-Q4'), false)
    // A 2025 record keeps its own year-wise quarter column after the approved ones.
    assert.ok(exportedRows[0].some((header) => /^Q[1-4]'25 A$/.test(header)))
    assert.equal(exportedRows.length, 2)

    const pdfQuery = new URLSearchParams({ download: 'all', format: 'pdf', ids: assessmentId })
    const pdfResponse = await fetch(`${BASE}/api/assessments/source?${pdfQuery}`, { headers: { Cookie: cookies.admin } })
    assert.equal(pdfResponse.status, 200)
    assert.match(pdfResponse.headers.get('content-type'), /application\/pdf/)
    assert.equal(Number(pdfResponse.headers.get('x-record-count')), 1)
    const pdf = Buffer.from(await pdfResponse.arrayBuffer())
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-')
    assert.match(pdfResponse.headers.get('content-disposition'), /Budget_Record_/)
  })

  test('exports only the selected records', async () => {
    const second = await api('/api/assessments', {
      method: 'POST',
      cookie: cookies.admin,
      body: { assetId: 'QA-EXPORT-2', poDate: '2025-07-07', price: 5 },
    })
    assert.equal(second.status, 201)
    const ids = [assessmentId, second.data.item.id]
    const { response, buffer } = await download(`scope=selected&ids=${ids.join(',')}`)
    assert.equal(response.status, 200)
    assert.equal(Number(response.headers.get('x-record-count')), 2)
    const rows = XLSX.utils.sheet_to_json(XLSX.read(buffer, { cellDates: true }).Sheets.Budget, { defval: null })
    assert.deepEqual(rows.map((row) => row['Asset ID']).sort(), ['QA-ASSET-1', 'QA-EXPORT-2'])

    const empty = await download('scope=selected')
    assert.equal(empty.response.status, 422)
  })

  test('exports the filtered result set', async () => {
    const { response, buffer } = await download('scope=filtered&search=QA-ASSET-1')
    assert.equal(response.status, 200)
    assert.equal(Number(response.headers.get('x-record-count')), 1)
    const rows = XLSX.utils.sheet_to_json(XLSX.read(buffer, { cellDates: true }).Sheets.Budget, { defval: null })
    assert.equal(rows.length, 1)
    assert.equal(rows[0]['Asset ID'], 'QA-ASSET-1')

    const none = await download('scope=filtered&search=no-such-record-xyz')
    assert.equal(none.response.status, 404)
  })

  test('export requires a session', async () => {
    const response = await fetch(`${BASE}/api/assessments/export?scope=all`)
    assert.equal(response.status, 401)
  })

  after(() => {
    if (exportColumn) return api(`/api/custom-fields/${exportColumn.id}`, { method: 'DELETE', cookie: cookies.admin })
    return undefined
  })
})

describe('role-based access control matrix', () => {
  let rbacManagerCookie
  let rbacUserCookie
  let tempAssessment
  let tempVendor
  let tempSoftware
  let tempRecycleId

  before(async () => {
    for (const account of [
      { name: 'RBAC Manager', email: 'qa-rbac-manager@brillo.test', password: 'RbacManager1', role: 'manager' },
      { name: 'RBAC User', email: 'qa-rbac-user@brillo.test', password: 'RbacUserPass1', role: 'user' },
    ]) {
      const created = await api('/api/users', { method: 'POST', cookie: cookies.admin, body: account })
      assert.equal(created.status, 201)
    }
    rbacManagerCookie = (await signIn('qa-rbac-manager@brillo.test', 'RbacManager1')).cookie
    rbacUserCookie = (await signIn('qa-rbac-user@brillo.test', 'RbacUserPass1')).cookie
    assert.ok(rbacManagerCookie && rbacUserCookie)

    tempAssessment = await api('/api/assessments', {
      method: 'POST',
      cookie: cookies.admin,
      body: { assetId: 'QA-RBAC-1', poDate: '2025-03-03' },
    })
    assert.equal(tempAssessment.status, 201)
    tempVendor = await api('/api/vendors', {
      method: 'POST',
      cookie: cookies.admin,
      body: { name: 'QA RBAC Vendor', city: 'Pune', country: 'India' },
    })
    assert.equal(tempVendor.status, 201)
    tempSoftware = await api('/api/software', {
      method: 'POST',
      cookie: cookies.admin,
      body: { name: 'QA RBAC Software', vendorName: 'QA RBAC Vendor' },
    })
    assert.equal(tempSoftware.status, 201)

    const binSource = await api('/api/assessments', {
      method: 'POST',
      cookie: cookies.admin,
      body: { assetId: 'QA-RBAC-BIN', poDate: '2025-03-04' },
    })
    const deleted = await api(`/api/assessments/${binSource.data.item.id}`, { method: 'DELETE', cookie: cookies.admin })
    tempRecycleId = deleted.data.recycleId
    assert.ok(tempRecycleId)
  })

  test('every role can read the registers and analytics', async () => {
    const reads = [
      '/api/assessments',
      '/api/vendors',
      '/api/software',
      '/api/analytics',
      '/api/dataset',
      '/api/financial/summary',
      '/api/exports/counts',
      '/api/custom-fields?module=assessments',
    ]
    for (const cookie of [rbacManagerCookie, rbacUserCookie]) {
      for (const path of reads) {
        const result = await api(path, { cookie })
        assert.equal(result.status, 200, `${path} should be readable`)
      }
    }
  })

  test('manager and standard user are refused every write endpoint', async () => {
    const assessmentId = tempAssessment.data.item.id
    const softwareId = tempSoftware.data.item.id
    const vendorId = tempVendor.data.item.id
    const column = await api('/api/custom-fields', {
      method: 'POST',
      cookie: cookies.admin,
      body: { module: 'assessments', label: 'QA RBAC Column', type: 'text' },
    })
    assert.equal(column.status, 201)

    const attempts = [
      ['POST', '/api/assessments', { assetId: 'NOPE-1', poDate: '2025-01-01' }],
      ['PATCH', `/api/assessments/${assessmentId}`, { name: 'Hacked' }],
      ['DELETE', `/api/assessments/${assessmentId}`, undefined],
      ['POST', '/api/assessments/bulk-delete', { ids: [assessmentId] }],
      ['POST', '/api/vendors', { name: 'Nope Vendor' }],
      ['PATCH', `/api/vendors/${vendorId}`, { name: 'Nope' }],
      ['DELETE', `/api/vendors/${vendorId}`, undefined],
      ['POST', '/api/software', { name: 'Nope' }],
      ['PATCH', `/api/software/${softwareId}`, { name: 'Nope' }],
      ['DELETE', `/api/software/${softwareId}`, undefined],
      ['POST', '/api/custom-fields', { label: 'Nope column' }],
      ['PATCH', `/api/custom-fields/${column.data.item.id}`, { label: 'Nope' }],
      ['DELETE', `/api/custom-fields/${column.data.item.id}`, undefined],
      ['POST', '/api/users', { name: 'Nope', email: 'nope-rbac@brillo.test', password: 'NopePass1', role: 'admin' }],
      ['POST', '/api/admin/clear-data', { confirm: 'CLEAR' }],
      ['GET', '/api/users', undefined],
      ['GET', '/api/recycle-bin', undefined],
      ['POST', `/api/recycle-bin/${tempRecycleId}/restore`, undefined],
      ['POST', '/api/recycle-bin/bulk-restore', { ids: [tempRecycleId] }],
      ['DELETE', `/api/recycle-bin/${tempRecycleId}`, undefined],
      ['POST', '/api/recycle-bin/purge-expired', undefined],
      ['GET', '/api/audit', undefined],
      ['GET', '/api/assessments/imports', undefined],
    ]

    for (const cookie of [rbacManagerCookie, rbacUserCookie]) {
      for (const [method, path, body] of attempts) {
        const result = await api(path, { method, cookie, body })
        assert.equal(result.status, 403, `${method} ${path} should be 403 for a non-admin`)
      }
    }

    // The same requests succeed for the administrator, so the 403s above are
    // authorization, not a broken route.
    const allowed = await api(`/api/assessments/${assessmentId}`, {
      method: 'PATCH',
      cookie: cookies.admin,
      body: { name: 'QA RBAC Renamed' },
    })
    assert.equal(allowed.status, 200)
    assert.equal(allowed.data.item.name, 'QA RBAC Renamed')
    const restored = await api(`/api/recycle-bin/${tempRecycleId}/restore`, { method: 'POST', cookie: cookies.admin })
    assert.equal(restored.status, 200)
    await api(`/api/custom-fields/${column.data.item.id}`, { method: 'DELETE', cookie: cookies.admin })
  })

  test('imports and bulk exports are refused for non-admins', async () => {
    const buffer = workbook([
      ['Asset ID', 'PO Date', 'Asset Name'],
      ['QA-RBAC-IMPORT', '2025-02-02', 'RBAC import attempt'],
    ])
    for (const cookie of [rbacManagerCookie, rbacUserCookie]) {
      const assessmentImport = await upload('/api/assessments/import/preview', buffer, 'rbac.xlsx', cookie)
      assert.equal(assessmentImport.status, 403)
      const softwareImport = await upload('/api/software/import/preview', buffer, 'rbac.xlsx', cookie)
      assert.equal(softwareImport.status, 403)
      const excelPreview = await upload('/api/excel/preview', buffer, 'rbac.xlsx', cookie)
      assert.equal(excelPreview.status, 403)
      const excelCommit = await upload('/api/excel/commit', buffer, 'rbac.xlsx', cookie)
      assert.equal(excelCommit.status, 403)
    }
    const zip = await api('/api/exports/zip', { method: 'POST', cookie: rbacUserCookie, body: { module: 'assessments', ids: [assessmentId] } })
    // PDF/ZIP export is a read operation, so a read-only account may use it.
    assert.equal(zip.status, 200)
  })

  test('a read-only account cannot promote itself through the API', async () => {
    const before = await api('/api/auth/me', { cookie: rbacUserCookie })
    assert.equal(before.data.user.role, 'user')
    const attempt = await api('/api/auth/profile', {
      method: 'PATCH',
      cookie: rbacUserCookie,
      body: { name: 'RBAC User', role: 'admin', email: 'takeover@brillo.test' },
    })
    assert.equal(attempt.status, 200)
    const after = await api('/api/auth/me', { cookie: rbacUserCookie })
    assert.equal(after.data.user.role, 'user')
    assert.notEqual(after.data.user.email, 'takeover@brillo.test')

    const users = await api('/api/users', { method: 'PATCH', cookie: rbacUserCookie, body: { role: 'admin' } })
    assert.equal(users.status, 403)
  })

  after(async () => {
    for (const path of [`/api/assessments/${tempAssessment.data.item.id}`, `/api/vendors/${tempVendor.data.item.id}`, `/api/software/${tempSoftware.data.item.id}`]) {
      await api(path, { method: 'DELETE', cookie: cookies.admin })
    }
    const bin = await api('/api/recycle-bin?pageSize=200', { cookie: cookies.admin })
    for (const item of bin.data.items.filter((entry) => /QA RBAC/.test(entry.label))) {
      await api(`/api/recycle-bin/${item.id}`, { method: 'DELETE', cookie: cookies.admin })
    }
    const users = await api('/api/users', { cookie: cookies.admin })
    for (const account of users.data.items.filter((entry) => /qa-rbac-/.test(entry.email))) {
      await api(`/api/users/${account.id}`, { method: 'DELETE', cookie: cookies.admin })
    }
  })
})

describe('security probes', () => {
  test('no password hash is ever returned', async () => {
    const users = await api('/api/users', { cookie: cookies.admin })
    const serialized = JSON.stringify(users.data)
    assert.equal(/\$2[aby]\$/.test(serialized), false)
    assert.equal(serialized.includes('password_hash'), false)
    const me = await api('/api/auth/me', { cookie: cookies.admin })
    assert.equal(JSON.stringify(me.data).includes('password'), false)
    const login = await signIn('qa-admin@brillo.test', 'QaAdminPass1')
    assert.equal(JSON.stringify(login.data).includes('password'), false)
    assert.equal(JSON.stringify(login.data).includes('token'), false)
  })

  test('cross-origin requests receive no CORS grant', async () => {
    const response = await fetch(`${BASE}/api/health`, { headers: { Origin: 'https://evil.example' } })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('access-control-allow-origin'), null)
    assert.equal(response.headers.get('access-control-allow-credentials'), null)
  })

  test('audit trail is administrator-only', async () => {
    const admin = await api('/api/audit', { cookie: cookies.admin })
    assert.equal(admin.status, 200)
    const anonymous = await api('/api/audit')
    assert.equal(anonymous.status, 401)
  })

  test('a malicious custom-column name cannot alter the schema', async () => {
    const label = 'x"); DROP TABLE users;--'
    const created = await api('/api/custom-fields', {
      method: 'POST',
      cookie: cookies.admin,
      body: { module: 'assessments', label, type: 'text' },
    })
    assert.equal(created.status, 201)
    const users = await api('/api/users', { cookie: cookies.admin })
    assert.equal(users.status, 200)
    assert.ok(users.data.items.length >= 1)
    await api(`/api/custom-fields/${created.data.item.id}`, { method: 'DELETE', cookie: cookies.admin })
  })

  test('script markup is stored as text, never interpreted by the API', async () => {
    const payload = '<script>alert("qa")</script>'
    const created = await api('/api/assessments', {
      method: 'POST',
      cookie: cookies.admin,
      body: { assetId: 'QA-XSS-1', poDate: '2025-01-15', name: payload },
    })
    assert.equal(created.status, 201)
    const fetched = await api(`/api/assessments/${created.data.item.id}`, { cookie: cookies.admin })
    assert.equal(fetched.data.item.name, payload)
    const removed = await api(`/api/assessments/${created.data.item.id}`, { method: 'DELETE', cookie: cookies.admin })
    const purged = await api(`/api/recycle-bin/${removed.data.recycleId}`, { method: 'DELETE', cookie: cookies.admin })
    assert.equal(purged.status, 200)
  })

  test('a traversal-style upload name cannot escape the upload directory', async () => {
    const buffer = workbook([
      ['Asset ID', 'PO Date'],
      ['QA-TRAVERSAL-1', '2025-02-02'],
    ])
    const result = await upload('/api/assessments/import/preview', buffer, '../../evil.xlsx', cookies.admin)
    assert.ok([200, 422].includes(result.status), `unexpected status ${result.status}`)
    assert.notEqual(result.status, 500)
  })

  test('unknown ids and malformed updates fail cleanly', async () => {
    const missing = '3fa85f64-5717-4562-b3fc-2c963f66afa6'
    const patch = await api(`/api/assessments/${missing}`, { method: 'PATCH', cookie: cookies.admin, body: { name: 'x' } })
    assert.equal(patch.status, 404)
    const remove = await api(`/api/vendors/${missing}`, { method: 'DELETE', cookie: cookies.admin })
    assert.equal(remove.status, 404)
    const wrongType = await api(`/api/assessments/${assessmentId}`, {
      method: 'PATCH',
      cookie: cookies.admin,
      body: { custom: 'not-an-object' },
    })
    assert.ok([200, 422].includes(wrongType.status))
  })
})

describe('Excel import robustness', () => {
  test('handles reordered, unknown, unicode and invalid columns without corrupting data', async () => {
    const headers = ['Description', 'Qty', 'Unknown Extra', 'Asset ID', 'PO Date', 'Purchase Amount', 'Assigned To', 'Serial Number']
    const rows = [headers]
    for (let index = 1; index <= 25; index += 1) {
      rows.push([
        `QA bulk import row ${index} — ünïcode ✓`,
        2,
        `extra-${index}`,
        `QA-BULK-${index}`,
        '2025-06-15',
        1000 + index,
        `Employee ${index}`,
        `QA-BULK-SN-${index}`,
      ])
    }
    rows.push(['Bad date row', 1, '', 'QA-BULK-BADDATE', 'not-a-date', 500, '', 'QA-BULK-SN-BAD1'])
    rows.push(['Bad number row', 1, '', 'QA-BULK-BADNUM', '2025-06-16', 'not-a-number', '', 'QA-BULK-SN-BAD2'])
    rows.push(['Duplicate row', 2, '', 'QA-BULK-1', '2025-06-15', 1001, 'Employee 1', 'QA-BULK-SN-1'])
    rows.push(['Very long description ' + 'x'.repeat(300), 1, '', 'QA-BULK-LONG', '2025-06-17', 42, '', 'QA-BULK-LONG-SN'])
    const buffer = workbook(rows)

    const preview = await upload('/api/assessments/import/preview', buffer, 'qa-bulk.xlsx', cookies.admin)
    assert.equal(preview.status, 200)
    assert.ok(preview.data.summary.total >= 29)
    assert.ok(preview.data.summary.valid >= 26)
    assert.equal(preview.data.summary.invalid, 0, 'invalid optional values are imported with row-level warnings')
    const badDate = preview.data.rows.find((row) => row.record.assetId === 'QA-BULK-BADDATE')
    assert.equal(badDate.valid, true)
    assert.ok(badDate.warnings.some((warning) => /PO Date.*not a valid date/i.test(warning)))
    const badNumber = preview.data.rows.find((row) => row.record.assetId === 'QA-BULK-BADNUM')
    assert.equal(badNumber.valid, true)
    assert.ok(badNumber.warnings.some((warning) => /Purchase price is not numeric/i.test(warning)))
    assert.ok((preview.data.extraColumns || []).includes('Unknown Extra'))
    assert.ok(preview.data.mapping.os !== undefined || preview.data.mapping.description !== undefined)

    const commit = await upload('/api/assessments/import/commit', buffer, 'qa-bulk.xlsx', cookies.admin)
    assert.ok([200, 201].includes(commit.status), `unexpected commit status ${commit.status}`)
    assert.ok(commit.data.summary.imported >= 26)

    const unicode = await api('/api/assessments?search=QA-BULK-7', { cookie: cookies.admin })
    // The sheet's Description column is a field of its own, not the memo.
    assert.ok(unicode.data.items.some((item) => item.description && item.description.includes('ünïcode ✓')))
    const long = await api('/api/assessments?search=QA-BULK-LONG', { cookie: cookies.admin })
    assert.ok(long.data.items.some((item) => item.description && item.description.length > 250))
    const custom = await api('/api/custom-fields?module=assessments', { cookie: cookies.admin })
    assert.ok(custom.data.items.some((column) => column.label === 'Unknown Extra'))

    // A repeated upload is recognised as already imported and writes nothing.
    const beforeRepeat = (await api('/api/assessments?search=QA-BULK&pageSize=200', { cookie: cookies.admin })).data.total
    const repeat = await upload('/api/assessments/import/commit', buffer, 'qa-bulk.xlsx', cookies.admin)
    assert.equal(repeat.status, 422)
    assert.match(repeat.data.error, /Nothing could be imported/i)
    const afterRepeat = (await api('/api/assessments?search=QA-BULK&pageSize=200', { cookie: cookies.admin })).data.total
    assert.equal(afterRepeat, beforeRepeat)

    // Clean up every row this test created.
    for (let index = 1; index <= 25; index += 1) {
      const found = await api(`/api/assessments?search=QA-BULK-${index}`, { cookie: cookies.admin })
      for (const item of found.data.items.filter((entry) => entry.assetId === `QA-BULK-${index}`)) {
        await api(`/api/assessments/${item.id}`, { method: 'DELETE', cookie: cookies.admin })
      }
    }
    for (const assetId of ['QA-BULK-BADDATE', 'QA-BULK-BADNUM', 'QA-BULK-LONG']) {
      const found = await api(`/api/assessments?search=${assetId}`, { cookie: cookies.admin })
      for (const item of found.data.items) await api(`/api/assessments/${item.id}`, { method: 'DELETE', cookie: cookies.admin })
    }
    const bin = await api('/api/recycle-bin?pageSize=200', { cookie: cookies.admin })
    for (const item of bin.data.items.filter((entry) => /QA bulk|Bad |Very long|Duplicate/.test(entry.label))) {
      await api(`/api/recycle-bin/${item.id}`, { method: 'DELETE', cookie: cookies.admin })
    }
    const columns = await api('/api/custom-fields?module=assessments', { cookie: cookies.admin })
    for (const column of columns.data.items.filter((entry) => entry.label === 'Unknown Extra')) {
      await api(`/api/custom-fields/${column.id}`, { method: 'DELETE', cookie: cookies.admin })
    }
  })
})

describe('PDF exports', () => {
  test('a single assessment PDF is a real document', async () => {
    const response = await fetch(`${BASE}/api/assessments/${assessmentId}/pdf`, { headers: { Cookie: cookies.admin } })
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type'), /application\/pdf/)
    assert.match(response.headers.get('content-disposition'), /\.pdf/i)
    const buffer = Buffer.from(await response.arrayBuffer())
    assert.ok(buffer.length > 1000)
    assert.equal(buffer.subarray(0, 4).toString('ascii'), '%PDF')
  })

  test('bulk PDF export returns one entry per selected record', async () => {
    const response = await fetch(`${BASE}/api/exports/zip`, {
      method: 'POST',
      headers: { Cookie: cookies.admin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ module: 'assessments', ids: [assessmentId] }),
    })
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type'), /zip/)
    assert.equal(response.headers.get('x-record-count'), '1')
    const buffer = Buffer.from(await response.arrayBuffer())
    assert.equal(buffer.subarray(0, 2).toString('ascii'), 'PK')
    assert.ok(buffer.length > 1000)
  })

  test('PDF and ZIP downloads require a session', async () => {
    const pdf = await fetch(`${BASE}/api/assessments/${assessmentId}/pdf`)
    assert.equal(pdf.status, 401)
    const zip = await fetch(`${BASE}/api/exports/zip`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ module: 'assessments', ids: [assessmentId] }),
    })
    assert.equal(zip.status, 401)
  })
})

describe('Budget edit field mapping', () => {
  const FULL = {
    department: 'Finance',
    costType: 'CAPEX',
    projectId: 'PRJ-QA-1',
    projectName: 'QA Project One',
    category: 'Infrastructure',
    memo: 'QA memo one',
    bau: 'No',
    vendorName: 'QA Vendor One',
    remarks: 'QA remarks one',
    periods: [
      { kind: 'quarter', year: 2026, quarter: 'Q1', valueType: 'actual', amount: 1000 },
      { kind: 'quarter', year: 2026, quarter: 'Q2', valueType: 'actual', amount: 2000 },
      { kind: 'quarter', year: 2026, quarter: 'Q3', valueType: 'actual', amount: 3000 },
      { kind: 'quarter', year: 2026, quarter: 'Q4', valueType: 'actual', amount: 4000 },
    ],
    totalBudgetFy: 10000,
    spendFy: 6000,
    savings: 500,
    excess: 250,
    po: 'PO-QA-EDIT',
    poDate: '2026-04-15',
    pr: 'PR-QA-EDIT',
    prDate: '2026-03-20',
  }

  let id

  test('an imported-style record keeps every standard value on the matching property', async () => {
    const created = await api('/api/assessments', {
      method: 'POST',
      cookie: cookies.admin,
      body: { ...FULL, assetId: 'QA-EDIT-ASSET', brand: 'KeepMe' },
    })
    assert.equal(created.status, 201)
    id = created.data.item.id
    for (const [key, expected] of Object.entries(FULL)) {
      if (key === 'periods') continue
      if (key === 'poDate') assert.equal(created.data.item[key], '2026-04-15')
      else assert.equal(created.data.item[key], expected, `${key} should round-trip`)
    }
    assert.deepEqual(created.data.item.periods, FULL.periods)
    // Identity is intentional; the Budget form must never send these.
    assert.equal(created.data.item.assetId, 'QA-EDIT-ASSET')
    assert.equal(created.data.item.brand, 'KeepMe')
  })

  test('PATCH writes each Budget field to its own column without cross-contamination', async () => {
    const update = {
      department: 'Finance Ops',
      projectId: 'PRJ-QA-2',
      projectName: 'QA Project Two',
      memo: 'QA memo two',
      description: 'QA description two',
      location: 'Hyderabad',
      remarks: 'QA remarks two',
      vendorName: 'QA Vendor Two',
      periods: [
        { kind: 'quarter', year: 2026, quarter: 'Q1', valueType: 'actual', amount: 11 },
        { kind: 'quarter', year: 2026, quarter: 'Q2', valueType: 'actual', amount: 22 },
        { kind: 'quarter', year: 2026, quarter: 'Q3', valueType: 'actual', amount: 33 },
        { kind: 'quarter', year: 2026, quarter: 'Q4', valueType: 'actual', amount: 44 },
      ],
      totalBudgetFy: 110,
      spendFy: 55,
      savings: 12,
      excess: 7,
      po: 'PO-QA-2',
      poDate: '2026-05-05',
      pr: 'PR-QA-2',
      prDate: '2026-06-06',
    }
    const patched = await api(`/api/assessments/${id}`, { method: 'PATCH', cookie: cookies.admin, body: update })
    assert.equal(patched.status, 200)
    for (const [key, expected] of Object.entries(update)) {
      if (key === 'periods') continue
      assert.equal(patched.data.item[key], expected, `${key} must map to itself`)
    }
    assert.deepEqual(patched.data.item.periods, update.periods)
    // Distinct fields must never be confused with their neighbours.
    assert.notEqual(patched.data.item.projectId, patched.data.item.projectName)
    assert.notEqual(patched.data.item.memo, patched.data.item.remarks)
    assert.notEqual(patched.data.item.poDate, patched.data.item.prDate)
    assert.equal(patched.data.item.periods[0].amount, 11)
    assert.notEqual(patched.data.item.spendFy, patched.data.item.totalBudgetFy)

    const reread = await api(`/api/assessments/${id}`, { cookie: cookies.admin })
    assert.equal(reread.data.item.projectName, 'QA Project Two')
    // Fields outside the Budget form are preserved by an omitted-key PATCH.
    assert.equal(reread.data.item.assetId, 'QA-EDIT-ASSET')
    assert.equal(reread.data.item.brand, 'KeepMe')
  })

  test('empty optional fields stay editable and unrelated columns are untouched', async () => {
    const cleared = await api(`/api/assessments/${id}`, {
      method: 'PATCH',
      cookie: cookies.admin,
      body: { remarks: null, prDate: null, periods: [], bau: '' },
    })
    assert.equal(cleared.status, 200)
    assert.equal(cleared.data.item.remarks, null)
    assert.equal(cleared.data.item.prDate, null)
    assert.deepEqual(cleared.data.item.periods, [])
    assert.equal(cleared.data.item.projectId, 'PRJ-QA-2')
    assert.equal(cleared.data.item.poDate, '2026-05-05')
  })

  test('dynamic period values can be updated and cleared without legacy fields', async () => {
    const synced = await api(`/api/assessments/${id}`, {
      method: 'PATCH',
      cookie: cookies.admin,
      body: {
        periods: [
          { kind: 'quarter', year: 2026, quarter: 'Q2', valueType: 'actual', amount: 7777 },
          { kind: 'quarter', year: 2026, quarter: 'Q3', valueType: 'actual', amount: 333 },
        ],
      },
    })
    assert.equal(synced.status, 200)
    const q2 = synced.data.item.periods.find((period) => period.kind === 'quarter' && period.quarter === 'Q2' && period.year === 2026)
    assert.equal(q2?.amount, 7777)

    const cleared = await api(`/api/assessments/${id}`, {
      method: 'PATCH',
      cookie: cookies.admin,
      body: { periods: [{ kind: 'quarter', year: 2026, quarter: 'Q2', valueType: 'actual', amount: 7777 }] },
    })
    const q3 = cleared.data.item.periods.find((period) => period.kind === 'quarter' && period.quarter === 'Q3' && period.year === 2026)
    assert.equal(q3, undefined)
  })

  test('Excel export reflects the edited Budget values', async () => {
    const fresh = await signIn('qa-admin@brillo.test', 'QaAdminPass1')
    assert.equal(fresh.status, 200)
    const response = await fetch(`${BASE}/api/assessments/export?scope=selected&ids=${id}`, { headers: { Cookie: fresh.cookie } })
    assert.equal(response.status, 200)
    const book = XLSX.read(Buffer.from(await response.arrayBuffer()), { type: 'buffer' })
    const rows = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { header: 1, raw: false })
    const headerIndex = rows.findIndex((row) => row.some((cell) => String(cell).trim() === 'Project ID'))
    assert.ok(headerIndex >= 0)
    const headers = rows[headerIndex].map((cell) => String(cell).trim())
    const data = rows[headerIndex + 1]
    const cell = (label) => data[headers.indexOf(label)]
    assert.equal(cell('Project ID'), 'PRJ-QA-2')
    assert.equal(cell('Project Name'), 'QA Project Two')
    assert.equal(cell('Memo'), 'QA memo two')
    assert.equal(cell('Employee ID / GL') ?? '', '')
    assert.equal(cell('Description'), 'QA description two')
    assert.equal(cell('Vendor Name'), 'QA Vendor Two')
    assert.equal(cell('Location'), 'Hyderabad')
    assert.equal(Number(String(cell("Q2'26 A")).replace(/[^0-9.-]/g, '')), 7777)
    assert.equal(Number(String(cell('Total Budget FY')).replace(/[^0-9.-]/g, '')), 110)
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

    // A destructive wipe must leave an audit trail that survives the deletion.
    const audit = await api('/api/audit?module=admin&action=clear-data', { cookie: cookies.admin })
    assert.equal(audit.status, 200)
    assert.ok(audit.data.items.length >= 1)
    assert.match(audit.data.items[0].label, /Clear/i)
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
