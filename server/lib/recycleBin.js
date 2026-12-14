import crypto from 'node:crypto'
import { one, query, tx } from '../db.js'
import { HttpError } from './http.js'

/**
 * Recycle bin storage.
 *
 * Deletions are no longer destructive: the exact database row is snapshotted
 * into `recycle_bin` (payload is the full original row, so ids, foreign keys
 * and every field survive) and then removed from its module table, which is
 * what makes it disappear from listings and dashboards. Restoring re-inserts
 * the same row with its original primary key, so nothing is duplicated.
 */
export const RECOVERY_HOURS = 72
export const RECOVERY_MS = RECOVERY_HOURS * 60 * 60 * 1000

const MODULES = {
  assessments: {
    table: 'assessments',
    type: 'Assessment',
    label: (row) =>
      row.name || row.asset_id || row.serial || row.project_name || row.project_id || row.memo || 'Assessment record',
    subtitle: (row) =>
      [
        row.asset_id && row.name ? `Asset ${row.asset_id}` : '',
        row.department,
        row.vendor_name,
        [row.assessment_year, row.assessment_quarter].filter(Boolean).join(' '),
      ]
        .filter(Boolean)
        .join(' · '),
  },
  vendors: {
    table: 'vendors',
    type: 'Vendor',
    label: (row) => row.name || 'Vendor',
    subtitle: (row) => [row.city, row.state, row.country].filter(Boolean).join(', '),
  },
  hardware: {
    table: 'hardware_assets',
    type: 'Hardware',
    label: (row) => row.asset_id || row.serial || row.model_display_name || row.name || 'Hardware record',
    subtitle: (row) =>
      [row.model_category || row.category, row.employee, row.department, row.location]
        .filter(Boolean)
        .join(' · '),
  },
  software: {
    table: 'software_assets',
    type: 'Software licence',
    label: (row) => row.name || 'Software record',
    subtitle: (row) =>
      [row.vendor_name, row.licence_type, row.expiry_date ? `Expires ${row.expiry_date}` : '']
        .filter(Boolean)
        .join(' · '),
  },
}

export const MODULE_KEYS = Object.keys(MODULES)
export const MODULE_TYPES = Object.fromEntries(MODULE_KEYS.map((key) => [key, MODULES[key].type]))

function moduleFor(key) {
  const entry = MODULES[key]
  if (!entry) throw new HttpError(422, `Unknown record type “${key}”`)
  return entry
}

/** Only used for rows this module produced itself, but keep identifiers honest. */
const SAFE_COLUMN = /^[a-z_][a-z0-9_]*$/i

function insertSnapshotRows(scoped, table, payload) {
  const entries = Object.entries(payload).filter(([key, value]) => SAFE_COLUMN.test(key) && value !== undefined)
  if (!entries.length) throw new Error('Snapshot is empty')
  const columns = entries.map(([key]) => key).join(', ')
  const placeholders = entries.map(() => '?').join(', ')
  return scoped.query(`INSERT INTO ${table} (${columns}) VALUES (${placeholders})`, entries.map(([, value]) => value))
}

const isUniqueViolation = (error) =>
  error?.code === '23505' || /unique constraint|duplicate key/i.test(String(error?.message || ''))

