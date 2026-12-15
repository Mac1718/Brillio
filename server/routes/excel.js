import express from 'express'
import crypto from 'node:crypto'
import * as XLSX from 'xlsx'
import multer from 'multer'
import { config } from '../config.js'
import { one, query, tx } from '../db.js'
import { authenticate, requireWrite } from '../auth.js'
import { HttpError } from '../lib/http.js'
import { buildWorkbook } from '../lib/excelWorkbook.js'
import { ASSET_FIELDS, normalizeHeader } from '../../src/lib/fields.js'
import { classificationFromPoDate, dedupeKeyFor, normalizeAssessment } from '../lib/validate.js'
import { classifyCostType } from '../lib/costType.js'
import { assessmentFinancialYear } from '../lib/budget.js'
import { financialYearLabelStart, financialYearSpendValue } from '../lib/fySpend.js'
import { normalisePeriods, parsePeriodHeader, periodKeyOf, periodSignature } from '../../src/lib/periods.js'
import { mergeMappedPeriods, periodsForRecord, periodsForRecords, replacePeriods } from '../lib/periodStore.js'
import { customValuesForRecords, listCustomColumns, createCustomColumn, saveCustomValues } from '../lib/customFields.js'
import { diffRecords, writeAudit, AUDIT_LABELS } from '../lib/audit.js'
import { saveUpload, discardUpload } from '../lib/storedFiles.js'
import { BASE_SELECT, shapeAssessment, INSERT_SQL, INSERT_COLUMNS, insertValues, UPDATE_SQL, updateValues } from './assessments.js'

const router = express.Router()
router.use(authenticate)

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 1 } })

const DEFAULT_INPUT_KEYS = { status: 'assetStatus', supplier: 'vendorName' }

function attachCustom(records, values) {
  return records.map((record) => ({ ...record, custom: values[record.id] || {} }))
}

/**
 * GET /api/excel/export
 *
 * scope=all | filtered | capex | opex | quarter | selection | template
 * Filters: year, quarter, costType, search, ids (comma separated for selection)
 * A template export is the same workbook with no data rows, used as a blank
 * register that can be filled in and imported back.
 */
