import { HARDWARE_FIELDS, HARDWARE_FIELD_BY_KEY, hardwareIdentity, matchHardwareHeader } from '../../src/lib/hardwareFields.js'
import { detectMapping } from '../../src/lib/fields.js'
import { parseWorkbook } from './excel.js'
import { HttpError } from './http.js'
import { isoDate, parseAssessmentDate } from './validate.js'

const MAX_ROWS = 20000

// Headings that only a Hardware register carries. Department, Location, Vendor
// and Model appear in both modules, so they never decide the module on their own.
const HARDWARE_ONLY_FIELDS = new Set([
  'assignedTo', 'assignedNumber', 'assignedEmail', 'ci', 'modelDisplayName', 'installStatus', 'stockroom',
  'poNumber', 'leaseId', 'managedBy', 'company', 'sysUpdatedBy', 'uAssetConsolidate', 'comments',
])

// Headings that prove a sheet is a SAM licence list, even when it carries a few
// Hardware-looking columns next to them.
const SAM_ONLY_LABELS = new Set(
  ['software name', 'software vendor', 'software status', 'expire date', 'licence type', 'licence quantity', 'license type', 'license quantity']
    .map((label) => label.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()),
)

// Headings that only a Budget workbook carries (the shared field catalogue).
const BUDGET_ONLY_FIELDS = [
  'costType', 'projectId', 'projectName', 'memo', 'description', 'bau', 'remarks', 'employeeGl',
  'totalBudgetFy', 'spendFy', 'savings', 'excess', 'poDate', 'pr', 'prDate',
]

/**
 * True when a workbook is a Hardware register rather than a Budget sheet.
 *
 * The Budget importer is deliberately forgiving, so a Hardware file used to be
 * accepted there and became a Budget record. The check needs two conditions: an
 * asset identity plus Hardware-only headings, and no Budget-only heading. A
 * Budget sheet that happens to contain Department or Vendor is never caught.
 */
export function looksLikeHardwareWorkbook(headers = []) {
  const list = Array.isArray(headers) ? headers.filter(Boolean) : []
  if (!list.length) return false
  const normalized = list.map((header) => String(header).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim())
  if (normalized.some((header) => SAM_ONLY_LABELS.has(header))) return false
  const budgetMapping = detectMapping(list)
  if (BUDGET_ONLY_FIELDS.some((key) => budgetMapping[key] != null)) return false
  const matches = new Set(list.map((header) => matchHardwareHeader(header)).filter(Boolean))
  const identity = matches.has('assetTag') || matches.has('serialNumber')
  const hardwareOnly = [...matches].filter((key) => HARDWARE_ONLY_FIELDS.has(key))
  if (!identity || !hardwareOnly.length) return false
  return hardwareOnly.length >= 2 || matches.size >= 5
}

const cellText = (value) => {
  if (value == null) return null
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : isoDate(value.getFullYear(), value.getMonth() + 1, value.getDate())
  }
  const text = String(value).replace(/\s+/g, ' ').trim()
  return text ? text.slice(0, 2000) : null
}

const dateText = (value) => {
  if (value == null || String(value).trim() === '') return { value: null }
  const parts = parseAssessmentDate(value)
  if (!parts) return { value: null, error: `“${String(value).slice(0, 40)}” is not a valid date` }
  return { value: isoDate(parts.year, parts.month, parts.day) }
}

/** The first row that looks like a header: at least two non-empty cells. */
function findHeaderRow(matrix) {
  for (let index = 0; index < Math.min(matrix.length, 15); index += 1) {
    const filled = (matrix[index] || []).filter((cell) => String(cell ?? '').trim() !== '')
    if (filled.length >= 2) return index
  }
  return matrix.length ? 0 : -1
}

function sheetAnalysis(sheet, mapping) {
  const matrix = Array.isArray(sheet.matrix) ? sheet.matrix : []
  const headerRow = findHeaderRow(matrix)
  if (headerRow < 0) return null
  const headerCells = matrix[headerRow] || []
  const headers = headerCells.map((cell) => String(cell ?? '').trim())
  if (!headers.some(Boolean)) return null

  const columns = headers.map((header, index) => ({
    header,
    index,
    field: Object.prototype.hasOwnProperty.call(mapping, header)
      ? (mapping[header] || null)
      : matchHardwareHeader(header),
  }))

  // Which source column feeds each field. A header the user mapped explicitly
  // wins; otherwise the first column with data across the sheet is used, and
  // the remaining columns stay in the stored raw row instead of being dropped.
  const rows = []
  for (let index = headerRow + 1; index < matrix.length; index += 1) {
    const cells = matrix[index] || []
    const filled = cells.some((cell) => String(cell ?? '').trim() !== '')
    if (!filled) continue
    rows.push({ rowNumber: index + 1, cells: headers.map((_, cellIndex) => cells[cellIndex] ?? null) })
    if (rows.length >= MAX_ROWS) break
  }

  const effective = new Map()
  const conflicts = []
  const byField = new Map()
  for (const column of columns) {
    if (!column.field || !HARDWARE_FIELD_BY_KEY.has(column.field)) continue
    if (!byField.has(column.field)) byField.set(column.field, [])
    byField.get(column.field).push(column)
  }
  for (const [fieldKey, group] of byField) {
    const field = HARDWARE_FIELD_BY_KEY.get(fieldKey)
    let chosen = group[0]
    const explicit = group.find((column) =>
      Object.prototype.hasOwnProperty.call(mapping, column.header) && mapping[column.header] === fieldKey,
    )
    if (explicit) {
      chosen = explicit
    } else if (group.length > 1) {
      const withData = group.find((column) => rows.some((row) => String(row.cells[column.index] ?? '').trim() !== ''))
      if (withData) chosen = withData
    }
    effective.set(fieldKey, chosen)
    if (group.length > 1) {
      conflicts.push({
        field: fieldKey,
        label: field.label,
        headers: group.map((column) => column.header),
        chosen: chosen.header,
      })
    }
  }

  return { sheetName: sheet.name, headerRow, headers, columns, rows, effective, conflicts }
}