/** Snapshot one deleted row into the bin. Must run inside the caller's transaction. */
export async function recordDeletion(scoped, moduleKey, row, user, context = null) {
  const entry = moduleFor(moduleKey)
  const deletedAt = new Date()
  const expiresAt = new Date(deletedAt.getTime() + RECOVERY_MS)
  const id = crypto.randomUUID()
  await scoped.query(
    `INSERT INTO recycle_bin
       (id, module, record_id, label, subtitle, payload, context, deleted_by, deleted_by_name, deleted_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      moduleKey,
      row.id,
      String(entry.label(row) || 'Record').slice(0, 240),
      entry.subtitle(row) ? String(entry.subtitle(row)).slice(0, 320) : null,
      JSON.stringify(row),
      context ? JSON.stringify(context) : null,
      user?.id || null,
      user?.name || null,
      deletedAt.toISOString(),
      expiresAt.toISOString(),
    ],
  )
  return id
}

const shapeItem = (row, now) => {
  const expiresAt = row.expires_at
  return {
    id: row.id,
    module: row.module,
    recordType: MODULE_TYPES[row.module] || row.module,
    recordId: row.record_id,
    label: row.label,
    subtitle: row.subtitle || '',
    deletedBy: row.deleted_by_name || row.deleted_by || 'Unknown user',
    deletedAt: row.deleted_at,
    expiresAt,
    remainingMs: Math.max(0, new Date(expiresAt).getTime() - now),
  }
}

export async function listDeleted({ search = '', module = '', from = '', to = '', page = 1, pageSize = 100 } = {}) {
  const now = Date.now()
  const nowIso = new Date(now).toISOString()
  const where = ['expires_at > ?']
  const params = [nowIso]

  if (module && module !== 'all') {
    moduleFor(module)
    where.push('module = ?')
    params.push(module)
  }
  const term = String(search || '').trim()
  if (term) {
    where.push('(LOWER(label) LIKE ? OR LOWER(COALESCE(subtitle, \'\')) LIKE ? OR LOWER(COALESCE(deleted_by_name, \'\')) LIKE ?)')
    const like = `%${term.toLowerCase()}%`
    params.push(like, like, like)
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(from))) {
    where.push('deleted_at >= ?')
    params.push(`${from}T00:00:00.000Z`)
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(to))) {
    where.push('deleted_at <= ?')
    params.push(`${to}T23:59:59.999Z`)
  }

  const clause = where.join(' AND ')
  const totalRow = await one(`SELECT COUNT(*) AS total FROM recycle_bin WHERE ${clause}`, params)
  const safePageSize = Math.min(Math.max(Number(pageSize) || 100, 1), 200)
  const safePage = Math.max(Number(page) || 1, 1)
  const offset = (safePage - 1) * safePageSize
  const rows = await query(
    `SELECT * FROM recycle_bin WHERE ${clause} ORDER BY deleted_at DESC, id DESC LIMIT ? OFFSET ?`,
    [...params, safePageSize, offset],
  )

  const counts = { all: 0 }
  for (const key of MODULE_KEYS) counts[key] = 0
  const countRows = await query(
    `SELECT module, COUNT(*) AS total FROM recycle_bin WHERE expires_at > ? GROUP BY module`,
    [nowIso],
  )
  for (const row of countRows) {
    const total = Number(row.total || 0)
    counts[row.module] = total
    counts.all += total
  }

  return {
    items: rows.map((row) => shapeItem(row, now)),
    total: Number(totalRow?.total || 0),
    page: safePage,
    pageSize: safePageSize,
    counts,
    retentionHours: RECOVERY_HOURS,
    serverTime: new Date(now).toISOString(),
  }
}

/** Re-insert a vendor's linked records that were unlinked when it was deleted. */
async function relinkVendor(scoped, vendorId, context) {
  if (!context) return
  const assessmentIds = Array.isArray(context.assessmentIds) ? context.assessmentIds.filter(Boolean) : []
  const softwareIds = Array.isArray(context.softwareIds) ? context.softwareIds.filter(Boolean) : []
  if (assessmentIds.length) {
    const ph = assessmentIds.map(() => '?').join(', ')
    await scoped.query(`UPDATE assessments SET vendor_id = ? WHERE id IN (${ph}) AND vendor_id IS NULL`, [
      vendorId,
      ...assessmentIds,
    ])
  }
  if (softwareIds.length) {
    const ph = softwareIds.map(() => '?').join(', ')
    await scoped.query(`UPDATE software_assets SET vendor_id = ? WHERE id IN (${ph}) AND vendor_id IS NULL`, [
      vendorId,
      ...softwareIds,
    ])
  }
}

async function restoreOne(id) {
  const restored = await tx(async (scoped) => {
    const found = await scoped.query('SELECT * FROM recycle_bin WHERE id = ?', [id])
    const item = found[0]
    if (!item) return { ok: false, reason: 'This record is no longer in the Recycle Bin' }

    if (new Date(item.expires_at).getTime() <= Date.now()) {
      await scoped.query('DELETE FROM recycle_bin WHERE id = ?', [id])
      return { ok: false, reason: 'The 72-hour recovery period has ended for this record' }
    }

    const entry = moduleFor(item.module)
    let payload
    try {
      payload = JSON.parse(item.payload)
    } catch {
      return { ok: false, reason: 'The stored snapshot is unreadable' }
    }

    try {
      await insertSnapshotRows(scoped, entry.table, payload)
    } catch (error) {
      if (isUniqueViolation(error)) {
        return { ok: false, reason: 'An active record with the same identifier already exists' }
      }
      throw error
    }

    if (item.module === 'assessments') {
      try {
        const fyMatch = String(payload.assessment_year || '').match(/(\d{4})/)
        const fyYear = fyMatch ? Number(fyMatch[1]) : null
        if (fyYear && payload.total_budget_fy) {
          const fy = `FY ${fyYear}-${String(fyYear + 1).slice(-2)}`
          const amt = Number(payload.total_budget_fy)
          if (Number.isFinite(amt) && amt !== 0) {
            await scoped.query(
              `INSERT INTO budget_transactions (id, financial_year, type, amount, previous_value, new_value, difference, reason, source, user_id, user_name, user_role, related_project, created_at) VALUES (?, ?, 'allocation', ?, NULL, NULL, ?, ?, 'Restore', ?, ?, ?, ?, ?)`,
              [crypto.randomUUID(), fy, amt, amt, 'Allocation restored from recycle bin', null, null, null, payload.project_id, new Date().toISOString()],
            )
          }
        }
      } catch {
        // Allocation audit is best-effort on restore.
      }
    }

    if (item.module === 'vendors') {
      let context = null
      try {
        context = item.context ? JSON.parse(item.context) : null
      } catch {
        context = null
      }
      await relinkVendor(scoped, item.record_id, context)
    }

    await scoped.query('DELETE FROM recycle_bin WHERE id = ?', [id])
    return { ok: true, label: item.label, module: item.module }
  })
  return { id, ...restored }
}

export async function restoreRecords(ids) {
  const unique = [...new Set((Array.isArray(ids) ? ids : []).filter((value) => typeof value === 'string' && value))]
  if (!unique.length) throw new HttpError(422, 'Select the records to restore')
  if (unique.length > 200) throw new HttpError(422, 'Restore at most 200 records at a time')

  const results = []
  for (const id of unique) results.push(await restoreOne(id))
  const restored = results.filter((result) => result.ok)
  const failed = results.filter((result) => !result.ok)
  return {
    restored: restored.length,
    failed: failed.map(({ id, reason }) => ({ id, reason })),
    restoredIds: restored.map((result) => result.id),
    detail: restored.map(({ label, module }) => ({ label, module })),
  }
}

/**
 * Related rows (year-wise periods and custom values) are keyed by record id
 * rather than by foreign key, so permanently removing a snapshot must remove
 * them explicitly. Restoring does not need this: the rows stay in place and the
 * re-inserted record picks them up again with the same id.
 */
async function removeRelatedRows(entries) {
  const recordIds = entries
    .filter((entry) => ['assessments', 'hardware', 'software'].includes(entry.module) && entry.record_id)
    .map((entry) => entry.record_id)
  if (!recordIds.length) return
  const assessmentIds = new Set(
    entries.filter((entry) => entry.module === 'assessments' && entry.record_id).map((entry) => entry.record_id),
  )
  for (let index = 0; index < recordIds.length; index += 200) {
    const chunk = recordIds.slice(index, index + 200)
    const ph = chunk.map(() => '?').join(', ')
    const periods = chunk.filter((id) => assessmentIds.has(id))
    if (periods.length) {
      await query(`DELETE FROM assessment_periods WHERE record_id IN (${periods.map(() => '?').join(', ')})`, periods)
    }
    await query(`DELETE FROM custom_values WHERE record_id IN (${ph})`, chunk)
  }
}

/** Permanently remove records the user explicitly chose to purge. */
export async function purgeRecords(ids) {
  const unique = [...new Set((Array.isArray(ids) ? ids : []).filter((value) => typeof value === 'string' && value))]
  if (!unique.length) throw new HttpError(422, 'Select the records to delete permanently')
  if (unique.length > 200) throw new HttpError(422, 'Delete at most 200 records at a time')
  const ph = unique.map(() => '?').join(', ')
  const existing = await query(`SELECT id, module, record_id FROM recycle_bin WHERE id IN (${ph})`, unique)
  if (!existing.length) return { deleted: 0 }
  const keep = existing.map((row) => row.id)
  await removeRelatedRows(existing)
  await query(`DELETE FROM recycle_bin WHERE id IN (${keep.map(() => '?').join(', ')})`, keep)
  return { deleted: keep.length }
}

/** Scheduled job: only ever removes snapshots whose 72 hours have fully elapsed. */
export async function cleanupExpired() {
  const now = new Date().toISOString()
  const due = await query('SELECT id, module, record_id FROM recycle_bin WHERE expires_at <= ?', [now])
  const total = due.length
  if (total) {
    await removeRelatedRows(due)
    const ids = due.map((row) => row.id)
    const ph = ids.map(() => '?').join(', ')
    await query(`DELETE FROM recycle_bin WHERE id IN (${ph})`, ids)
  }
  return total
}
