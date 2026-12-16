import express from 'express'
import { query } from '../db.js'
import { authenticate } from '../auth.js'
import { classificationFromPoDate } from '../lib/validate.js'
import { classifyCostType } from '../lib/costType.js'
import { buildPeriodColumns, parsePeriodHeader } from '../../src/lib/periods.js'
import { periodsForRecords } from '../lib/periodStore.js'
import { dynamicFinancialYears, financialYearSpendByRecord } from '../lib/fySpend.js'

const router = express.Router()
router.use(authenticate)

const QUARTERS = ['Q1', 'Q2', 'Q3', 'Q4']
const num = (value) => (value == null || value === '' || Number.isNaN(Number(value)) ? 0 : Number(value))
const round = (value) => Math.round(value * 100) / 100
const money = (value) => round(num(value))
// A blank cell is missing data, not a zero amount. Sums skip it; records count
// only cells that actually carry a number so a statistic is never shown for a
// column the upload does not contain.
const hasNumber = (value) => value != null && value !== '' && !Number.isNaN(Number(value))

function group(rows, keyFn, extra = {}) {
  const map = new Map()
  rows.forEach((row) => {
    const name = String(keyFn(row) || '').trim() || 'Unspecified'
    if (!map.has(name)) {
      map.set(name, {
        name, records: 0, budget: 0, spend: 0, savings: 0, excess: 0, cost: 0,
        budgetRecords: 0, spendRecords: 0, savingsRecords: 0, excessRecords: 0, costRecords: 0,
      })
    }
    const entry = map.get(name)
    entry.records += 1
    if (hasNumber(row.budget)) { entry.budget += Number(row.budget); entry.budgetRecords += 1 }
    if (hasNumber(row.spend)) { entry.spend += Number(row.spend); entry.spendRecords += 1 }
    if (hasNumber(row.savings)) { entry.savings += Number(row.savings); entry.savingsRecords += 1 }
    if (hasNumber(row.excess)) { entry.excess += Number(row.excess); entry.excessRecords += 1 }
    if (hasNumber(row.periodCost)) { entry.cost += Number(row.periodCost); entry.costRecords += 1 }
  })
  return [...map.values()]
    .map((entry) => ({
      name: entry.name,
      records: entry.records,
      budget: round(entry.budget),
      spend: round(entry.spend),
      savings: round(entry.savings),
      excess: round(entry.excess),
      cost: round(entry.cost),
      budgetRecords: entry.budgetRecords,
      spendRecords: entry.spendRecords,
      savingsRecords: entry.savingsRecords,
      excessRecords: entry.excessRecords,
      costRecords: entry.costRecords,
      utilization: entry.budget ? Math.round((entry.spend / entry.budget) * 1000) / 10 : null,
      ...extra,
    }))
    .sort((a, b) => b.spend - a.spend || b.budget - a.budget)
}

/**
 * GET /api/financial/summary?year=&quarter=&type=CAPEX|OPEX
 *
 * One calculation path for the dashboard, CAPEX, OPEX and the Excel report:
 * every figure comes from stored rows, and the reporting period always comes
 * from the PO Date. Quarterly amounts come from the year-wise period store,
 * where actual quarters, forecast quarters and the full-year forecast are kept
 * separately: they are never merged into one "cost" figure.
 */