router.get('/export', async (req, res, next) => {
  try {
    const scope = String(req.query.scope || 'filtered')
    const isTemplate = scope === 'template'
    const year = req.query.year ? Number(req.query.year) : null
    const quarter = ['Q1', 'Q2', 'Q3', 'Q4'].includes(String(req.query.quarter || '').toUpperCase())
      ? String(req.query.quarter).toUpperCase()
      : null
    const costType = ['CAPEX', 'OPEX'].includes(String(req.query.costType || '').toUpperCase())
      ? String(req.query.costType).toUpperCase()
      : null
    const search = String(req.query.search || '').trim().toLowerCase()
    const ids = String(req.query.ids || '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean)

    let rows = await query(`${BASE_SELECT} ORDER BY COALESCE(a.po_date, '') DESC, a.created_at DESC`)
    const sourceHeadersById = new Map(rows.map((row) => [row.id, row.source_headers]))
    let records = rows.map(shapeAssessment)

    if (scope === 'selection') {
      if (!ids.length) throw new HttpError(422, 'Select the records to export')
      const wanted = new Set(ids)
      records = records.filter((record) => wanted.has(record.id))
    } else {
      if (year != null) records = records.filter((record) => record.assessmentYear === year)
      if (quarter) records = records.filter((record) => record.assessmentQuarter === quarter)
      if (scope === 'capex') records = records.filter((record) => record.costTypeNormalized === 'CAPEX')
      if (scope === 'opex') records = records.filter((record) => record.costTypeNormalized === 'OPEX')
      if (costType) records = records.filter((record) => record.costTypeNormalized === costType)
      if (search) {
        records = records.filter((record) =>
          [record.assetId, record.serial, record.name, record.department, record.vendorName, record.projectId, record.projectName, record.memo]
            .filter(Boolean)
            .some((value) => String(value).toLowerCase().includes(search)),
        )
      }
    }

    if (!records.length && !isTemplate) throw new HttpError(404, 'No records match this export')
    if (isTemplate) records = []

    // Year-wise quarters and FY forecasts travel with the record so the
    // workbook can carry every financial year it holds, not just the PO year.
    const periods = isTemplate ? {} : await periodsForRecords(records.map((record) => record.id))
    records = records.map((record) => ({ ...record, periods: periods[record.id] || [] }))
    const periodDefinitions = records.flatMap((record) => {
      try {
        const headers = JSON.parse(sourceHeadersById.get(record.id) || '[]')
        return Array.isArray(headers) ? headers.map(parsePeriodHeader).filter((period) => period?.year != null) : []
      } catch {
        return []
      }
    })

    const customColumns = isTemplate ? [] : await listCustomColumns('assessments')
    const values = isTemplate ? {} : await customValuesForRecords(records.map((record) => record.id))
    const withCustom = isTemplate ? [] : attachCustom(records, values).map((record) => ({
      ...record,
      dynamicFySpend: financialYearSpendValue(record.custom, customColumns, record.assessmentYear),
    }))
    if (!isTemplate) {
      const spendById = new Map(withCustom.map((record) => [record.id, record.dynamicFySpend]))
      records = records.map((record) => ({ ...record, dynamicFySpend: spendById.get(record.id) || 0 }))
    }

    const actualCost = (record, label) =>
      (record.periods || [])
        .filter(
          (period) =>
            period.kind === 'quarter' &&
            period.valueType === 'actual' &&
            period.quarter === label &&
            (year == null || period.year === year),
        )
        .reduce((total, period) => total + Number(period.amount || 0), 0)

    const byQuarter = ['Q1', 'Q2', 'Q3', 'Q4'].map((label) => {
      const bucket = records.filter((record) => record.assessmentQuarter === label)
      const sum = (key) => bucket.reduce((total, record) => total + Number(record[key] || 0), 0)
      return {
        name: label,
        records: bucket.length,
        budget: Math.round(sum('totalBudgetFy') * 100) / 100,
        spend: Math.round(bucket.reduce((total, record) => total + Number(record.dynamicFySpend || 0), 0) * 100) / 100,
        cost: Math.round(bucket.reduce((total, record) => total + actualCost(record, label), 0) * 100) / 100,
        savings: Math.round(sum('savings') * 100) / 100,
        excess: Math.round(sum('excess') * 100) / 100,
      }
    })

    const periodLabel = quarter ? `${year || 'All years'} · ${quarter}` : year ? `FY ${year}` : 'All periods'
    const buffer = buildWorkbook({
      records: withCustom,
      customColumns,
      byQuarter,
      periodDefinitions,
      meta: {
        title: isTemplate ? 'Blank register template' : scope === 'capex' ? 'CAPEX records' : scope === 'opex' ? 'OPEX records' : 'Consolidated records',
        period: periodLabel,
        generatedAt: new Date().toISOString(),
        userName: req.user.name,
      },
    })

    const stamp = new Date().toISOString().slice(0, 10)
    const name = `brillo_${scope === 'selection' ? 'selected' : scope}_${periodLabel.replace(/[^0-9A-Za-z]+/g, '_')}_${stamp}.xlsx`
    res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    res.set('Cache-Control', 'private, no-store')
    res.set('Content-Disposition', `attachment; filename="${name}"`)
    res.set('Content-Length', String(buffer.length))
    res.set('X-Record-Count', String(isTemplate ? 0 : records.length))
    res.send(buffer)
  } catch (error) {
    next(error)
  }
})

/** Header label -> standard field key, built from the shared field catalogue. */
function labelIndex() {
  const map = new Map()
  ASSET_FIELDS.forEach((field) => {
    map.set(normalizeHeader(field.label), field.key)
    field.synonyms.forEach((synonym) => {
      if (!map.has(normalizeHeader(synonym))) map.set(normalizeHeader(synonym), field.key)
    })
  })
  return map
}

function pickSheet(workbook) {
  const preferred = workbook.SheetNames.find((name) => normalizeHeader(name) === 'consolidated data')
  if (preferred) return preferred
  for (const name of workbook.SheetNames) {
    const matrix = XLSX.utils.sheet_to_json(workbook.Sheets[name], { header: 1, raw: true, defval: '', blankrows: false })
    const head = matrix.slice(0, 6).flat().map((cell) => normalizeHeader(cell))
    if (head.includes('record id')) return name
  }
  throw new HttpError(422, 'No sheet with a Record ID column was found. Export a workbook from brillo and edit that copy.')
}

function readWorkbook(buffer) {
  let workbook
  try {
    workbook = XLSX.read(buffer, { type: 'buffer', cellDates: true })
  } catch {
    throw new HttpError(422, 'That file is not a readable Excel workbook')
  }
  if (!workbook.SheetNames.length) throw new HttpError(422, 'The workbook has no worksheets')
  const sheetName = pickSheet(workbook)
  const matrix = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { header: 1, raw: true, defval: '', blankrows: false })
  if (!matrix.length) throw new HttpError(422, 'The workbook is empty')

  const labels = labelIndex()
  let headerRow = -1
  for (let index = 0; index < Math.min(10, matrix.length); index += 1) {
    const row = matrix[index]
    const hasRecordId = row.some((cell) => normalizeHeader(cell) === 'record id')
    const matched = row.filter((cell) => labels.has(normalizeHeader(cell))).length
    if (hasRecordId || matched >= 5) {
      headerRow = index
      break
    }
  }
  if (headerRow < 0) throw new HttpError(422, 'The header row could not be identified in this workbook')

  const headers = matrix[headerRow].map((cell) => String(cell ?? '').trim())
  const standard = {}
  const custom = []
  const ignored = []
  const periodColumns = []
  let recordIdColumn = null

  headers.forEach((header, index) => {
    if (!header) return
    const normalized = normalizeHeader(header)
    if (normalized === 'record id') {
      recordIdColumn = index
      return
    }
    const key = labels.get(normalized)
    if (key) {
      if (!(key in standard)) standard[key] = index
      return
    }
    // "Q1'26 A", "Q3'27 F", "FY'26 F": every financial year is read back as
    // its own period column instead of being folded into one quarter field.
    const period = parsePeriodHeader(header)
    if (period) {
      periodColumns.push({ index, ...period, label: header })
      return
    }
    if (/^(total|year|quarter|last updated)$/.test(normalized)) {
      ignored.push(header)
      return
    }
    custom.push({ label: header, index, key: null, type: null })
  })

  if (recordIdColumn == null) {
    throw new HttpError(422, 'The Record ID column is missing. Re-export the workbook from brillo so records can be matched safely.')
  }

  const rows = []
  for (let index = headerRow + 1; index < matrix.length; index += 1) {
    const cells = matrix[index]
    if (!cells || cells.every((cell) => cell === '' || cell == null)) continue
    const first = String(cells[0] ?? '').trim().toUpperCase()
    if (first === 'TOTAL') continue
    rows.push({ rowNumber: index + 1, cells })
  }

  return { sheetName, headers, standard, custom, ignored, recordIdColumn, periodColumns, rows }
}

