import * as XLSX from 'xlsx'
import { buildPeriodColumns, periodAmount } from '../../src/lib/periods.js'

/**
 * Workbook layout. The Record ID column is the stable identifier used by the
 * reimport flow: it survives editing, adding rows and re-sorting, so a
 * workbook is matched on identity rather than on row numbers.
 *
 * The exported register uses stable Cost Q1–Q4 fields. Year-specific quarter
 * amounts remain separately stored for reporting, while FY forecasts retain
 * their year-wise columns in the workbook.
 */
const COLUMNS_BEFORE_PERIODS = [
  { key: 'department', label: 'Department', width: 18 },
  { key: 'id', label: 'Record ID', width: 38 },
  { key: 'assetId', label: 'Asset ID', width: 16 },
  { key: 'serial', label: 'Serial Number', width: 18 },
  { key: 'name', label: 'Asset Name', width: 24 },
  { key: 'category', label: 'Category', width: 16 },
  { key: 'brand', label: 'Brand', width: 14 },
  { key: 'model', label: 'Model', width: 16 },
  { key: 'quantity', label: 'Quantity', width: 10, type: 'number' },
  { key: 'costType', label: 'Cost Type', width: 12 },
  { key: 'projectId', label: 'Project ID', width: 14 },
  { key: 'projectName', label: 'Project Name', width: 22 },
  { key: 'memo', label: 'Memo header/Description', width: 26 },
  { key: 'bau', label: 'BAU', width: 10 },
  { key: 'vendorName', label: 'Vendor Name / Role', width: 22 },
  { key: 'remarks', label: 'Remarks', width: 26 },
  { key: 'employeeGl', label: 'Employee ID/GL', width: 16 },
]

const QUARTER_COLUMNS = ['Q1', 'Q2', 'Q3', 'Q4'].map((quarter, index) => ({
  key: `costQ${index + 1}`,
  label: `Cost ${quarter}`,
  width: 14,
  type: 'currency',
}))

const COLUMNS_AFTER_PERIODS = [
  { key: 'totalBudgetFy', label: 'Total Budget FY', width: 16, type: 'currency' },
  { key: 'spendFy', label: 'Spend FY', width: 15, type: 'currency' },
  { key: 'savings', label: 'Savings', width: 14, type: 'currency' },
  { key: 'excess', label: 'Excess', width: 13, type: 'currency' },
  { key: 'po', label: 'PO #', width: 14 },
  { key: 'poDate', label: 'PO Date', width: 13, type: 'date' },
  { key: 'pr', label: 'PR #', width: 14 },
  { key: 'prDate', label: 'PR Date', width: 13, type: 'date' },
]

const COLUMNS_AT_END = [
  { key: 'assessmentStatus', label: 'Assessment Status', width: 17 },
  { key: 'assessmentYear', label: 'Year', width: 8, type: 'number' },
  { key: 'assessmentQuarter', label: 'Quarter', width: 9 },
  { key: 'updatedAt', label: 'Last Updated', width: 22 },
]

/** Static part of the register, kept for callers that only need the labels. */
export const EXPORT_COLUMNS = [...COLUMNS_BEFORE_PERIODS, ...QUARTER_COLUMNS, ...COLUMNS_AFTER_PERIODS, ...COLUMNS_AT_END]

const CURRENCY_FORMAT = '"₹"#,##0.00'
const DATE_FORMAT = 'yyyy-mm-dd'

function valueFor(record, column) {
  if (column.period) {
    const amount = periodAmount(record.periods || [], column.period)
    return amount == null ? '' : Number(amount)
  }
  const value = record[column.key]
  if (value === undefined || value === null || value === '') return ''
  if (column.type === 'number' || column.type === 'currency') {
    const number = Number(value)
    return Number.isFinite(number) ? number : ''
  }
  if (column.type === 'date') return String(value).slice(0, 10)
  return String(value)
}

function customColumnFor(column, record) {
  const raw = record.custom?.[column.key]
  if (raw === undefined || raw === null || raw === '') return ''
  if (column.type === 'number' || column.type === 'currency' || column.type === 'percentage') {
    const number = Number(raw)
    if (!Number.isFinite(number)) return String(raw)
    if (column.type === 'percentage') return number / 100
    return number
  }
  if (column.type === 'boolean') return Number(raw) ? 'Yes' : 'No'
  return String(raw)
}

