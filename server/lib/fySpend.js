import crypto from 'node:crypto'
import { query } from '../db.js'
import { classifyCostType } from './costType.js'

export function financialYearStart(input) {
  const match = String(input || '').match(/(?:FY\s*)?(20\d{2})/i)
  return match ? Number(match[1]) : null
}

export function financialYearSpendLabel(year) {
  return `FY ${String(Number(year) % 100).padStart(2, '0')}`
}

export function financialYearLabelStart(label) {
  const match = String(label || '').trim().match(/^FY\s*['’]?\s*(\d{2}|\d{4})(?:\s*[-–/]\s*\d{2,4})?(?:\s*[AF])?$/i)
  if (!match) return null
  const raw = Number(match[1])
  return match[1].length === 2 ? 2000 + raw : raw
}

export function financialYearSpendValue(values = {}, columns = [], year) {
  const matches = columns.filter((column) => financialYearLabelStart(column.label) === Number(year))
  const canonical = financialYearSpendLabel(year).toLowerCase()
  const column = matches.find((entry) => String(entry.label).trim().toLowerCase() === canonical)
    || matches.find((entry) => String(entry.label).trim().toLowerCase() === `fy${String(Number(year) % 100).padStart(2, '0')}`)
    || matches[0]
  if (!column) return 0
  const value = Number(String(values[column.key] ?? '').replace(/[₹$,\s]/g, ''))
  return Number.isFinite(value) ? value : 0
}

async function yearColumn(year) {
  const columns = await query(
    `SELECT id, label FROM custom_columns
     WHERE module = 'assessments' AND is_active = 1
     ORDER BY position, created_at`,
  )
  const matches = columns.filter((column) => financialYearLabelStart(column.label) === Number(year))
  const canonical = financialYearSpendLabel(year).toLowerCase()
  return matches.find((column) => String(column.label).trim().toLowerCase() === canonical)
    || matches.find((column) => String(column.label).trim().toLowerCase() === `fy${String(Number(year) % 100).padStart(2, '0')}`)
    || matches[0]
    || null
}

export async function dynamicFinancialYears() {
  const columns = await query(
    `SELECT label FROM custom_columns
     WHERE module = 'assessments' AND is_active = 1`,
  )
  return [...new Set(columns
    .map((column) => financialYearLabelStart(column.label))
    .filter((year) => year != null))]
}

/** Reads one money value; blank or unreadable text is missing, not zero. */
function parseSpend(value) {
  if (value == null) return null
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  const text = String(value).trim()
  if (!text) return null
  const negative = /^\(.*\)$/.test(text)
  const cleaned = text.replace(/[₹$,\s()]/g, '')
  if (!cleaned || !/\d/.test(cleaned)) return null
  const numeric = Number(cleaned)
  if (!Number.isFinite(numeric)) return null
  return negative ? -numeric : numeric
}

/**
 * Annual spend per record for one financial year.
 *
 * The `FY'26 F` column is stored as a year-wise period (kind 'fy'). It is the
 * first source for the deduction, so its value is used as-is and never mixed
 * with Spend FY, Total Budget FY or the quarterly columns. When a record has
 * no FY period value, the year's dynamic FY column (for example "FY 26") is
 * used, matching older workbooks. Quarter amounts are never added here, so the
 * same money is never counted twice.
 *
 * Cost Type is classified with the same function as the rest of the app, so a
 * CAPEX row only ever lands in CAPEX and an OPEX row only in OPEX.
 */
export async function financialYearSpendByRecord(year, recordIds = null, costType = null) {
  const numericYear = Number(year)
  if (!Number.isInteger(numericYear)) return {}
  if (Array.isArray(recordIds) && !recordIds.length) return {}
  const ids = Array.isArray(recordIds) ? recordIds : null
  const wantedType = costType ? String(costType).toUpperCase() : null

  const idClause = ids ? ` AND a.id IN (${ids.map(() => '?').join(', ')})` : ''
  const assessmentRows = await query(
    `SELECT a.id, a.cost_type FROM assessments a WHERE 1 = 1${idClause}`,
    ids || [],
  )
  const allowed = new Set()
  assessmentRows.forEach((row) => {
    const bucket = classifyCostType(row.cost_type)
    if (wantedType && bucket !== wantedType) return
    allowed.add(row.id)
  })
  if (!allowed.size) return {}

  const result = {}

  // 1. The FY'XX F period column for this financial year.
  const fyIdClause = ids ? ` AND p.record_id IN (${ids.map(() => '?').join(', ')})` : ''
  const fyRows = await query(
    `SELECT p.record_id, p.amount FROM assessment_periods p
     WHERE p.kind = 'fy' AND p.year = ?${fyIdClause}`,
    [numericYear, ...(ids || [])],
  )
  fyRows.forEach((row) => {
    if (!allowed.has(row.record_id)) return
    const amount = parseSpend(row.amount)
    if (amount == null) return
    result[row.record_id] = (result[row.record_id] || 0) + amount
  })

  // 2. Fallback: the year's dynamic FY custom column when no FY period exists.
  const column = await yearColumn(numericYear)
  if (column) {
    const customIdClause = ids ? ` AND cv.record_id IN (${ids.map(() => '?').join(', ')})` : ''
    const rows = await query(
      `SELECT cv.record_id, cv.value FROM custom_values cv
       WHERE cv.column_id = ?${customIdClause}`,
      [column.id, ...(ids || [])],
    )
    rows.forEach((row) => {
      if (!allowed.has(row.record_id)) return
      if (Object.prototype.hasOwnProperty.call(result, row.record_id)) return
      const amount = parseSpend(row.value)
      if (amount == null) return
      result[row.record_id] = amount
    })
  }

  return result
}

export async function totalFinancialYearSpend(year, costType = null) {
  const values = await financialYearSpendByRecord(year, null, costType)
  return Math.round(Object.values(values).reduce((total, amount) => total + amount, 0) * 100) / 100
}

/** One-time compatibility copy: old Spend FY values become the matching FY column. */
export async function migrateLegacySpendFy() {
  const existing = await query('SELECT id, key, label, type FROM custom_columns WHERE module = \'assessments\'')
  const known = new Map(existing.map((column) => [String(column.label).trim().toLowerCase(), column]))
  const rows = await query('SELECT id, assessment_year, spend_fy FROM assessments WHERE assessment_year IS NOT NULL AND spend_fy IS NOT NULL')
  const now = new Date().toISOString()
  for (const column of existing) {
    if (financialYearLabelStart(column.label) != null && column.type !== 'currency') {
      await query("UPDATE custom_columns SET type = 'currency' WHERE id = ?", [column.id])
    }
  }
  for (const row of rows) {
    const year = Number(row.assessment_year)
    if (!Number.isInteger(year) || year < 1900 || year > 2999) continue
    const label = financialYearSpendLabel(year)
    const normalized = label.toLowerCase()
    let column = known.get(normalized)
    if (!column) {
      const keyBase = `cf_fy_${String(year).slice(-2)}`
      const used = new Set(existing.map((item) => item.key))
      let key = keyBase
      let suffix = 1
      while (used.has(key)) key = `${keyBase}_${suffix++}`
      const id = crypto.randomUUID()
      await query(
        `INSERT INTO custom_columns (id, module, key, label, type, required, options, default_value, position, is_active, created_by, created_at, updated_at)
         VALUES (?, 'assessments', ?, ?, 'currency', 0, NULL, NULL, 0, 1, NULL, ?, ?)`,
        [id, key, label, now, now],
      )
      column = { id, key, label }
      known.set(normalized, column)
      existing.push(column)
    } else if (column.type !== 'currency') {
      await query("UPDATE custom_columns SET type = 'currency' WHERE id = ?", [column.id])
      column.type = 'currency'
    }
    await query(
      `INSERT INTO custom_values (id, column_id, record_id, value, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (column_id, record_id) DO NOTHING`,
      [crypto.randomUUID(), column.id, row.id, String(row.spend_fy), now],
    )
  }
}