/** Period values carried by one row, for the columns the workbook actually has. */
function periodsFromRow(cells, periodColumns, defaultYear) {
  const entries = periodColumns
    .filter((column) => String(cells[column.index] ?? '').trim() !== '')
    .map((column) => ({
      kind: column.kind,
      quarter: column.quarter,
      year: column.year,
      valueType: column.valueType,
      amount: cells[column.index],
    }))
  return normalisePeriods(entries, { defaultYear })
}

/** Keys the file owns, so a blank cell clears exactly that period. */
function mappedPeriodKeys(periodColumns, defaultYear) {
  return new Set(
    periodColumns.map((column) =>
      periodKeyOf({
        kind: column.kind,
        quarter: column.quarter,
        year: column.year == null ? defaultYear : column.year,
        valueType: column.valueType,
      }),
    ),
  )
}

function inputFromRow(cells, standard) {
  const input = {}
  Object.entries(standard).forEach(([key, index]) => {
    const name = DEFAULT_INPUT_KEYS[key] || key
    input[name] = cells[index]
  })
  return input
}

function inferCustomType(samples) {
  const filled = samples.filter((value) => value !== '' && value != null)
  if (!filled.length) return 'text'
  const allNumeric = filled.every((value) => Number.isFinite(Number(value)))
  return allNumeric ? 'number' : 'text'
}

