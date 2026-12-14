import crypto from 'node:crypto'
import * as XLSX from 'xlsx'
import { detectSheetStructure } from '../../src/lib/excel.js'
import {
  ASSET_FIELDS,
  MAINTENANCE_FIELDS,
  STANDARD_ASSESSMENT_KEYS,
  TICKET_FIELDS,
  detectMapping,
  fieldLabel,
  mappedFieldCount,
  normalizeHeader,
} from '../../src/lib/fields.js'
import { parsePeriodHeader } from '../../src/lib/periods.js'
import { classifyCostType } from './costType.js'
import { HttpError } from './http.js'
import { dedupeKeyFor, normalizeAssessment } from './validate.js'

export const ACCEPTED_EXTENSIONS = ['.xlsx', '.xls', '.csv']

const MAX_SHEET_ROWS = 50000

export function isAcceptedFileName(name = '') {
  return ACCEPTED_EXTENSIONS.some((ext) => String(name).toLowerCase().endsWith(ext))
}

/** Reads a workbook buffer into plain matrices, with real Date cells. */
export function parseWorkbook(buffer, fileName = '') {
  let workbook
  try {
    workbook = XLSX.read(buffer, { type: 'buffer', cellDates: true })
  } catch {
    throw new HttpError(422, `“${fileName || 'This file'}” is not a readable Excel or CSV workbook`)
  }
  if (!workbook.SheetNames.length) throw new HttpError(422, 'The workbook has no worksheets')

  const sheets = workbook.SheetNames.map((name) => ({
    name,
    matrix: XLSX.utils.sheet_to_json(workbook.Sheets[name], { header: 1, raw: true, defval: '', blankrows: false }),
  }))

  return sheets
}

/** Picks the asset sheet: the one whose headers map to the most asset fields. */
function findAssetSheet(sheets) {
  const candidates = []
  for (const sheet of sheets) {
    if (!sheet.matrix.length) continue
    const structure = detectSheetStructure(sheet.matrix, ASSET_FIELDS)
    if (!structure) continue
    candidates.push({ sheetName: sheet.name, structure, mapped: mappedFieldCount(structure.mapping) })
  }
  if (!candidates.length) throw new HttpError(422, 'No worksheet with readable columns was found')
  candidates.sort((a, b) => b.mapped - a.mapped)
  const best = candidates[0]
  if (best.mapped === 0) {
    throw new HttpError(422, 'No recognisable asset columns were found. Expected headings such as Asset ID, Serial Number or PO Date.')
  }
  return best
}

function detectExtras(sheets, mainSheetName) {
  const extras = { tickets: null, maintenance: null }
  for (const sheet of sheets) {
    if (sheet.name === mainSheetName) continue
    if (!sheet.matrix.length) continue

    if (!extras.tickets) {
      const structure = detectSheetStructure(sheet.matrix, TICKET_FIELDS)
      if (structure && mappedFieldCount(structure.mapping) >= 3) {
        const mapping = structure.mapping
        const identity = mapping.ticketId != null || mapping.subject != null
        const timing = mapping.opened != null || mapping.resolved != null || mapping.resolutionHours != null
        const keywords = structure.headers.some((h) => /(ticket|issue|incident|case|helpdesk)/i.test(String(h)))
        if (identity && (timing || keywords)) {
          extras.tickets = { sheetName: sheet.name, headers: structure.headers, mapping, rows: structure.rows }
          continue
        }
      }
    }

    if (!extras.maintenance) {
      const structure = detectSheetStructure(sheet.matrix, MAINTENANCE_FIELDS)
      if (structure && mappedFieldCount(structure.mapping) >= 3) {
        const mapping = structure.mapping
        const operational = mapping.date != null || mapping.cost != null || mapping.status != null
        const identity = mapping.workOrder != null || mapping.assetRef != null || mapping.assetName != null
        const keywords = structure.headers.some((h) => /(mainten|repair|service|work order|fault)/i.test(String(h)))
        if (operational && identity && (keywords || mapping.workOrder != null)) {
          extras.maintenance = { sheetName: sheet.name, headers: structure.headers, mapping, rows: structure.rows }
        }
      }
    }
  }
  return extras
}