/** Builds the full, ordered column list for one workbook sheet. */
function sheetColumns(customColumns, periodColumns) {
  const dynamic = periodColumns.map((column) => ({
    key: column.key,
    label: column.label,
    width: 14,
    type: 'currency',
    period: column,
  }))
  return [
    ...COLUMNS_BEFORE_PERIODS,
    ...QUARTER_COLUMNS,
    ...COLUMNS_AFTER_PERIODS,
    ...dynamic.filter((column) => column.period.kind === 'fy'),
    ...COLUMNS_AT_END,
    ...customColumns.map((column) => ({
      key: column.key,
      label: column.label,
      width: Math.min(32, Math.max(14, String(column.label).length + 4)),
      custom: column,
    })),
  ]
}

/** Builds one worksheet: header, typed rows, autofilter, frozen columns, totals. */
function dataSheet(records, customColumns, periodColumns, { totals = true } = {}) {
  const columns = sheetColumns(customColumns, periodColumns)

  const header = columns.map((column) => column.label)
  const rows = records.map((record) => columns.map((column) => (column.custom ? customColumnFor(column, record) : valueFor(record, column))))

  const aoa = [header, ...rows]
  const ws = XLSX.utils.aoa_to_sheet(aoa)

  ws['!cols'] = columns.map((column) => ({ wch: column.width }))
  const lastRow = aoa.length
  ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(0, lastRow - 1), c: columns.length - 1 } }) }

  columns.forEach((column, index) => {
    const headerCell = ws[XLSX.utils.encode_cell({ r: 0, c: index })]
    if (headerCell) headerCell.s = { font: { bold: true } }
    if (!column.type && !column.custom) return
    const format =
      column.custom?.type === 'currency'
        ? CURRENCY_FORMAT
        : column.custom?.type === 'percentage'
          ? '0.0%'
          : column.custom?.type === 'date'
            ? DATE_FORMAT
            : column.type === 'currency'
              ? CURRENCY_FORMAT
              : column.type === 'date'
                ? DATE_FORMAT
                : null
    if (!format) return
    for (let row = 1; row < aoa.length; row += 1) {
      const cell = ws[XLSX.utils.encode_cell({ r: row, c: index })]
      if (cell && cell.t === 'n') cell.z = format
    }
  })

  if (totals && records.length) {
    const totalRowIndex = aoa.length
    const totalRow = columns.map((column, index) => {
      if (index === 0) return 'TOTAL'
      const numeric = column.type === 'currency' || (column.custom && ['currency', 'number', 'percentage'].includes(column.custom.type))
      if (!numeric) return ''
      const letter = XLSX.utils.encode_col(index)
      const value = rows.reduce((sum, row) => sum + (Number(row[index]) || 0), 0)
      return { t: 'n', f: `SUM(${letter}2:${letter}${totalRowIndex})`, v: value, z: column.custom?.type === 'percentage' ? '0.0%' : CURRENCY_FORMAT }
    })
    totalRow.forEach((value, index) => {
      const cell = typeof value === 'object' ? value : { t: 's', v: String(value) }
      ws[XLSX.utils.encode_cell({ r: totalRowIndex, c: index })] = cell
    })
    ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: totalRowIndex, c: columns.length - 1 } })
    ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: totalRowIndex - 1, c: columns.length - 1 } }) }
  }

  return ws
}

/**
 * Money in the summary is always read from stored periods: actual quarters and
 * forecast quarters are summed separately, and a full-year forecast is its own
 * figure. They are never added together into one "spend" number.
 */
function periodTotals(records) {
  const sum = (filter) =>
    Math.round(
      records.reduce(
        (total, record) =>
          total + (record.periods || []).filter(filter).reduce((value, period) => value + Number(period.amount || 0), 0),
        0,
      ) * 100,
    ) / 100
  return {
    actual: sum((period) => period.kind === 'quarter' && period.valueType === 'actual'),
    forecast: sum((period) => period.kind === 'quarter' && period.valueType === 'forecast'),
    fyForecast: sum((period) => period.kind === 'fy'),
  }
}