async function loadExisting(ids) {
  if (!ids.length) return new Map()
  const map = new Map()
  for (let index = 0; index < ids.length; index += 300) {
    const chunk = ids.slice(index, index + 300)
    const placeholders = chunk.map(() => '?').join(', ')
    const rows = await query(`SELECT * FROM assessments WHERE id IN (${placeholders})`, chunk)
    rows.forEach((row) => map.set(row.id, row))
  }
  return map
}

/**
 * Parses the uploaded workbook and works out, row by row, whether it is an
 * update, an insert, an unchanged skip or an error. Database writes happen
 * only in /commit, and only after this preview has been reviewed.
 */
async function analyseSync(buffer, fileName) {
  const parsed = readWorkbook(buffer)
  if (parsed.rows.length > 5000) throw new HttpError(413, 'Import at most 5000 rows at a time')

  const columns = await listCustomColumns('assessments')
  const customByLabel = new Map(columns.map((column) => [normalizeHeader(column.label), column]))
  parsed.custom.forEach((entry) => {
    const match = customByLabel.get(normalizeHeader(entry.label))
    if (match) {
      entry.key = match.key
      entry.type = match.type
    }
  })

  const ids = parsed.rows.map((row) => String(row.cells[parsed.recordIdColumn] ?? '').trim()).filter(Boolean)
  const existing = await loadExisting([...new Set(ids)])
  const existingCustomValues = await customValuesForRecords([...existing.keys()])
  const existingKeys = new Set(
    (await query("SELECT dedupe_key FROM assessments WHERE dedupe_key IS NOT NULL AND dedupe_key <> ''")).map((row) => row.dedupe_key),
  )
  const vendors = new Map((await query('SELECT id, name, name_normalized FROM vendors')).map((row) => [row.name_normalized, row]))
  const periodMap = await periodsForRecords([...existing.keys()])

  const periodColumns = parsed.periodColumns

  const results = []
  const seenNewKeys = new Set()

  for (const row of parsed.rows) {
    const recordId = String(row.cells[parsed.recordIdColumn] ?? '').trim()
    const rawInput = inputFromRow(row.cells, parsed.standard)
    if (periodColumns.length) rawInput.periods = periodsFromRow(row.cells, periodColumns, null)
    const result = {
      rowNumber: row.rowNumber,
      recordId: recordId || null,
      action: 'create',
      label: '',
      errors: [],
      warnings: [],
      changes: [],
      record: null,
      current: null,
      currentCustom: {},
      custom: {},
      // The row exactly as it appears in the uploaded sheet, kept so the
      // original columns can be shown in View Records without re-reading it.
      sourceCells: row.cells,
    }

    if (recordId) {
      const current = existing.get(recordId)
      if (!current) {
        result.action = 'error'
        result.errors.push('Record ID not found. Remove it to create a new record.')
        results.push(result)
        continue
      }
      const merged = { ...shapeAssessment(current), ...rawInput }
      const mergedYear = classificationFromPoDate(merged.poDate)?.year ?? null
      // Year columns present in the file replace those years only; every other
      // year already stored on the record is preserved untouched.
      const nextPeriods = periodColumns.length
        ? mergeMappedPeriods(
            periodMap[current.id] || [],
            mappedPeriodKeys(periodColumns, mergedYear),
            periodsFromRow(row.cells, periodColumns, mergedYear),
          )
        : null
      const normalised = normalizeAssessment(merged, {
        source: current.source || 'excel',
        periods: nextPeriods === null ? undefined : nextPeriods,
      })
      result.errors.push(...normalised.errors)
      result.warnings.push(...normalised.warnings)
      if (normalised.errors.length) {
        result.action = 'error'
        results.push(result)
        continue
      }
      if (normalised.record.dedupeKey && normalised.record.dedupeKey !== current.dedupe_key) {
        const clash = await one('SELECT id FROM assessments WHERE dedupe_key = ? AND id <> ?', [normalised.record.dedupeKey, current.id])
        if (clash) {
          result.action = 'error'
          result.errors.push('Another record already uses this asset or project with this PO Number, PO Date, vendor and cost type')
          results.push(result)
          continue
        }
      }
      const before = { ...shapeAssessment(current), periodSignature: periodSignature(periodMap[current.id] || []) }
      const changes = diffRecords(before, normalised.record, AUDIT_LABELS)
      result.changes = changes
      result.record = normalised.record
      result.current = current
      result.currentCustom = existingCustomValues[current.id] || {}
      result.periods = normalised.record.periods
      result.label = before.assetId || before.name || before.projectName || before.memo || recordId.slice(0, 8)
      result.action = changes.length ? 'update' : 'skip'
    } else {
      const normalised = normalizeAssessment(rawInput, { source: 'excel' })
      result.warnings.push(...normalised.warnings)
      result.errors.push(...normalised.errors)
      if (normalised.errors.length) {
        result.action = 'error'
        results.push(result)
        continue
      }
      const record = normalised.record
      if (!record.dedupeKey) record.dedupeKey = dedupeKeyFor(record)
      if (existingKeys.has(record.dedupeKey) || seenNewKeys.has(record.dedupeKey)) {
        result.action = 'skip'
        result.warnings.push('An identical record already exists, so this row was skipped')
        results.push(result)
        continue
      }
      seenNewKeys.add(record.dedupeKey)
      result.record = record
      result.periods = record.periods
      result.label = record.assetId || record.name || record.projectName || record.memo || `Row ${row.rowNumber}`
      result.action = 'create'
    }

    parsed.custom.forEach((entry) => {
      const value = row.cells[entry.index]
      if ((value === '' || value == null) && !financialYearLabelStart(entry.label)) return
      result.custom[entry.key || `label:${entry.label}`] = entry.key ? value : { label: entry.label, value }
    })

    if (result.action === 'skip' && Object.entries(result.custom).some(([key, value]) => {
      const nextValue = typeof value === 'object' ? value.value : value
      return String(result.currentCustom[key] ?? '') !== String(nextValue ?? '')
    })) {
      result.action = 'update'
      result.changes.push({ field: 'custom', label: 'Dynamic/custom columns', from: null, to: 'Updated from Excel' })
    }

    results.push(result)
  }

  const newColumns = [...new Set(results.flatMap((result) => Object.values(result.custom).filter((value) => typeof value === 'object').map((value) => value.label)))]
  const summary = {
    total: results.length,
    created: results.filter((result) => result.action === 'create').length,
    updated: results.filter((result) => result.action === 'update').length,
    skipped: results.filter((result) => result.action === 'skip').length,
    errors: results.filter((result) => result.action === 'error').length,
  }

  return { parsed, results, summary, newColumns, fileName }
}

