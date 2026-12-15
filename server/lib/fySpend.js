import crypto from 'node:crypto'
import { query } from '../db.js'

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

/** Reads one dynamic FY column, keyed by assessment id. */
export async function financialYearSpendByRecord(year, recordIds = null, costType = null) {
  const column = await yearColumn(year)
  if (!column) return {}
  let filter = ''
  // Excel commonly contains values such as " opex ", "Operating Expense" or
  // "CAPEX- spend". Keep the database filter aligned with classifyCostType so
  // the same imported row is included in exactly one budget bucket.
  if (costType) filter += ` AND CASE
    WHEN UPPER(REPLACE(REPLACE(REPLACE(COALESCE(a.cost_type, ''), ' ', ''), '_', ''), '-', '')) IN ('CAPEX', 'CAPITAL', 'CAPITALEXPENDITURE', 'CAPITALEXP', 'CAPEXSPEND') THEN 'CAPEX'
    WHEN UPPER(REPLACE(REPLACE(REPLACE(COALESCE(a.cost_type, ''), ' ', ''), '_', ''), '-', '')) IN ('OPEX', 'OPERATING', 'OPERATIONAL', 'OPERATINGEXPENSE', 'OPERATINGEXPENDITURE', 'OPERATIONALEXPENDITURE', 'REVENUE', 'OPEXSPEND') THEN 'OPEX'
    ELSE 'UNCLASSIFIED'
  END = ?`
  if (Array.isArray(recordIds)) {
    if (!recordIds.length) return {}
    filter += ` AND cv.record_id IN (${recordIds.map(() => '?').join(', ')})`
  }
  const rows = await query(
    `SELECT cv.record_id, cv.value FROM custom_values cv
     JOIN assessments a ON a.id = cv.record_id
     WHERE cv.column_id = ?${filter}`,
    [column.id, ...(costType ? [String(costType).toUpperCase()] : []), ...(Array.isArray(recordIds) ? recordIds : [])],
  )
  const result = {}
  rows.forEach((row) => {
    const text = String(row.value ?? '').trim()
    const numeric = Number(text.replace(/[₹$,\s]/g, ''))
    if (Number.isFinite(numeric)) result[row.record_id] = numeric
  })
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
