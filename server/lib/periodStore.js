import crypto from 'node:crypto'
import { query } from '../db.js'
import { periodKeyOf } from '../../src/lib/periods.js'

/**
 * Every quarterly and full-year forecast value lives in assessment_periods,
 * one row per (record, kind, year, quarter, value type). Values are never
 * overwritten across years: 2026 and 2027 quarters coexist on one record.
 */
const shapePeriod = (row) => ({
  kind: row.kind === 'fy' ? 'fy' : 'quarter',
  year: Number(row.year),
  quarter: row.kind === 'fy' ? '' : String(row.quarter || '').toUpperCase(),
  valueType: row.value_type === 'forecast' ? 'forecast' : 'actual',
  amount: row.amount == null ? null : Number(row.amount),
})

export async function periodsForRecords(recordIds = []) {
  const result = {}
  const unique = [...new Set(recordIds.filter(Boolean))]
  for (let index = 0; index < unique.length; index += 400) {
    const chunk = unique.slice(index, index + 400)
    const placeholders = chunk.map(() => '?').join(', ')
    const rows = await query(
      `SELECT record_id, kind, year, quarter, value_type, amount
       FROM assessment_periods WHERE record_id IN (${placeholders})`,
      chunk,
    )
    rows.forEach((row) => {
      if (!result[row.record_id]) result[row.record_id] = []
      result[row.record_id].push(shapePeriod(row))
    })
  }
  return result
}

export async function periodsForRecord(recordId) {
  const map = await periodsForRecords([recordId])
  return map[recordId] || []
}

/** Replaces one record's period values inside the caller's transaction. */
export async function replacePeriods(scoped, recordId, periods = [], now = new Date().toISOString()) {
  await scoped.query('DELETE FROM assessment_periods WHERE record_id = ?', [recordId])
  for (const period of periods) {
    await scoped.query(
      `INSERT INTO assessment_periods (id, record_id, kind, year, quarter, value_type, amount, source, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (record_id, kind, year, quarter, value_type)
       DO UPDATE SET amount = excluded.amount, updated_at = excluded.updated_at`,
      [
        crypto.randomUUID(),
        recordId,
        period.kind === 'fy' ? 'fy' : 'quarter',
        Number(period.year),
        period.kind === 'fy' ? '' : String(period.quarter || '').toUpperCase(),
        period.valueType === 'forecast' ? 'forecast' : 'actual',
        period.amount,
        period.source || 'edit',
        now,
        now,
      ],
    )
  }
}

/** All period rows in the database, used to build stable dynamic columns. */
export async function allPeriodColumns() {
  const rows = await query('SELECT DISTINCT kind, year, quarter, value_type FROM assessment_periods')
  return rows.map(shapePeriod)
}

/**
 * Applies values for the period columns a reimport actually contained.
 * A blank cell clears that period; a year column absent from the file is left
 * exactly as it was, so editing one year never discards another.
 */
export function mergeMappedPeriods(current = [], mappedKeys = new Set(), incoming = []) {
  const kept = (current || []).filter((period) => !mappedKeys.has(periodKeyOf(period)))
  return [...kept, ...(incoming || [])]
}