function coerceMapping(mapping, headers, overrides = {}) {
  const next = { ...mapping }
  const applied = []
  for (const [key, value] of Object.entries(overrides || {})) {
    if (!ASSET_FIELDS.some((field) => field.key === key)) continue
    if (value === null || value === '' || value === -1) {
      delete next[key]
      continue
    }
    const index = Number(value)
    if (!Number.isInteger(index) || index < 0 || index >= headers.length) continue
    for (const [existingKey, existingIndex] of Object.entries(next)) {
      if (existingIndex === index && existingKey !== key) delete next[existingKey]
    }
    next[key] = index
    applied.push(key)
  }
  return { mapping: next, applied }
}

const valueAt = (cells, mapping, key) => (mapping[key] == null ? '' : cells[mapping[key]])

/**
 * Finds a CAPEX/OPEX column by its values when no header matched a Cost Type
 * synonym. Only columns whose filled cells read as CAPEX or OPEX qualify, so a
 * device classification column (Hardware / Software) is never treated as cost
 * type, and nothing is guessed for rows that do not say CAPEX or OPEX.
 */
function sniffCostTypeColumn(headers, rows, mapping) {
  if (mapping.costType != null) return null
  const usedColumns = new Set(Object.values(mapping))
  const sample = rows.slice(0, 200)
  let best = null
  for (let index = 0; index < headers.length; index += 1) {
    if (usedColumns.has(index)) continue
    let filled = 0
    let classified = 0
    for (const row of sample) {
      const value = String(row.cells[index] ?? '').trim()
      if (!value) continue
      filled += 1
      if (classifyCostType(value) !== 'UNCLASSIFIED') classified += 1
    }
    if (!filled || classified / filled < 0.9) continue
    if (!best || classified > best.classified) best = { index, classified, filled }
  }
  return best
}

/**
 * Reads year-wise quarter and FY forecast headers out of the worksheet.
 * "Q1'26 A" → Q1 of 2026, actual. "Q3'27 F" → Q3 of 2027, forecast. The same
 * period appearing in two columns is returned as a duplicate so the import can
 * be reviewed instead of one column silently overwriting the other.
 */
function detectPeriodColumns(headers) {
  const columns = []
  headers.forEach((header, index) => {
    const parsed = parsePeriodHeader(header)
    if (!parsed) return
    columns.push({ index, ...parsed, label: String(header).trim() })
  })
  const groups = new Map()
  columns.forEach((column) => {
    const key = `${column.kind}|${column.year ?? ''}|${column.quarter || ''}|${column.valueType}`
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(column)
  })
  const duplicates = [...groups.values()]
    .filter((group) => group.length > 1)
    .map((group) => ({
      label: `${group[0].quarter || 'FY'} ${group[0].year ?? 'current year'} ${group[0].valueType}`,
      columns: group.map((column) => column.label),
    }))
  return { columns, duplicates }
}

function inputFromCells(cells, mapping, extras = {}) {
  return {
    assetId: valueAt(cells, mapping, 'assetId'),
    serial: valueAt(cells, mapping, 'serial'),
    name: valueAt(cells, mapping, 'name'),
    category: valueAt(cells, mapping, 'category'),
    brand: valueAt(cells, mapping, 'brand'),
    model: valueAt(cells, mapping, 'model'),
    quantity: valueAt(cells, mapping, 'quantity'),
    employee: valueAt(cells, mapping, 'employee'),
    department: valueAt(cells, mapping, 'department'),
    location: valueAt(cells, mapping, 'location'),
    assetStatus: valueAt(cells, mapping, 'status'),
    purchaseDate: valueAt(cells, mapping, 'purchaseDate'),
    price: valueAt(cells, mapping, 'price'),
    currentValue: valueAt(cells, mapping, 'currentValue'),
    warrantyStart: valueAt(cells, mapping, 'warrantyStart'),
    warrantyEnd: valueAt(cells, mapping, 'warrantyEnd'),
    storage: valueAt(cells, mapping, 'storage'),
    storageType: valueAt(cells, mapping, 'storageType'),
    ram: valueAt(cells, mapping, 'ram'),
    processor: valueAt(cells, mapping, 'processor'),
    os: valueAt(cells, mapping, 'os'),
    vendorName: valueAt(cells, mapping, 'supplier') || extras.vendorName || '',
    assessmentStatus: valueAt(cells, mapping, 'assessmentStatus'),
    notes: valueAt(cells, mapping, 'notes'),
    costType: valueAt(cells, mapping, 'costType'),
    projectId: valueAt(cells, mapping, 'projectId'),
    projectName: valueAt(cells, mapping, 'projectName'),
    memo: valueAt(cells, mapping, 'memo'),
    description: valueAt(cells, mapping, 'description'),
    bau: valueAt(cells, mapping, 'bau'),
    remarks: valueAt(cells, mapping, 'remarks'),
    totalBudgetFy: valueAt(cells, mapping, 'totalBudgetFy'),
    spendFy: valueAt(cells, mapping, 'spendFy'),
    savings: valueAt(cells, mapping, 'savings'),
    excess: valueAt(cells, mapping, 'excess'),
    po: valueAt(cells, mapping, 'po'),
    poDate: valueAt(cells, mapping, 'poDate'),
    pr: valueAt(cells, mapping, 'pr'),
    prDate: valueAt(cells, mapping, 'prDate'),
    employeeGl: valueAt(cells, mapping, 'employeeGl'),
  }
}