function recordValues(source, effective) {
  const values = {}
  const errors = []
  const warnings = []
  for (const field of HARDWARE_FIELDS) {
    const column = effective.get(field.key)
    const raw = column ? source.cells[column.index] : null
    if (field.type === 'date') {
      const parsed = dateText(raw)
      values[field.key] = parsed.value
      if (parsed.error) warnings.push(`${field.label} ${parsed.error}; the date was not saved`)
    } else {
      values[field.key] = cellText(raw)
    }
  }
  if (values.warrantyExpiration == null && source.cells.every((cell) => String(cell ?? '').trim() === '')) {
    return { values, errors, warnings }
  }
  if (!values.assetTag && !values.serialNumber) {
    errors.push('An Asset Tag or Serial Number is required to identify this record')
  }
  if (values.assignedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(values.assignedEmail)) {
    warnings.push(`Assigned Employee Email “${values.assignedEmail.slice(0, 60)}” does not look like an email address`)
  }
  return { values, errors, warnings }
}

/** Canonical values read from a stored hardware row. */
export function valuesFromRecord(record) {
  const values = {}
  for (const field of HARDWARE_FIELDS) values[field.key] = record?.[field.column] ?? null
  return values
}

const comparable = (value) => String(value ?? '').trim().toLowerCase()

function changedFields(values, existing) {
  if (!existing) return []
  return HARDWARE_FIELDS
    .filter((field) => comparable(values[field.key]) !== comparable(existing[field.column]))
    .map((field) => field.label)
}

/**
 * Reads a Hardware workbook.
 *
 * Nothing is written here: the caller decides to import only after it has shown
 * the mapping, the conflicts and the row-by-row result. A duplicate is never
 * silently inserted: an unchanged existing record is skipped and a changed one
 * is marked for update in place.
 */
export function analyseHardwareWorkbook({ buffer, fileName, mapping = {}, existingRows = [] }) {
  let sheets
  try {
    sheets = parseWorkbook(buffer, fileName)
  } catch (error) {
    throw new HttpError(422, error.message || 'The workbook could not be read')
  }

  const candidates = sheets
    .map((sheet) => sheetAnalysis(sheet, mapping))
    .filter(Boolean)
    .map((analysis) => ({
      analysis,
      score: analysis.effective.size,
    }))
    .sort((a, b) => b.score - a.score)

  if (!candidates.length) throw new HttpError(422, 'The workbook has no readable worksheet')
  const selected = candidates[0].analysis
  if (!selected.effective.size) {
    throw new HttpError(422, 'No Hardware columns were recognised. Map at least one column to continue.')
  }

  const existingByIdentity = new Map()
  for (const row of existingRows) {
    const identity = hardwareIdentity(valuesFromRecord(row))
    if (identity && !existingByIdentity.has(identity)) existingByIdentity.set(identity, row)
  }

  const seen = new Map()
  const rows = []
  for (const source of selected.rows) {
    const { values, errors, warnings } = recordValues(source, selected.effective)
    const identity = hardwareIdentity(values)
    const existing = identity ? existingByIdentity.get(identity) || null : null
    const changed = changedFields(values, existing)
    let duplicate = null
    let action = 'create'
    if (identity && seen.has(identity)) {
      duplicate = 'file'
      action = 'skip'
      warnings.push(`Duplicate of row ${seen.get(identity)} in this file`)
    } else {
      if (identity) seen.set(identity, source.rowNumber)
      if (existing) {
        duplicate = 'database'
        action = changed.length ? 'update' : 'skip'
        warnings.push(changed.length ? `Existing record will be updated: ${changed.join(', ')}` : 'Existing record is unchanged')
      }
    }
    if (errors.length) action = 'invalid'
    rows.push({
      rowNumber: source.rowNumber,
      values,
      raw: source.cells,
      errors,
      warnings,
      duplicate,
      action,
      existingId: existing?.id || null,
    })
  }

  const invalid = rows.filter((row) => row.action === 'invalid').length
  const update = rows.filter((row) => row.action === 'update').length
  const create = rows.filter((row) => row.action === 'create').length
  const duplicates = rows.filter((row) => row.duplicate === 'file' || row.action === 'skip').length

  return {
    sheetName: selected.sheetName,
    headers: selected.headers,
    columns: selected.columns.map((column) => ({
      header: column.header,
      index: column.index,
      field: column.field,
      label: column.field ? HARDWARE_FIELD_BY_KEY.get(column.field)?.label || null : null,
    })),
    mappedColumns: [...selected.effective.keys()],
    missingColumns: HARDWARE_FIELDS
      .filter((field) => !selected.effective.has(field.key))
      .map((field) => field.label),
    conflicts: selected.conflicts,
    rows,
    summary: {
      total: rows.length,
      create,
      update,
      duplicates,
      invalid,
      ready: create + update,
    },
  }
}

export { HARDWARE_FIELDS }
