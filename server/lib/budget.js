import { one, query } from '../db.js'
import { dynamicFinancialYears, totalFinancialYearSpend } from './fySpend.js'

export function financialYearLabel(input) {
  if (input == null || input === '') return null
  const text = String(input).trim()
  const match = text.match(/(20\d{2})/)
  if (!match) return null
  const year = Number(match[1])
  if (!Number.isInteger(year) || year < 1900 || year > 2999) return null
  return `FY ${year}-${String(year + 1).slice(-2)}`
}

/**
 * The first calendar year of a financial year, from "FY 2026-27", "2026-27" or
 * "2026". Used when an import states its year instead of carrying a PO Date.
 */
export function financialYearStartYear(input) {
  const label = financialYearLabel(input)
  if (!label) return null
  const match = label.match(/(\d{4})/)
  return match ? Number(match[1]) : null
}

export function assessmentFinancialYear(year) {
  if (!Number.isInteger(year) || year < 1900 || year > 2999) return null
  return `FY ${year}-${String(year + 1).slice(-2)}`
}

export function normalizeBudgetType(input, fallback = null) {
  const value = String(input || '').trim().toUpperCase()
  if (value === 'CAPEX' || value === 'OPEX') return value
  return fallback
}

export async function getConfig(financialYear, costType = null) {
  if (costType) return one('SELECT * FROM annual_budgets WHERE financial_year = ? AND cost_type = ?', [financialYear, costType])
  return one('SELECT * FROM annual_budgets WHERE financial_year = ? ORDER BY cost_type', [financialYear])
}

export async function totalAllocations(financialYear, costType = null) {
  const match = String(financialYear || '').match(/FY\s*(\d{4})/)
  const startYear = match ? Number(match[1]) : null
  if (startYear == null) return 0
  return totalFinancialYearSpend(startYear, costType)
}

export async function computeSummary(financialYear, costType = null) {
  const configs = costType
    ? [await getConfig(financialYear, costType)].filter(Boolean)
    : await query('SELECT * FROM annual_budgets WHERE financial_year = ?', [financialYear])
  const cfg = configs[0] || null
  const initial = configs.reduce((sum, row) => sum + Number(row.initial_amount || 0), 0)
  const additions = configs.reduce((sum, row) => sum + Number(row.additions || 0), 0)
  const deductions = configs.reduce((sum, row) => sum + Number(row.deductions || 0), 0)
  const allocations = await totalAllocations(financialYear, costType)
  const available = Math.round((initial + additions - deductions - allocations) * 100) / 100
  const utilization = initial > 0 ? Math.round((allocations / initial) * 1000) / 10 : null
  return {
    financialYear,
    configured: Boolean(cfg),
    initialAmount: Math.round(initial * 100) / 100,
    additions: Math.round(additions * 100) / 100,
    deductions: Math.round(deductions * 100) / 100,
    totalExpenditure: allocations,
    // Kept as an API alias for existing Budget Control Center clients.
    totalAllocations: allocations,
    availableBudget: available,
    utilizationPercent: utilization,
    currency: cfg?.currency || 'INR',
    configuredBy: cfg?.configured_by || null,
    configuredAt: cfg?.configured_at || null,
    updatedAt: cfg?.updated_at || null,
  }
}

export async function listFinancialYears() {
  const rows = await query('SELECT DISTINCT assessment_year AS y FROM assessments WHERE assessment_year IS NOT NULL AND assessment_year <> 0')
  const set = new Set()
  rows.forEach((row) => {
    const label = assessmentFinancialYear(Number(row.y))
    if (label) set.add(label)
  })
  const cfgRows = await query('SELECT financial_year FROM annual_budgets')
  cfgRows.forEach((row) => set.add(row.financial_year))
  ;(await dynamicFinancialYears()).forEach((year) => set.add(assessmentFinancialYear(year)))
  const now = new Date().getFullYear()
  for (let y = now - 1; y <= now + 2; y += 1) set.add(assessmentFinancialYear(y))
  return [...set].sort()
}