router.get('/summary', async (req, res, next) => {
  try {
    res.set('Cache-Control', 'private, no-store')
    const requestedType = String(req.query.type || '').toUpperCase()
    const type = ['CAPEX', 'OPEX', 'UNCLASSIFIED'].includes(requestedType) ? requestedType : null
    const quarter = QUARTERS.includes(String(req.query.quarter || '').toUpperCase())
      ? String(req.query.quarter).toUpperCase()
      : null
    const yearParam = req.query.year ? Number(req.query.year) : null

    const rows = await query(
      `SELECT a.id AS id, a.po_date AS po_date, a.source_headers AS source_headers, a.cost_type AS cost_type,
              a.department AS department, a.project_id AS project_id, a.project_name AS project_name,
              a.vendor_name AS vendor_name, a.category AS category,
              a.total_budget_fy AS budget, a.savings AS savings, a.excess AS excess
       FROM assessments a`,
    )
    const periodMap = await periodsForRecords(rows.map((row) => row.id))
    const allPeriods = Object.values(periodMap).flat()
    const headerPeriods = rows.flatMap((row) => {
      try {
        const headers = JSON.parse(row.source_headers || '[]')
        return Array.isArray(headers) ? headers.map(parsePeriodHeader).filter((period) => period?.year != null) : []
      } catch {
        return []
      }
    })

    const classified = rows.map((row) => {
      const period = classificationFromPoDate(row.po_date)
      return {
        ...row,
        periods: periodMap[row.id] || [],
        year: period?.year ?? null,
        quarter: period?.quarter ?? null,
        type: classifyCostType(row.cost_type),
        budget: num(row.budget),
        spend: num(row.spend),
        savings: num(row.savings),
        excess: num(row.excess),
      }
    })

    const availableYears = [...new Set([
      ...classified.map((row) => row.year).filter((value) => value != null),
      ...allPeriods.map((period) => Number(period.year)).filter(Number.isInteger),
      ...headerPeriods.map((period) => Number(period.year)).filter(Number.isInteger),
      ...await dynamicFinancialYears(),
    ])].sort((a, b) => b - a)
    const year = yearParam != null && Number.isFinite(yearParam) ? yearParam : availableYears[0] ?? null
    const annualSpend = year == null ? {} : await financialYearSpendByRecord(year)
    classified.forEach((row) => {
      row.spend = annualSpend[row.id] ?? null
    })

    // Amounts for the selected reporting year only. A quarter with no stored
    // value stays null so the chart shows a gap instead of a zero.
    const withCosts = classified.map((row) => {
      const actual = row.periods.filter((period) => period.kind === 'quarter' && period.valueType === 'actual' && period.year === year)
      const forecast = row.periods.filter((period) => period.kind === 'quarter' && period.valueType === 'forecast' && period.year === year)
      const fyForecast = row.periods.filter((period) => period.kind === 'fy' && period.year === year)
      const byQuarter = {}
      const forecastByQuarter = {}
      QUARTERS.forEach((label) => {
        const entries = actual.filter((period) => period.quarter === label)
        byQuarter[label] = entries.length ? money(entries.reduce((total, period) => total + num(period.amount), 0)) : null
        const forecastEntries = forecast.filter((period) => period.quarter === label)
        forecastByQuarter[label] = forecastEntries.length
          ? money(forecastEntries.reduce((total, period) => total + num(period.amount), 0))
          : null
      })
      const presentQuarters = QUARTERS.filter((label) => byQuarter[label] != null)
      return {
        ...row,
        byQuarter,
        forecastByQuarter,
        periodCost: presentQuarters.length ? money(presentQuarters.reduce((total, label) => total + byQuarter[label], 0)) : null,
        periodForecast: QUARTERS.some((label) => forecastByQuarter[label] != null)
          ? money(QUARTERS.reduce((total, label) => total + num(forecastByQuarter[label]), 0))
          : null,
        fyForecast: fyForecast.length ? money(fyForecast.reduce((total, period) => total + num(period.amount), 0)) : null,
        present: {
          budget: hasNumber(row.budget),
          spend: hasNumber(row.spend),
          savings: hasNumber(row.savings),
          excess: hasNumber(row.excess),
          department: String(row.department == null ? '' : row.department).trim() !== '',
          project: String(row.project_name || row.project_id || '').trim() !== '',
        },
      }
    })

    // PO Date remains the primary reporting date, but Budget imports can
    // legitimately have no PO Date and still carry an explicit FY column.
    // Include those rows when their stored financial-year period matches.
    const yearRows = withCosts.filter((row) => year == null || row.year === year || row.periods.some((period) => Number(period.year) === year))
    const periodRows = yearRows.filter((row) => (quarter ? row.quarter === quarter : true))
    const scoped = type ? periodRows.filter((row) => row.type === type) : periodRows
    const spendScope = classified.filter((row) => row.spend != null && (!type || row.type === type) && (!quarter || row.quarter === quarter))

    const totals = scoped.reduce(
      (acc, row) => {
        acc.records += 1
        acc.budget += row.budget
        acc.savings += row.savings
        acc.excess += row.excess
        return acc
      },
      { records: 0, budget: 0, spend: 0, savings: 0, excess: 0 },
    )
    totals.spend = money(spendScope.reduce((total, row) => total + num(row.spend), 0))

    // Quarterly and forecast amounts belong to the year they are recorded in,
    // not to the record's PO year, so a 2027 quarter is reported under FY 2027
    // even when the PO was raised in 2026. Annual budget and spend stay tied
    // to the PO year, so no annual figure is counted twice across years.
    const costScope = withCosts.filter((row) => !type || row.type === type)
    const actualFor = (row) => num(quarter ? row.byQuarter[quarter] : row.periodCost)
    const forecastFor = (row) => num(quarter ? row.forecastByQuarter[quarter] : row.periodForecast)
    const actualRows = costScope.filter((row) => (quarter ? row.byQuarter[quarter] != null : row.periodCost != null))
    const forecastRows = costScope.filter((row) => (quarter ? row.forecastByQuarter[quarter] != null : row.periodForecast != null))
    const fyRows = costScope.filter((row) => row.fyForecast != null)
    const costTotal = money(actualRows.reduce((total, row) => total + actualFor(row), 0))
    const forecastTotal = money(forecastRows.reduce((total, row) => total + forecastFor(row), 0))
    const fyForecastTotal = money(fyRows.reduce((total, row) => total + num(row.fyForecast), 0))

    const budget = money(totals.budget)
    const spend = money(totals.spend)
    const summary = {
      records: totals.records,
      budget,
      spend,
      // Cost is actual expenditure; forecast is a separate figure.
      cost: costTotal,
      forecastCost: forecastTotal,
      fyForecast: fyForecastTotal,
      savings: money(totals.savings),
      excess: money(totals.excess),
      remaining: money(budget - spend),
      utilization: budget ? Math.round((spend / budget) * 1000) / 10 : null,
      variance: money(budget - spend),
    }

    const splitScope = quarter ? periodRows : yearRows
    const split = ['CAPEX', 'OPEX', 'UNCLASSIFIED'].map((label) => {
      const bucket = splitScope.filter((row) => row.type === label)
      const costBucket = costScope.filter((row) => row.type === label)
      const bucketBudget = money(bucket.reduce((total, row) => total + row.budget, 0))
      const bucketSpend = money(classified
        .filter((row) => row.type === label && row.spend != null && (!quarter || row.quarter === quarter))
        .reduce((total, row) => total + row.spend, 0))
      return {
        name: label,
        records: bucket.length,
        budget: bucketBudget,
        spend: bucketSpend,
        cost: money(costBucket.reduce((total, row) => total + actualFor(row), 0)),
        forecastCost: money(costBucket.reduce((total, row) => total + forecastFor(row), 0)),
        fyForecast: money(costBucket.reduce((total, row) => total + num(row.fyForecast), 0)),
        savings: money(bucket.reduce((total, row) => total + row.savings, 0)),
        excess: money(bucket.reduce((total, row) => total + row.excess, 0)),
        utilization: bucketBudget ? Math.round((bucketSpend / bucketBudget) * 1000) / 10 : null,
      }
    })

    const quarters = QUARTERS.map((label) => {
      const bucket = yearRows.filter((row) => row.quarter === label && (!type || row.type === type))
      const bucketBudget = money(bucket.reduce((total, row) => total + row.budget, 0))
      const bucketSpend = money(bucket.reduce((total, row) => total + row.spend, 0))
      const costRows = costScope.filter((row) => row.byQuarter[label] != null)
      return {
        name: label,
        records: bucket.length,
        budget: bucketBudget,
        spend: bucketSpend,
        cost: costRows.length ? money(costRows.reduce((total, row) => total + row.byQuarter[label], 0)) : null,
        savings: money(bucket.reduce((total, row) => total + row.savings, 0)),
        excess: money(bucket.reduce((total, row) => total + row.excess, 0)),
        remaining: money(bucketBudget - bucketSpend),
        utilization: bucketBudget ? Math.round((bucketSpend / bucketBudget) * 1000) / 10 : null,
      }
    })

    // Coverage: how many records in scope actually carry each column. A
    // statistic whose column does not exist in the upload is not shown at all.
    const coverageKeys = ['budget', 'spend', 'savings', 'excess', 'department', 'project']
    const coverage = Object.fromEntries(coverageKeys.map((key) => [key, 0]))
    scoped.forEach((row) => {
      coverageKeys.filter((key) => key !== 'spend').forEach((key) => { if (row.present[key]) coverage[key] += 1 })
    })
    coverage.spend = spendScope.length
    coverage.cost = costScope.filter((row) => row.periodCost != null).length

    // Quarterly expenditure comes from the year-wise periods of the selected
    // year, exactly as uploaded. Actual and forecast are reported separately.
    const quarterlyCost = QUARTERS.map((label) => {
      const quarterActual = costScope.filter((row) => row.byQuarter[label] != null)
      const quarterForecast = costScope.filter((row) => row.forecastByQuarter[label] != null)
      return {
        name: label,
        cost: quarterActual.length ? money(quarterActual.reduce((total, row) => total + row.byQuarter[label], 0)) : null,
        forecast: quarterForecast.length ? money(quarterForecast.reduce((total, row) => total + row.forecastByQuarter[label], 0)) : null,
        records: quarterActual.length,
      }
    })

    const fyForecast = fyRows.length ? fyForecastTotal : null
    const periodColumns = buildPeriodColumns([...allPeriods, ...headerPeriods])

    res.json({
      filters: { type, year, quarter },
      availableYears,
      quarter,
      summary,
      coverage,
      quarterlyCost,
      fyForecast,
      periodColumns: periodColumns.columns,
      periodYears: periodColumns.years,
      byType: split,
      quarters,
      byDepartment: group(scoped, (row) => row.department),
      byProject: group(scoped, (row) => row.project_name || row.project_id),
      byVendor: group(scoped, (row) => row.vendor_name),
      unclassifiedCostType: periodRows.filter((row) => row.type === 'UNCLASSIFIED').length,
      unclassifiedPeriod: periodRows.filter((row) => row.year == null).length,
      totalRecords: periodRows.length,
    })
  } catch (error) {
    next(error)
  }
})

export default router