/**
 * Header matching is case-insensitive and whitespace-insensitive everywhere.
 * Two columns that normalise to the same thing are therefore genuine
 * duplicates and worth flagging.
 */
function detectDuplicateHeaders(headers) {
  // cleanHeaders() suffixes a repeated label with " (2)" so React keys and
  // column lookups stay unique; the base label is what makes it a duplicate.
  const baseHeader = (header) => String(header ?? '').replace(/\s*\(\d+\)\s*$/, '')
  const byNormalized = new Map()
  headers.forEach((header, index) => {
    const normalized = normalizeHeader(baseHeader(header))
    if (!normalized) return
    if (!byNormalized.has(normalized)) byNormalized.set(normalized, [])
    byNormalized.get(normalized).push({ index, header: String(baseHeader(header)).trim() })
  })
  const exact = [...byNormalized.entries()]
    .filter(([, columns]) => columns.length > 1)
    .map(([normalized, columns]) => ({ normalized, columns: columns.map((column) => column.header) }))

  const fieldColumns = new Map()
  headers.forEach((header, index) => {
    const normalized = normalizeHeader(header)
    if (!normalized) return
    ASSET_FIELDS.forEach((field) => {
      if (!field.synonyms.some((synonym) => normalizeHeader(synonym) === normalized)) return
      if (!fieldColumns.has(field.key)) fieldColumns.set(field.key, [])
      fieldColumns.get(field.key).push({ index, header: String(header).trim() })
    })
  })
  const fields = [...fieldColumns.entries()]
    .filter(([, columns]) => columns.length > 1)
    .map(([key, columns]) => ({ field: key, label: fieldLabel(key), columns: columns.map((column) => column.header) }))

  return { exact, fields }
}

/**
 * Parses + validates every row of the asset sheet. No record is written here;
 * this powers the preview and is re-run when the import is committed.
 */