function summarySheet({ records, meta, byQuarter }) {
  const money = (value) => Math.round(Number(value || 0) * 100) / 100
  const sum = (key) => money(records.reduce((total, record) => total + Number(record[key] || 0), 0))
  const budget = sum('totalBudgetFy')
  const spend = sum('spendFy')
  const costs = periodTotals(records)
  const years = [...new Set(records.flatMap((record) => (record.periods || []).map((period) => period.year)))].sort((a, b) => a - b)
  const rows = [
    ['brillo — Financial Export'],
    ['Report', meta.title || 'Consolidated records'],
    ['Period', meta.period || 'Whole year'],
    ['Generated', meta.generatedAt],
    ['Generated by', meta.userName || ''],
    [],
    ['Measure', 'Value'],
    ['Records', records.length],
    ['Total Budget FY', budget],
    ['Spend FY', spend],
    ['Remaining Budget', money(budget - spend)],
    ['Utilisation %', budget ? Math.round((spend / budget) * 1000) / 10 : ''],
    ['Actual quarterly cost (all years)', costs.actual],
    ['Forecast quarterly cost (all years)', costs.forecast],
    ['Full-year forecast (FY Forecast)', costs.fyForecast],
    ['Savings', sum('savings')],
    ['Excess', sum('excess')],
    [],
    ['Year-wise cost', 'Actual', 'Forecast', 'FY Forecast'],
    ...years.map((year) => {
      const of = (filter) =>
        money(
          records.reduce(
            (total, record) =>
              total +
              (record.periods || [])
                .filter((period) => period.year === year && filter(period))
                .reduce((value, period) => value + Number(period.amount || 0), 0),
            0,
          ),
        )
      return [
        year,
        of((period) => period.kind === 'quarter' && period.valueType === 'actual'),
        of((period) => period.kind === 'quarter' && period.valueType === 'forecast'),
        of((period) => period.kind === 'fy'),
      ]
    }),
    [],
    ['Quarter', 'Records', 'Budget', 'Spend', 'Actual cost', 'Savings', 'Excess'],
    ...byQuarter.map((row) => [row.name, row.records, row.budget, row.spend, row.cost, row.savings, row.excess]),
    [],
    ['Note', 'All values are read from stored records. Actual and forecast amounts are never combined. PO Date decides the reporting year and quarter.'],
  ]
  const ws = XLSX.utils.aoa_to_sheet(rows)
  ws['!cols'] = [{ wch: 32 }, { wch: 30 }, { wch: 16 }, { wch: 16 }, { wch: 16 }, { wch: 16 }, { wch: 16 }]
  return ws
}

function readmeSheet() {
  const rows = [
    ['Editing and reimporting this workbook'],
    [],
    ['1', 'Edit any value in the data sheets, or add new rows at the bottom.'],
    ['2', 'Keep the Record ID column as it is for existing records. It is how brillo recognises them — never rely on row numbers.'],
    ['3', 'Leave Record ID blank on a new row and brillo creates a new record when you upload the file.'],
    ['4', 'You may add your own columns. On import they become custom columns and are kept alongside the standard fields.'],
    ['5', 'Do not rename or delete the Record ID column.'],
    ['6', 'Cost Q1–Q4 are the canonical quarter fields for the record PO Date year. Reporting retains year-specific quarter values separately, so selecting a reporting year never mixes periods.'],
    ['7', 'FY columns such as FY\'26 F carry the full-year forecast for that year.'],
    ['8', 'Clearing a quarter cell removes that stored value. A year column that is absent from the file is left unchanged.'],
    ['9', 'PO Date decides the reporting year and quarter, so a full date (YYYY-MM-DD) is required for a record to appear in a period.'],
    ['10', 'Cost Type must read CAPEX or OPEX. Anything else is reported as unclassified rather than guessed.'],
  ]
  const ws = XLSX.utils.aoa_to_sheet(rows)
  ws['!cols'] = [{ wch: 6 }, { wch: 120 }]
  return ws
}

/**
 * Builds the complete workbook. CAPEX / OPEX sheets exist only when the export
 * contains records of that type, so an empty sheet is never presented as data.
 */
export function buildWorkbook({ records, customColumns = [], meta = {}, byQuarter = [] }) {
  const workbook = XLSX.utils.book_new()
  const periodColumnSet = buildPeriodColumns(records.flatMap((record) => record.periods || []))

  XLSX.utils.book_append_sheet(workbook, dataSheet(records, customColumns, periodColumnSet.columns), 'Consolidated Data')

  const capex = records.filter((record) => record.costTypeNormalized === 'CAPEX')
  const opex = records.filter((record) => record.costTypeNormalized === 'OPEX')
  if (capex.length) XLSX.utils.book_append_sheet(workbook, dataSheet(capex, customColumns, periodColumnSet.columns), 'CAPEX')
  if (opex.length) XLSX.utils.book_append_sheet(workbook, dataSheet(opex, customColumns, periodColumnSet.columns), 'OPEX')
  XLSX.utils.book_append_sheet(workbook, summarySheet({ records, meta, byQuarter }), 'Summary')
  XLSX.utils.book_append_sheet(workbook, readmeSheet(), 'Read me')

  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx', compression: true })
}
