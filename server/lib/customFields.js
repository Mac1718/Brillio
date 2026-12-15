import crypto from 'node:crypto'
import { query } from '../db.js'
import { HttpError } from './http.js'
import { cleanText, isoDate, parseAssessmentDate, parseNumber } from './validate.js'
import { normalizeHeader } from '../../src/lib/fields.js'
import { BUDGET_RESERVED_LABELS } from '../../src/lib/budgetSheetColumns.js'
import { HARDWARE_FIELDS } from '../../src/lib/hardwareFields.js'
import { financialYearLabelStart } from './fySpend.js'

/**
 * Custom columns are stored as metadata plus typed values, never as SQL
 * columns. A user-supplied label can therefore never reach the SQL parser:
 * every identifier is generated here and validated against a fixed pattern.
 */
export const CUSTOM_FIELD_TYPES = ['text', 'number', 'currency', 'date', 'dropdown', 'boolean', 'percentage', 'multiline']

const KEY_PATTERN = /^cf_[a-z0-9_]{1,48}$/

export function slugKey(label) {
  const slug = String(label || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40)
  return `cf_${slug || crypto.randomBytes(4).toString('hex')}`
}

export function isCustomKey(key) {
  return KEY_PATTERN.test(String(key || ''))
}

export function shapeCustomColumn(row) {
  const module = row.module
  return {
    id: row.id,
    module,
    key: row.key,
    label: row.label,
    type: row.type,
    // Budget and SAM fields are all optional, including custom columns.
    required: ['assessments', 'software', 'hardware'].includes(module) ? false : Boolean(Number(row.required)),
    options: row.options ? JSON.parse(row.options) : [],
    defaultValue: row.default_value,
    position: Number(row.position || 0),
    active: Boolean(Number(row.is_active)),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function normaliseDefinition(input, { existing = null } = {}) {
  const label = cleanText(input?.label, 80)
  if (!label) throw new HttpError(422, 'Column name is required')
  const module = String(existing?.module || input?.module || 'assessments')
  const type = module === 'assessments' && financialYearLabelStart(label) != null
    ? 'currency'
    : String(input?.type || existing?.type || 'text')
  if (!CUSTOM_FIELD_TYPES.includes(type)) throw new HttpError(422, 'Choose a valid field type')

  let options = []
  if (type === 'dropdown') {
    const raw = Array.isArray(input?.options)
      ? input.options
      : String(input?.options || '')
          .split(/[\n,]/)
          .map((value) => value.trim())
    options = [...new Set(raw.map((value) => cleanText(value, 80)).filter(Boolean))]
    if (!options.length) throw new HttpError(422, 'A dropdown column needs at least one option')
    if (options.length > 100) throw new HttpError(422, 'A dropdown can hold at most 100 options')
  }

  const required = ['assessments', 'software', 'hardware'].includes(module)
    ? 0
    : input?.required === true || input?.required === 'true' || input?.required === 1
      ? 1
      : 0

  let defaultValue = null
  if (input?.defaultValue != null && String(input.defaultValue).trim() !== '') {
    const checked = validateCustomValue(type, input.defaultValue, { options, required: false })
    if (checked.error) throw new HttpError(422, `Default value: ${checked.error}`)
    defaultValue = checked.value == null ? null : String(checked.value)
  }

  return { label, type, required, options, defaultValue }
}

/** Typed validation for one custom value. Empty clears the cell. */
export function validateCustomValue(type, raw, { options = [], required = false } = {}) {
  const empty = raw == null || String(raw).trim() === ''
  if (empty) {
    if (required) return { error: 'This field is mandatory' }
    return { value: null }
  }
  const text = String(raw).trim()
  if (type === 'number' || type === 'currency' || type === 'percentage') {
    const number = parseNumber(raw)
    if (number == null) return { error: `“${text.slice(0, 30)}” is not a number` }
    return { value: number }
  }
  if (type === 'date') {
    const parts = parseAssessmentDate(raw)
    if (!parts) return { error: `“${text.slice(0, 30)}” is not a valid date` }
    return { value: isoDate(parts.year, parts.month, parts.day) }
  }
  if (type === 'boolean') {
    const lower = text.toLowerCase()
    if (['true', 'yes', 'y', '1'].includes(lower)) return { value: 1 }
    if (['false', 'no', 'n', '0'].includes(lower)) return { value: 0 }
    return { error: 'Use true/false, yes/no or 1/0' }
  }
  if (type === 'dropdown') {
    const match = options.find((option) => String(option).toLowerCase() === text.toLowerCase())
    if (!match) return { error: `“${text.slice(0, 30)}” is not one of the allowed values` }
    return { value: match }
  }
  if (type === 'multiline') return { value: cleanText(raw, 5000) }
  return { value: cleanText(raw, 500) }
}

export async function listCustomColumns(module = 'assessments', { includeInactive = false } = {}) {
  const rows = await query(
    `SELECT * FROM custom_columns WHERE module = ?${includeInactive ? '' : ' AND is_active = 1'} ORDER BY position ASC, created_at ASC`,
    [module],
  )
  return rows.map(shapeCustomColumn)
}

/** Two live columns with the same label would produce duplicate headings in the
 * table and in every export, so a label is unique per module. `exceptId` lets an
 * update keep its own label. Deactivated columns are ignored: their values are
 * kept but they can never be shown next to the new column. */
const RESERVED_LABELS = {
  assessments: BUDGET_RESERVED_LABELS,
  software: new Set(
    ['Software Name', 'Software Vendor', 'Software Status', 'Purchase Date', 'Expire Date'].map(normalizeHeader),
  ),
  // A custom Hardware column cannot reuse one of the 22 standard headings; a
  // duplicate label would print twice in the table and in every export.
  hardware: new Set(HARDWARE_FIELDS.map((field) => normalizeHeader(field.label))),
}

async function assertLabelAvailable(module, label, exceptId = '') {
  // A custom column that reuses a standard heading would render twice in the
  // sheet and in every export, so the name is refused instead of hidden.
  if (RESERVED_LABELS[module]?.has(normalizeHeader(label))) {
    throw new HttpError(422, `“${label}” is already a standard column in this module. Choose a different name.`)
  }
  const clash = await query(
    'SELECT id FROM custom_columns WHERE module = ? AND is_active = 1 AND id <> ? AND LOWER(label) = LOWER(?)',
    [module, exceptId, label],
  )
  if (clash.length) throw new HttpError(422, `A column named “${label}” already exists in this module`)
}

export async function createCustomColumn(input, user) {
  const module = String(input?.module || 'assessments')
  const definition = normaliseDefinition(input)
  await assertLabelAvailable(module, definition.label)
  const existingRows = await query('SELECT key FROM custom_columns WHERE module = ?', [module])
  const used = new Set(existingRows.map((row) => row.key))
  let key = slugKey(definition.label)
  if (used.has(key)) key = `${key}_${crypto.randomBytes(2).toString('hex')}`
  if (!isCustomKey(key)) throw new HttpError(422, 'That column name cannot be used')

  const now = new Date().toISOString()
  const id = crypto.randomUUID()
  const position = Number(input?.position)
  const order = Number.isFinite(position)
    ? position
    : (await query('SELECT COALESCE(MAX(position), 0) AS max FROM custom_columns WHERE module = ?', [module]))[0]?.max || 0

  await query(
    `INSERT INTO custom_columns (id, module, key, label, type, required, options, default_value, position, is_active, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
    [
      id,
      module,
      key,
      definition.label,
      definition.type,
      definition.required,
      definition.options.length ? JSON.stringify(definition.options) : null,
      definition.defaultValue,
      Number(order),
      user?.id || null,
      now,
      now,
    ],
  )
  const rows = await query('SELECT * FROM custom_columns WHERE id = ?', [id])
  return shapeCustomColumn(rows[0])
}

export async function updateCustomColumn(id, input, user) {
  const rows = await query('SELECT * FROM custom_columns WHERE id = ?', [id])
  if (!rows.length) throw new HttpError(404, 'Custom column not found')
  const row = rows[0]
  const definition = normaliseDefinition({ ...shapeCustomColumn(row), ...input }, { existing: row })

  await assertLabelAvailable(row.module, definition.label, id)

  if (definition.type !== row.type) {
    const count = await query('SELECT COUNT(*) AS total FROM custom_values WHERE column_id = ?', [id])
    if (Number(count[0]?.total || 0) > 0) {
      throw new HttpError(422, 'This column already holds values. Delete the column and add a new one instead of changing its type.')
    }
  }

  const now = new Date().toISOString()
  await query(
    `UPDATE custom_columns SET label = ?, type = ?, required = ?, options = ?, default_value = ?, position = ?, updated_at = ? WHERE id = ?`,
    [
      definition.label,
      definition.type,
      definition.required,
      definition.options.length ? JSON.stringify(definition.options) : null,
      definition.defaultValue,
      Number(input?.position ?? row.position ?? 0),
      now,
      id,
    ],
  )
  const updated = await query('SELECT * FROM custom_columns WHERE id = ?', [id])
  return shapeCustomColumn(updated[0])
}

/**
 * Columns are deactivated rather than dropped so a mistaken deletion can be
 * reversed and historical values stay intact; every read path ignores
 * inactive columns, so they disappear from tables and exports immediately.
 */
export async function deactivateCustomColumn(id, user) {
  const rows = await query('SELECT * FROM custom_columns WHERE id = ?', [id])
  if (!rows.length) throw new HttpError(404, 'Custom column not found')
  await query('UPDATE custom_columns SET is_active = 0, updated_at = ? WHERE id = ?', [new Date().toISOString(), id])
  return shapeCustomColumn({ ...rows[0], is_active: 0 })
}

/** All custom values for a page of records, keyed by record id then column key. */
export async function customValuesForRecords(recordIds, module = 'assessments') {
  const result = {}
  if (!recordIds.length) return result
  const columns = await listCustomColumns(module)
  if (!columns.length) return result
  const byId = new Map(columns.map((column) => [column.id, column]))
  const placeholders = recordIds.map(() => '?').join(', ')
  const rows = await query(
    `SELECT column_id, record_id, value FROM custom_values WHERE record_id IN (${placeholders})`,
    recordIds,
  )
  rows.forEach((row) => {
    const column = byId.get(row.column_id)
    if (!column) return
    if (!result[row.record_id]) result[row.record_id] = {}
    result[row.record_id][column.key] = row.value
  })
  return result
}

export async function customValuesForRecord(recordId, module = 'assessments') {
  const map = await customValuesForRecords([recordId], module)
  return map[recordId] || {}
}

/**
 * Writes a { customKey: value } map for one record. Unknown or inactive keys
 * are rejected instead of silently stored, so a stale browser tab cannot
 * invent a column.
 */
export async function saveCustomValues(scoped, recordId, custom, user, module = 'assessments') {
  if (!custom || typeof custom !== 'object') return { saved: 0, errors: [] }
  const columns = await listCustomColumns(module)
  const byKey = new Map(columns.map((column) => [column.key, column]))
  const errors = []
  let saved = 0
  const now = new Date().toISOString()
  for (const [key, raw] of Object.entries(custom)) {
    const column = byKey.get(key)
    if (!column) {
      errors.push(`Unknown custom column “${String(key).slice(0, 40)}”`)
      continue
    }
    const checked = validateCustomValue(column.type, raw, { options: column.options, required: column.required })
    if (checked.error) {
      errors.push(`${column.label}: ${checked.error}`)
      continue
    }
    if (checked.value == null) {
      await scoped.query('DELETE FROM custom_values WHERE column_id = ? AND record_id = ?', [column.id, recordId])
    } else {
      await scoped.query(
        `INSERT INTO custom_values (id, column_id, record_id, value, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (column_id, record_id) DO UPDATE SET value = ?, updated_at = ?`,
        [crypto.randomUUID(), column.id, recordId, String(checked.value), now, String(checked.value), now],
      )
    }
    saved += 1
  }
  return { saved, errors }
}