export function analyseWorkbook(buffer, { fileName = '', overrides = {}, financialYear = null } = {}) {
  const sheets = parseWorkbook(buffer, fileName)
  const { sheetName, structure } = findAssetSheet(sheets)
  const { mapping, applied } = coerceMapping(structure.mapping, structure.headers, overrides)
  // When the register has no recognisable Cost Type heading, a column of
  // CAPEX/OPEX values still identifies itself. Only an explicit user unmapping
  // suppresses this, so the CAPEX and OPEX modules see the same rows that were
  // imported at Assessment Records.
  const sniffedCostType = applied.includes('costType')
    ? null
    : sniffCostTypeColumn(structure.headers, structure.rows, mapping)
  if (sniffedCostType) mapping.costType = sniffedCostType.index

  // Quarter headers with an omitted year fall back to the row's PO Date year.
  const detected = detectPeriodColumns(structure.headers)
  const periodColumns = detected.columns
  const extras = detectExtras(sheets, sheetName)

  if (structure.rows.length > MAX_SHEET_ROWS) {
    throw new HttpError(413, `This sheet has ${structure.rows.length} rows; the limit is ${MAX_SHEET_ROWS}. Split the file and import in parts.`)
  }

  // Nothing in a sheet is mandatory: a workbook without a PO Date column or an
  // identity column still imports, and each row keeps whatever cells it has.
  const missingMandatory = []

  const duplicates = detectDuplicateHeaders(structure.headers)
  const standard = {
    total: STANDARD_ASSESSMENT_KEYS.length,
    matched: STANDARD_ASSESSMENT_KEYS.filter((key) => mapping[key] != null).map((key) => ({ key, label: fieldLabel(key) })),
    missing: STANDARD_ASSESSMENT_KEYS.filter((key) => mapping[key] == null).map((key) => ({ key, label: fieldLabel(key) })),
    periodColumns: periodColumns.map((column) => column.label),
    hasFyForecast: periodColumns.some((column) => column.kind === 'fy'),
  }
  standard.matchedCount = standard.matched.length
  standard.isStandardTemplate = standard.matchedCount >= 5
  standard.duplicatePeriods = detected.duplicates

  const usedColumns = new Set(Object.values(mapping))
  const duplicateColumnNames = new Set(duplicates.exact.flatMap((entry) => entry.columns))
  const periodIndexes = new Set(periodColumns.map((column) => column.index))
  const ignoredHeader = /^(total|year|quarter|last updated)$/
  // Every column that is not part of the standard structure is preserved as a
  // custom column on import instead of being discarded.
  const extraColumns = structure.headers
    .map((label, index) => ({ label: String(label ?? '').trim(), index }))
    .filter(({ label, index }) => {
      if (!label) return false
      if (usedColumns.has(index)) return false
      if (periodIndexes.has(index)) return false
      if (duplicateColumnNames.has(label)) return false
      if (ignoredHeader.test(normalizeHeader(label))) return false
      return true
    })
  const unrecognised = extraColumns.map((entry) => entry.label)

  const rows = []
  const seenKeys = new Map()
  const vendorNames = new Set()
  const vendorNameCounts = new Map()
  let missingVendorName = 0

  structure.rows.forEach((row) => {
    const cells = row.cells
    const input = inputFromCells(cells, mapping)
    if (periodColumns.length) {
      input.periods = periodColumns
        .filter((column) => String(cells[column.index] ?? '').trim() !== '')
        .map((column) => ({
          kind: column.kind,
          quarter: column.quarter,
          year: column.year,
          valueType: column.valueType,
          amount: cells[column.index],
        }))
    }
    const result = normalizeAssessment(input, { source: 'excel', fallbackYear: financialYear })
    // A row with no identity column still needs a stable key, so it is
    // identified by its own cells: re-uploading the same sheet skips it. The
    // key covers the whole business entry, so a second cost line under the
    // same PO (different project, memo, vendor, cost type or amounts) is kept.
    if (!result.record.dedupeKey) result.record.dedupeKey = dedupeKeyFor(result.record)
    const dupes = []
    if (result.record.dedupeKey) {
      if (seenKeys.has(result.record.dedupeKey)) {
        dupes.push(`Duplicate of row ${seenKeys.get(result.record.dedupeKey)}: every Budget field matches that row (same project, PO, cost type, vendor and amounts)`)
      } else {
        seenKeys.set(result.record.dedupeKey, row.__row)
      }
    }
    if (result.record.vendorName) {
      vendorNames.add(result.record.vendorName)
      vendorNameCounts.set(result.record.vendorName, (vendorNameCounts.get(result.record.vendorName) || 0) + 1)
    } else {
      missingVendorName += 1
    }
    if (result.errors.length === 0 && dupes.length) {
      result.errors.push(...dupes)
      result.valid = false
    }

    // Every message names the sheet row it belongs to, so a preview or an
    // aggregated warning list can never point at the wrong line.
    const rowPrefix = `Row ${row.__row}: `
    rows.push({
      rowNumber: row.__row,
      record: result.record,
      errors: result.errors.map((message) => `${rowPrefix}${message}`),
      warnings: result.warnings.map((message) => `${rowPrefix}${message}`),
      valid: result.valid,
      raw: cells,
    })
  })

  const costSplit = rows.reduce((acc, row) => {
    const bucket = classifyCostType(row.record.costType)
    acc[bucket] += 1
    return acc
  }, { CAPEX: 0, OPEX: 0, UNCLASSIFIED: 0 })

  return {
    fileName,
    sheetName,
    sheetNames: sheets.map((sheet) => sheet.name),
    headers: structure.headers,
    mapping,
    costTypeColumn: mapping.costType != null ? String(structure.headers[mapping.costType] ?? '') : null,
    costTypeAutoDetected: Boolean(sniffedCostType),
    costSplit,
    overridesApplied: applied,
    missingMandatory,
    standard,
    financialYear: financialYear ?? null,
    duplicates: { ...duplicates, periods: detected.duplicates },
    periodColumns,
    extraColumns,
    unrecognised,
    extras,
    rows,
    vendorNames: [...vendorNames],
    vendorNameCounts: [...vendorNameCounts.entries()].map(([name, count]) => ({ name, count })),
    missingVendorName,
  }
}