const publicRow = (result) => ({
  rowNumber: result.rowNumber,
  recordId: result.recordId,
  action: result.action,
  label: result.label,
  errors: result.errors,
  warnings: result.warnings,
  changes: result.changes.slice(0, 40),
})

router.post('/preview', requireWrite, upload.single('file'), async (req, res, next) => {
  try {
    if (!req.file) throw new HttpError(400, 'Choose an .xlsx or .xls workbook to upload')
    if (!/\.(xlsx|xls)$/i.test(req.file.originalname)) throw new HttpError(422, 'Upload an .xlsx or .xls workbook')
    const analysis = await analyseSync(req.file.buffer, req.file.originalname)
    res.json({
      fileName: analysis.fileName,
      sheetName: analysis.parsed.sheetName,
      summary: analysis.summary,
      newColumns: analysis.newColumns,
      ignoredColumns: analysis.parsed.ignored,
      rows: analysis.results.slice(0, 200).map(publicRow),
      truncated: analysis.results.length > 200,
    })
  } catch (error) {
    next(error)
  }
})

router.post('/commit', requireWrite, upload.single('file'), async (req, res, next) => {
  let stored = null
  try {
    if (!req.file) throw new HttpError(400, 'Choose an .xlsx or .xls workbook to upload')
    if (!/\.(xlsx|xls)$/i.test(req.file.originalname)) throw new HttpError(422, 'Upload an .xlsx or .xls workbook')

    const analysis = await analyseSync(req.file.buffer, req.file.originalname)
    if (!analysis.summary.created && !analysis.summary.updated) {
      return res.status(422).json({
        error: 'There is nothing to import: every row is unchanged, skipped or invalid',
        summary: analysis.summary,
        rows: analysis.results.filter((row) => row.action === 'error').slice(0, 50).map(publicRow),
      })
    }

    // New columns are created before the data transaction so their metadata is
    // stable; creating the same label twice is prevented by the label check.
    const columnByLabel = new Map((await listCustomColumns('assessments')).map((column) => [normalizeHeader(column.label), column]))
    const createdColumns = []
    for (const result of analysis.results) {
      for (const [key, value] of Object.entries(result.custom)) {
        if (typeof value !== 'object') continue
        if (columnByLabel.has(normalizeHeader(value.label))) continue
        const column = await createCustomColumn(
          { module: 'assessments', label: value.label, type: financialYearLabelStart(value.label) ? 'currency' : inferCustomType([value.value]) },
          req.user,
        )
        columnByLabel.set(normalizeHeader(column.label), column)
        createdColumns.push(column.label)
      }
    }
    analysis.results.forEach((result) => {
      const next = {}
      Object.entries(result.custom).forEach(([key, value]) => {
        if (typeof value === 'object') {
          const column = columnByLabel.get(normalizeHeader(value.label))
          if (column) next[column.key] = value.value
        } else {
          next[key] = value
        }
      })
      result.custom = next
    })
    const spendColumns = await listCustomColumns('assessments')

    const now = new Date().toISOString()
    const importId = crypto.randomUUID()
    stored = await saveUpload({
      module: 'assessments',
      recordId: importId,
      kind: 'import',
      file: req.file,
      user: req.user,
    })
    const counts = { created: 0, updated: 0, skipped: analysis.summary.skipped, errors: analysis.summary.errors }
    const errorRows = analysis.results.filter((row) => row.action === 'error')

    await tx(async (scoped) => {
      for (const result of analysis.results) {
        if (result.action !== 'create' && result.action !== 'update') continue
        const record = result.record
        let vendorId = null
        if (record.vendorName) {
          const key = String(record.vendorName).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
          const found = await scoped.query('SELECT id FROM vendors WHERE name_normalized = ?', [key])
          if (found.length) {
            vendorId = found[0].id
          } else {
            vendorId = crypto.randomUUID()
            await scoped.query(
              `INSERT INTO vendors (id, name, name_normalized, city, state, created_at, updated_at, created_by)
               VALUES (?, ?, ?, '', '', ?, ?, ?)`,
              [vendorId, record.vendorName, key, now, now, req.user.id],
            )
          }
        }

        if (result.action === 'update') {
          const previousYear = assessmentFinancialYear(Number(result.current.assessment_year))
          const nextYear = assessmentFinancialYear(Number(record.assessmentYear))
          const previousAllocation = financialYearSpendValue(result.currentCustom, spendColumns, Number(result.current.assessment_year))
          const nextAllocation = financialYearSpendValue({ ...result.currentCustom, ...result.custom }, spendColumns, Number(record.assessmentYear))
          await scoped.query(UPDATE_SQL, updateValues(record, vendorId, record.dedupeKey, now, result.current.id))
          // The record's source snapshot follows the workbook it was last
          // imported from, so its headers and cells always line up.
          await scoped.query(
            'UPDATE assessments SET import_id = ?, raw_row = ?, source_headers = ? WHERE id = ?',
            [
              importId,
              JSON.stringify(result.sourceCells || []),
              JSON.stringify(analysis.parsed.headers || []),
              result.current.id,
            ],
          )
          // The saved assessment row is the allocation source of truth. Record
          // only the delta so an edited/reimported workbook is never deducted
          // a second time, and move the amount between years when PO Date moves.
          const allocationChanges = previousYear === nextYear
            ? [{ year: previousYear, previous: previousAllocation, next: nextAllocation }]
            : [
                { year: previousYear, previous: previousAllocation, next: 0 },
                { year: nextYear, previous: 0, next: nextAllocation },
              ]
          for (const change of allocationChanges) {
            if (!change.year) continue
            const difference = Math.round((change.next - change.previous) * 100) / 100
            if (!difference) continue
            await scoped.query(
              `INSERT INTO budget_transactions
                 (id, financial_year, type, amount, previous_value, new_value, difference, reason, source, user_id, user_name, user_role, related_project, created_at)
               VALUES (?, ?, 'allocation', ?, ?, ?, ?, ?, 'Excel Reimport', ?, ?, ?, ?, ?)`,
              [crypto.randomUUID(), change.year, difference, change.previous, change.next, difference,
                difference > 0 ? 'Dynamic FY expenditure increased by Excel reimport' : 'Dynamic FY expenditure reduced by Excel reimport',
                req.user.id, req.user.name, req.user.role, record.projectId || result.current.project_id || null, now],
            )
          }
          await writeAudit(scoped, {
            module: 'assessments',
            recordId: result.current.id,
            action: 'excel-update',
            label: result.label,
            user: req.user,
            changes: result.changes,
          })
          counts.updated += 1
        } else {
          const id = crypto.randomUUID()
          await scoped.query(
            INSERT_SQL,
            insertValues({
              id,
              record,
              vendorId,
              source: 'excel',
              importId,
              rawRow: JSON.stringify(result.sourceCells || []),
              sourceHeaders: JSON.stringify(analysis.parsed.headers || []),
              dedupeKey: record.dedupeKey,
              userId: req.user.id,
              now,
            }),
          )
          await writeAudit(scoped, {
            module: 'assessments',
            recordId: id,
            action: 'excel-create',
            label: result.label,
            user: req.user,
            changes: [],
          })
          result.record.id = id
          counts.created += 1
        }

        // Year-wise periods are written after the row so every quarter keeps
        // its own financial year and actual/forecast classification.
        const targetId = result.action === 'update' ? result.current.id : result.record.id
        if (result.periods) await replacePeriods(scoped, targetId, result.periods, now)

        if (Object.keys(result.custom).length) {
          const saved = await saveCustomValues(scoped, result.record.id || result.current.id, result.custom, req.user)
          if (saved.errors.length) result.warnings.push(...saved.errors)
        }
        if (result.action === 'create') {
          const financialYear = assessmentFinancialYear(Number(result.record.assessmentYear))
          const amount = financialYearSpendValue(result.custom, spendColumns, Number(result.record.assessmentYear))
          if (financialYear && amount) {
            await scoped.query(
              `INSERT INTO budget_transactions
                 (id, financial_year, type, amount, previous_value, new_value, difference, reason, source, user_id, user_name, user_role, related_project, created_at)
               VALUES (?, ?, 'allocation', ?, 0, ?, ?, 'Dynamic FY expenditure imported from Excel', 'Excel Import', ?, ?, ?, ?, ?)`,
              [crypto.randomUUID(), financialYear, amount, amount, amount, req.user.id, req.user.name, req.user.role, result.record.projectId || null, now],
            )
          }
        }
      }

      const warnings = analysis.results.flatMap((result) => result.warnings).slice(0, 50)
      await scoped.query(
        `INSERT INTO imports (id, file_name, file_size, stored_path, sheet_name,
           row_count, imported_count, duplicate_count, invalid_count, warnings, imported_by, created_at,
           vendors_matched, vendors_created, headers, module)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'assessments')`,
        [
          importId,
          req.file.originalname,
          req.file.size,
          stored.storageKey,
          analysis.parsed.sheetName,
          analysis.summary.total,
          counts.created + counts.updated,
          counts.skipped,
          counts.errors,
          JSON.stringify(warnings),
          req.user.id,
          now,
          0,
          0,
          JSON.stringify(analysis.parsed.headers || []),
        ],
      )
    })

    res.status(201).json({
      importId,
      summary: counts,
      newColumns: createdColumns,
      errors: errorRows.slice(0, 50).map(publicRow),
    })
  } catch (error) {
    await discardUpload(stored)
    next(error)
  }
})

export default router