/**
 * Stable identity of one Budget line, independent of its amounts.
 * A re-uploaded file, or the same line with a changed Total Budget FY, is the
 * same line: it must never become a second record and a second deduction.
 * A row with no identity at all has no line key, so blank rows never collide.
 */
export function budgetLineKey(record = {}) {
  const parts = [record.projectId, record.po, record.poDate, record.department, record.costType, record.memo, record.pr]
    .map((value) => String(value ?? '').trim().toLowerCase())
  if (!parts.slice(0, 2).some(Boolean) && !parts[6]) return null
  return parts.join('|')
}

export function summarise(rows, existingKeys = new Set(), lineKeys = new Set()) {
  let valid = 0
  let invalid = 0
  let duplicates = 0
  let warnings = 0
  rows.forEach((row) => {
    if (!row.valid) {
      invalid += 1
      return
    }
    const line = budgetLineKey(row.record)
    const sameLine = Boolean(line && lineKeys.has(line))
    if (existingKeys.has(row.record.dedupeKey) || sameLine) {
      duplicates += 1
      row.duplicate = true
      if (sameLine && !existingKeys.has(row.record.dedupeKey)) {
        row.warnings = [...row.warnings, 'This Budget line is already stored; the stored values were kept and nothing was deducted twice']
      }
      if (row.warnings.length) warnings += 1
      return
    }
    valid += 1
    if (row.warnings.length) warnings += 1
  })
  return { total: rows.length, valid, invalid, duplicates, warnings }
}

/** Payload for the browser: summary + a capped sample of rows. */
export function toPreviewPayload(analysis, existingKeys, { limit = 200, lineKeys = new Set() } = {}) {
  const summary = summarise(analysis.rows, existingKeys, lineKeys)
  const sample = analysis.rows.slice(0, limit).map((row) => ({
    rowNumber: row.rowNumber,
    valid: row.valid,
    duplicate: Boolean(row.duplicate),
    errors: row.errors,
    warnings: row.warnings,
    record: {
      assetId: row.record.assetId,
      serial: row.record.serial,
      name: row.record.name,
      category: row.record.category,
      department: row.record.department,
      location: row.record.location,
      vendorName: row.record.vendorName,
      assessmentYear: row.record.assessmentYear,
      assessmentQuarter: row.record.assessmentQuarter,
      assessmentStatus: row.record.assessmentStatus,
      price: row.record.price,
      quantity: row.record.quantity,
      costType: row.record.costType,
      costBucket: classifyCostType(row.record.costType),
      projectId: row.record.projectId,
      projectName: row.record.projectName,
      memo: row.record.memo,
      description: row.record.description,
      bau: row.record.bau,
      remarks: row.record.remarks,
      totalBudgetFy: row.record.totalBudgetFy,
      spendFy: row.record.spendFy,
      savings: row.record.savings,
      excess: row.record.excess,
      po: row.record.po,
      poDate: row.record.poDate,
      pr: row.record.pr,
      prDate: row.record.prDate,
      employeeGl: row.record.employeeGl,
      periods: row.record.periods,
    },
  }))

  return {
    fileName: analysis.fileName,
    sheetName: analysis.sheetName,
    sheetNames: analysis.sheetNames,
    headers: analysis.headers,
    mapping: analysis.mapping,
    mappedFields: Object.keys(analysis.mapping).filter((key) => analysis.mapping[key] != null),
    missingMandatory: analysis.missingMandatory,
    poDateColumn: analysis.mapping.poDate ?? null,
    costTypeColumn: analysis.costTypeColumn ?? null,
    costTypeAutoDetected: Boolean(analysis.costTypeAutoDetected),
    costSplit: analysis.costSplit || { CAPEX: 0, OPEX: 0, UNCLASSIFIED: 0 },
    standard: analysis.standard,
    financialYear: analysis.financialYear ?? null,
    duplicates: analysis.duplicates,
    periodColumns: (analysis.periodColumns || []).map((column) => ({
      label: column.label,
      kind: column.kind,
      year: column.year,
      quarter: column.quarter,
      valueType: column.valueType,
    })),
    extraColumns: (analysis.extraColumns || []).map((column) => column.label),
    unrecognised: analysis.unrecognised,
    supportingSheets: {
      tickets: analysis.extras.tickets?.sheetName || null,
      maintenance: analysis.extras.maintenance?.sheetName || null,
    },
    summary,
    truncated: analysis.rows.length > limit,
    rows: sample,
  }
}

export function extractVendorNames(analysis) {
  return analysis.vendorNames || []
}

export { detectMapping }
