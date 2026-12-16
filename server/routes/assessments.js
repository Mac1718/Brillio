import express from 'express'
import crypto from 'node:crypto'
import multer from 'multer'
import * as XLSX from 'xlsx'
import { config } from '../config.js'
import { one, query, tx } from '../db.js'
import { authenticate, requireAdmin, requireWrite } from '../auth.js'
import { analyseWorkbook, budgetLineKey, isAcceptedFileName, summarise, toPreviewPayload } from '../lib/excel.js'
import { HttpError } from '../lib/http.js'
import { classificationFromPoDate, normalizeAssessment } from '../lib/validate.js'
import { findAmbiguousVendor, normalizeVendorName, similarityPercent } from '../lib/vendors.js'
import { recordDeletion } from '../lib/recycleBin.js'
import { saveUpload, discardUpload } from '../lib/storedFiles.js'
import { assessmentFilename, renderAssessmentPdf, renderBudgetRecordPdf, renderBudgetSheetPdf } from '../lib/recordPdf.js'
import { classifyCostType } from '../lib/costType.js'
import { customValuesForRecords, customValuesForRecord, saveCustomValues, listCustomColumns, createCustomColumn } from '../lib/customFields.js'
import { diffRecords, writeAudit, AUDIT_LABELS } from '../lib/audit.js'
import { buildPeriodColumns, normalisePeriods, parsePeriodHeader, periodAmount, periodKeyOf, periodSignature } from '../../src/lib/periods.js'
import { parseLocationText } from '../lib/locations.js'
import { normalizePlace } from '../lib/geocode.js'
import { assessmentFinancialYear, financialYearLabel, financialYearStartYear } from '../lib/budget.js'
import { allPeriodColumns, periodsForRecord, periodsForRecords, replacePeriods } from '../lib/periodStore.js'
import { financialYearLabelStart, financialYearSpendValue } from '../lib/fySpend.js'
import { ASSET_FIELDS, fieldLabel, normalizeHeader, STANDARD_ASSESSMENT_KEYS } from '../../src/lib/fields.js'
import { BUDGET_SHEET_COLUMNS, mapsToBudgetField, resolveBudgetSourceColumn } from '../../src/lib/budgetSheetColumns.js'
import { looksLikeHardwareWorkbook } from '../lib/hardwareExcel.js'

const router = express.Router()
router.use(authenticate)

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 1 },
})

function validateImportModule(expectedModule) {
  return (req, res, next) => {
    const requestedModule = String(req.body?.module || '').trim()
    if (requestedModule !== expectedModule) {
      return next(new HttpError(422, `This import endpoint only accepts ${expectedModule} workbooks`))
    }
    next()
  }
}

const shape = (row) => {
  // Year and quarter are always read back through the PO Date; records that
  // predate the PO Date rule keep their stored values and are flagged.
  const classification = classificationFromPoDate(row.po_date)
  return {
  id: row.id,
  assetId: row.asset_id,
  serial: row.serial,
  name: row.name,
  category: row.category,
  brand: row.brand,
  model: row.model,
  quantity: row.quantity,
  employee: row.employee,
  department: row.department,
  location: row.location,
  assetStatus: row.asset_status,
  purchaseDate: row.purchase_date,
  price: row.price,
  currentValue: row.current_value,
  warrantyStart: row.warranty_start,
  warrantyEnd: row.warranty_end,
  storage: row.storage,
  storageType: row.storage_type,
  ram: row.ram,
  processor: row.processor,
  os: row.os,
  vendorId: row.vendor_id,
  vendorName: row.vendor_name,
  vendorCity: row.vendor_city || null,
  vendorState: row.vendor_state || null,
  // A row imported without a PO Date takes its financial year from the
  // quarterly columns it carries (or from the year chosen at import), so its
  // allocation still lands in one year and never in every year.
  assessmentYear: classification?.year ?? (row.assessment_year ? Number(row.assessment_year) : null),
  assessmentQuarter: classification?.quarter ?? row.assessment_quarter ?? null,
  assessmentStatus: row.assessment_status,
  notes: row.notes,
  // standard 21-column structure
  costType: row.cost_type,
  costTypeNormalized: classifyCostType(row.cost_type),
  projectId: row.project_id,
  projectName: row.project_name,
  memo: row.memo,
  description: row.description,
  bau: row.bau,
  remarks: row.remarks,
  employeeGl: row.employee_gl,
  totalBudgetFy: row.total_budget_fy,
  spendFy: row.spend_fy,
  savings: row.savings,
  excess: row.excess,
  po: row.po,
  poDate: row.po_date,
  pr: row.pr,
  prDate: row.pr_date,
  poDateMissing: !row.po_date,
  source: row.source,
  importId: row.import_id,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  }
}

const BASE_SELECT = `
  SELECT a.*, v.city AS vendor_city, v.state AS vendor_state
  FROM assessments a
  LEFT JOIN vendors v ON v.id = a.vendor_id
`
export { BASE_SELECT }

const INSERT_COLUMNS = [
  'id', 'asset_id', 'serial', 'name', 'category', 'brand', 'model', 'quantity', 'employee', 'department',
  'location', 'asset_status', 'purchase_date', 'price', 'current_value', 'warranty_start', 'warranty_end',
  'storage', 'storage_type', 'ram', 'processor', 'os', 'vendor_id', 'vendor_name',
  'assessment_year', 'assessment_quarter', 'assessment_status', 'notes',
  'cost_type', 'project_id', 'project_name', 'memo', 'description', 'bau', 'remarks', 'employee_gl',
  'total_budget_fy', 'spend_fy', 'savings', 'excess',
  'po', 'po_date', 'pr', 'pr_date',
  'source', 'import_id', 'raw_row', 'source_headers', 'dedupe_key', 'created_by', 'created_at', 'updated_at',
]

const INSERT_SQL = `INSERT INTO assessments (${INSERT_COLUMNS.join(', ')}) VALUES (${INSERT_COLUMNS.map(() => '?').join(', ')})`

function insertValues({ id, record, vendorId, source, importId, rawRow, sourceHeaders, dedupeKey, userId, now }) {
  return [
    id,
    record.assetId, record.serial, record.name, record.category, record.brand, record.model, record.quantity,
    record.employee, record.department, record.location, record.assetStatus, record.purchaseDate, record.price,
    record.currentValue, record.warrantyStart, record.warrantyEnd, record.storage, record.storageType, record.ram,
    record.processor, record.os, vendorId, record.vendorName,
    record.assessmentYear, record.assessmentQuarter, record.assessmentStatus, record.notes,
    record.costType, record.projectId, record.projectName, record.memo, record.description, record.bau, record.remarks, record.employeeGl,
    record.totalBudgetFy, record.spendFy,
    record.savings, record.excess, record.po, record.poDate, record.pr, record.prDate,
    source, importId, rawRow, sourceHeaders, dedupeKey, userId, now, now,
  ]
}

const UPDATE_SQL = `
  UPDATE assessments SET
    asset_id = ?, serial = ?, name = ?, category = ?, brand = ?, model = ?, quantity = ?, employee = ?,
    department = ?, location = ?, asset_status = ?, purchase_date = ?, price = ?, current_value = ?,
    warranty_start = ?, warranty_end = ?, storage = ?, storage_type = ?, ram = ?, processor = ?, os = ?,
    vendor_id = ?, vendor_name = ?, assessment_year = ?, assessment_quarter = ?,
    assessment_status = ?, notes = ?, cost_type = ?, project_id = ?, project_name = ?, memo = ?, description = ?, bau = ?,
    remarks = ?, employee_gl = ?, total_budget_fy = ?, spend_fy = ?,
    savings = ?, excess = ?, po = ?, po_date = ?, pr = ?, pr_date = ?, dedupe_key = ?, updated_at = ?
  WHERE id = ?
`

/**
 * Records one allocation change in the financial ledger.
 *
 * `previous` and `next` are the row's Total Budget FY before and after the
 * change. Only their difference is written, so 50 lakh edited to 60 lakh records
 * +10 lakh and the Annual Budget Control Center, which sums Total Budget FY,
 * never counts the same money twice. Every financial year keeps its own rows.
 */
async function recordAllocation(scoped, { financialYear, previous, next, reason, source, project, user, now }) {
  if (!financialYear) return
  const before = Number(previous || 0)
  const after = Number(next || 0)
  const amount = Math.round((after - before) * 100) / 100
  if (!amount) return
  await scoped.query(
    `INSERT INTO budget_transactions
       (id, financial_year, type, amount, previous_value, new_value, difference, reason, source, user_id, user_name, user_role, related_project, created_at)
     VALUES (?, ?, 'allocation', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [crypto.randomUUID(), financialYear, amount, before, after, amount, reason, source, user.id, user.name, user.role, project || null, now],
  )
}

const updateValues = (record, vendorId, dedupeKey, now, id) => [
  record.assetId, record.serial, record.name, record.category, record.brand, record.model, record.quantity,
  record.employee, record.department, record.location, record.assetStatus, record.purchaseDate, record.price,
  record.currentValue, record.warrantyStart, record.warrantyEnd, record.storage, record.storageType, record.ram,
  record.processor, record.os, vendorId, record.vendorName,
  record.assessmentYear, record.assessmentQuarter, record.assessmentStatus, record.notes,
  record.costType, record.projectId, record.projectName, record.memo, record.description, record.bau, record.remarks, record.employeeGl,
  record.totalBudgetFy, record.spendFy,
  record.savings, record.excess, record.po, record.poDate, record.pr, record.prDate,
  dedupeKey, now, id,
]

function buildFilters(query_) {
  const clauses = []
  const params = []
  const search = String(query_.search || '').trim()
  if (search) {
    clauses.push(
      '(LOWER(a.asset_id) LIKE ? OR LOWER(a.serial) LIKE ? OR LOWER(a.name) LIKE ? OR LOWER(a.employee) LIKE ? OR LOWER(a.vendor_name) LIKE ? OR LOWER(a.department) LIKE ? OR LOWER(a.project_id) LIKE ? OR LOWER(a.project_name) LIKE ? OR LOWER(a.memo) LIKE ? OR LOWER(a.employee_gl) LIKE ? OR LOWER(a.po) LIKE ? OR LOWER(a.pr) LIKE ?)',
    )
    const like = `%${search.toLowerCase()}%`
    params.push(like, like, like, like, like, like, like, like, like, like, like, like)
  }
  // Reporting periods are derived from the stored PO Date, the single source
  // of truth, so filters cannot disagree with the dashboards.
  if (query_.year) {
    // Imported Budget workbooks may carry FY/quarter columns without a PO
    // Date. Those rows still belong to the requested financial year through
    // assessment_periods and must not disappear from CAPEX/OPEX management.
    clauses.push("(CAST(substr(a.po_date, 1, 4) AS INTEGER) = ? OR EXISTS (SELECT 1 FROM assessment_periods ap WHERE ap.record_id = a.id AND ap.year = ?))")
    params.push(Number(query_.year))
    params.push(Number(query_.year))
  }
  if (query_.quarter) {
    clauses.push("('Q' || CAST((CAST(substr(a.po_date, 6, 2) AS INTEGER) + 2) / 3 AS INTEGER)) = ?")
    params.push(String(query_.quarter).toUpperCase())
  }
  if (query_.status) {
    clauses.push('a.assessment_status = ?')
    params.push(String(query_.status))
  }
  if (query_.vendorId) {
    clauses.push('a.vendor_id = ?')
    params.push(String(query_.vendorId))
  }
  if (query_.city) {
    clauses.push('v.city = ?')
    params.push(String(query_.city))
  }
  if (query_.department) {
    clauses.push('LOWER(COALESCE(a.department, \'\')) = ?')
    params.push(String(query_.department).toLowerCase())
  }
  if (query_.source) {
    clauses.push('a.source = ?')
    params.push(String(query_.source))
  }
  // Cost Type is normalised (case, spaces and separators) before it is
  // compared, so "capex", "CapEx" and "CAP EX" are the same bucket.
  if (query_.costType) {
    const wanted = classifyCostType(query_.costType)
    const normalized = "UPPER(REPLACE(REPLACE(REPLACE(COALESCE(a.cost_type, ''), ' ', ''), '_', ''), '-', ''))"
    if (wanted === 'CAPEX') {
      clauses.push(`${normalized} IN ('CAPEX', 'CAPITAL', 'CAPITALEXPENDITURE', 'CAPITALEXP', 'CAPEXSPEND')`)
    } else if (wanted === 'OPEX') {
      clauses.push(`${normalized} IN ('OPEX', 'OPERATING', 'OPERATIONAL', 'OPERATINGEXPENSE', 'OPERATINGEXPENDITURE', 'OPERATIONALEXPENDITURE', 'REVENUE', 'OPEXSPEND')`)
    } else {
      clauses.push(`${normalized} NOT IN ('CAPEX', 'CAPITAL', 'CAPITALEXPENDITURE', 'CAPITALEXP', 'CAPEXSPEND', 'OPEX', 'OPERATING', 'OPERATIONAL', 'OPERATINGEXPENSE', 'OPERATINGEXPENDITURE', 'OPERATIONALEXPENDITURE', 'REVENUE', 'OPEXSPEND')`)
    }
  }
  return { where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params }
}

router.get('/years', async (req, res, next) => {
  try {
    const rows = await query(
      `SELECT DISTINCT CAST(substr(po_date, 1, 4) AS INTEGER) AS year
       FROM assessments
       WHERE po_date IS NOT NULL AND po_date <> ''
       ORDER BY year DESC`,
    )
    res.json({ years: rows.map((row) => Number(row.year)).filter((year) => Number.isFinite(year)) })
  } catch (error) {
    next(error)
  }
})

router.get('/filters', async (req, res, next) => {
  try {
    const [vendors, cities, statuses, years, departments, projects, categories, costTypes, periodRows] = await Promise.all([
      query('SELECT id, name FROM vendors ORDER BY name ASC'),
      query('SELECT DISTINCT city FROM vendors WHERE city IS NOT NULL ORDER BY city ASC'),
      query('SELECT DISTINCT assessment_status AS status FROM assessments'),
      query(
        `SELECT DISTINCT CAST(substr(po_date, 1, 4) AS INTEGER) AS year
         FROM assessments
         WHERE po_date IS NOT NULL AND po_date <> ''
         ORDER BY year DESC`,
      ),
      query("SELECT DISTINCT department FROM assessments WHERE department IS NOT NULL AND department <> '' ORDER BY department ASC"),
      query("SELECT DISTINCT project_id, project_name FROM assessments WHERE project_id IS NOT NULL AND project_id <> '' ORDER BY project_id ASC"),
      query("SELECT DISTINCT category FROM assessments WHERE category IS NOT NULL AND category <> '' ORDER BY category ASC"),
      query("SELECT DISTINCT cost_type FROM assessments WHERE cost_type IS NOT NULL AND cost_type <> '' ORDER BY cost_type ASC"),
      allPeriodColumns(),
    ])
    res.json({
      vendors: vendors.map((row) => ({ id: row.id, name: row.name })),
      cities: cities.map((row) => row.city),
      statuses: statuses.map((row) => row.status).filter(Boolean),
      years: years.map((row) => Number(row.year)).filter(Number.isFinite),
      departments: departments.map((row) => row.department),
      projects: projects.map((row) => ({ id: row.project_id, name: row.project_name })),
      categories: categories.map((row) => row.category),
      costTypes: costTypes.map((row) => row.cost_type),
      // Year-wise columns are derived from stored periods, so the register shows
      // every financial year that exists rather than a hardcoded list.
      periodColumns: buildPeriodColumns(periodRows).columns,
      periodYears: buildPeriodColumns(periodRows).years,
    })
  } catch (error) {
    next(error)
  }
})

router.get('/', async (req, res, next) => {
  try {
    // Management views are type- and FY-sensitive. Do not let a cached empty
    // response survive an import or a Cost Type edit.
    res.set('Cache-Control', 'private, no-store')
    const page = Math.max(1, Number(req.query.page) || 1)
    const pageSize = Math.min(200, Math.max(5, Number(req.query.pageSize) || 25))
    const { where, params } = buildFilters(req.query)

    const totalRow = await one(
      `SELECT COUNT(*) AS total FROM assessments a LEFT JOIN vendors v ON v.id = a.vendor_id ${where}`,
      params,
    )
    const rows = await query(
      `${BASE_SELECT} ${where} ORDER BY COALESCE(a.po_date, '') DESC, a.created_at DESC, a.asset_id ASC LIMIT ? OFFSET ?`,
      [...params, pageSize, (page - 1) * pageSize],
    )

    const items = rows.map(shape)
    const [customValues, periods] = await Promise.all([
      customValuesForRecords(items.map((item) => item.id)),
      periodsForRecords(items.map((item) => item.id)),
    ])
    res.json({
      items: items.map((item) => ({
        ...item,
        custom: customValues[item.id] || {},
        periods: periods[item.id] || [],
      })),
      total: Number(totalRow?.total || 0),
      page,
      pageSize,
    })
  } catch (error) {
    next(error)
  }
})

router.get('/imports', requireAdmin, async (req, res, next) => {
  try {
    const rows = await query("SELECT * FROM imports WHERE COALESCE(module, 'assessments') = 'assessments' ORDER BY created_at DESC LIMIT 50")
    res.json({
      items: rows.map((row) => ({
        id: row.id,
        fileName: row.file_name,
        fileSize: row.file_size,
        sheetName: row.sheet_name,
        rowCount: row.row_count,
        importedCount: row.imported_count,
        duplicateCount: row.duplicate_count,
        invalidCount: row.invalid_count,
        vendorsMatched: row.vendors_matched,
        vendorsCreated: row.vendors_created,
        warnings: row.warnings ? JSON.parse(row.warnings) : [],
        importedBy: row.imported_by,
        createdAt: row.created_at,
      })),
    })
  } catch (error) {
    next(error)
  }
})

async function vendorIndex() {
  const rows = await query('SELECT id, name, name_normalized, city, state FROM vendors')
  const map = new Map()
  rows.forEach((row) => {
    map.set(row.name_normalized || normalizeVendorName(row.name), row)
  })
  return map
}

/**
 * Compares the vendor names in an uploaded file with the master list without
 * writing anything. Existing vendors are matched on the normalised name;
 * close-but-different spellings are surfaced for review, never merged.
 */
function buildVendorSummary(analysis, vendors) {
  const existing = []
  const existingByVendor = new Map()
  const create = []
  const duplicates = []
  const ambiguous = []
  const masterNames = [...vendors.values()].map((vendor) => vendor.name)

  for (const entry of analysis.vendorNameCounts || []) {
    const name = entry.name
    const key = normalizeVendorName(name)
    const match = vendors.get(key)
    if (match) {
      const current = existingByVendor.get(match.id)
      if (current) {
        current.count += entry.count
        if (current.excelName !== name) current.variants.push(name)
      } else {
        const record = { excelName: name, vendorName: match.name, vendorId: match.id, count: entry.count, variants: [] }
        existingByVendor.set(match.id, record)
        existing.push(record)
      }
    } else {
      create.push({ name, count: entry.count })
      const near = findAmbiguousVendor(name, masterNames)
      if (near) {
        ambiguous.push({
          name,
          similarTo: near.name,
          similarity: similarityPercent(near.score),
          count: entry.count,
        })
      }
    }
    if (entry.count > 1) duplicates.push({ name, count: entry.count })
  }

  return {
    existing,
    create,
    duplicates,
    ambiguous,
    missingVendorNames: analysis.missingVendorName || 0,
    matchedCount: existing.length,
    createCount: create.length,
  }
}

/**
 * The vendor a Budget row belongs to. The row's Location is the only place
 * information the register carries, so a vendor created here starts in that
 * city; an existing vendor's own city is never overwritten (a valid value is
 * never replaced, and a vendor with branches keeps the city a person set).
 */
async function ensureVendor(scoped, displayName, userId, now, cache, place = null) {
  const key = normalizeVendorName(displayName)
  const city = String(place?.city || '').trim()
  const state = String(place?.state || '').trim()
  const country = String(place?.country || '').trim()
  if (cache.has(key)) {
    const cachedVendor = cache.get(key)
    // A vendor that already exists but has no city yet (for example one seeded
    // by a previous import or created before Location was captured) gets its
    // city filled from the record's Location. A populated city is never
    // overwritten, and empties never replace a real value.
    if (city && !String(cachedVendor.city || '').trim()) {
      await scoped.query(
        `UPDATE vendors SET city = ?, state = ?, country = ?, updated_at = ?
          WHERE id = ? AND (city IS NULL OR TRIM(city) = '')`,
        [city, state, country || null, now, cachedVendor.id],
      )
      cachedVendor.city = city
      cachedVendor.state = state
    }
    cache.set(key, cachedVendor)
    return { vendor: cachedVendor, created: false }
  }

  const found = await scoped.query('SELECT id, name, city, state FROM vendors WHERE name_normalized = ?', [key])
  if (found.length) {
    const vendor = found[0]
    if (city && !String(vendor.city || '').trim()) {
      await scoped.query(
        `UPDATE vendors SET city = ?, state = ?, country = ?, updated_at = ?
          WHERE id = ? AND (city IS NULL OR TRIM(city) = '')`,
        [city, state, country || null, now, vendor.id],
      )
      vendor.city = city
      vendor.state = state
    }
    cache.set(key, vendor)
    return { vendor, created: false }
  }

  const id = crypto.randomUUID()
  // ON CONFLICT protects against two uploads racing to create the same vendor.
  await scoped.query(
    `INSERT INTO vendors (id, name, name_normalized, city, state, country, created_at, updated_at, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (name_normalized) DO NOTHING`,
    [id, displayName, key, city, state, country || null, now, now, userId],
  )
  const rows = await scoped.query('SELECT id, name, city, state FROM vendors WHERE name_normalized = ?', [key])
  const vendor = rows[0] || { id, name: displayName, city, state }
  cache.set(key, vendor)
  return { vendor, created: rows[0]?.id === id }
}

async function existingKeysFor(keys) {
  const found = new Set()
  const unique = [...new Set(keys.filter(Boolean))]
  for (let index = 0; index < unique.length; index += 400) {
    const chunk = unique.slice(index, index + 400)
    const placeholders = chunk.map(() => '?').join(', ')
    const rows = await query(`SELECT dedupe_key FROM assessments WHERE dedupe_key IN (${placeholders})`, chunk)
    rows.forEach((row) => found.add(row.dedupe_key))
  }
  return found
}

/**
 * The Budget lines already stored, keyed without their amounts. Re-uploading a
 * workbook therefore never inserts the same line twice and never records a
 * second allocation: the existing line is reported as a duplicate instead.
 */
async function existingLineKeys() {
  const rows = await query(
    'SELECT project_id, po, po_date, department, cost_type, memo, pr FROM assessments',
  )
  const keys = new Set()
  rows.forEach((row) => {
    const key = budgetLineKey({
      projectId: row.project_id,
      po: row.po,
      poDate: row.po_date,
      department: row.department,
      costType: row.cost_type,
      memo: row.memo,
      pr: row.pr,
    })
    if (key) keys.add(key)
  })
  return keys
}

function fileGate(req) {
  if (!req.file) throw new HttpError(400, 'Choose an .xlsx, .xls or .csv file to upload')
  if (!isAcceptedFileName(req.file.originalname)) throw new HttpError(422, 'Only .xlsx, .xls and .csv files are supported')
  if (!req.file.size) throw new HttpError(422, 'The uploaded file is empty')
}

function parseOverrides(raw) {
  if (!raw) return {}
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    throw new HttpError(422, 'Column overrides could not be read')
  }
}

/**
 * A Hardware register must never become a Budget record. The Budget importer is
 * deliberately tolerant of unknown columns, so it used to accept a Hardware
 * workbook uploaded from the wrong panel and create Budget rows with the same
 * asset tags. The workbook is refused before anything is stored.
 */
function moduleIsolationGate(analysis) {
  if (!looksLikeHardwareWorkbook(analysis.headers)) return
  throw new HttpError(
    422,
    'This is a Hardware & Components workbook (Asset Tag / Serial Number / Hardware columns). Import it from Hardware & Components → Upload Excel. Nothing was added to Budget.',
  )
}

function duplicateGate(analysis) {
  const exact = (analysis.duplicates?.exact || []).filter(
    (entry) => !entry.columns.every((label) => parsePeriodHeader(label)),
  )
  if (exact.length) {
    const detail = exact.map((entry) => `“${entry.columns.join('” and “')}”`).join('; ')
    throw new HttpError(422, `Duplicate columns after normalisation: ${detail}. Rename or remove one of each pair before importing.`)
  }
}

router.post('/import/preview', requireWrite, upload.single('file'), validateImportModule('assessments'), async (req, res, next) => {
  try {
    fileGate(req)
    const overrides = parseOverrides(req.body?.overrides)
    const financialYear = financialYearStartYear(req.body?.financialYear)
    const analysis = analyseWorkbook(req.file.buffer, { fileName: req.file.originalname, overrides, financialYear })
    moduleIsolationGate(analysis)
    const existing = await existingKeysFor(analysis.rows.map((row) => row.record.dedupeKey))
    const lineKeys = await existingLineKeys()
    const vendors = await vendorIndex()
    const payload = toPreviewPayload(analysis, existing, { lineKeys })
    const vendorSummary = buildVendorSummary(analysis, vendors)
    payload.vendorSummary = vendorSummary
    payload.unmatchedVendors = vendorSummary.create.map((entry) => entry.name)
    payload.canImport = (analysis.duplicates?.exact || []).length === 0 && (analysis.duplicates?.periods || []).length === 0
    res.json(payload)
  } catch (error) {
    next(error)
  }
})

router.post('/import/commit', requireWrite, upload.single('file'), validateImportModule('assessments'), async (req, res, next) => {
  let stored = null
  try {
    fileGate(req)
    const overrides = parseOverrides(req.body?.overrides)
    const financialYear = financialYearStartYear(req.body?.financialYear)
    const analysis = analyseWorkbook(req.file.buffer, { fileName: req.file.originalname, overrides, financialYear })
    moduleIsolationGate(analysis)
    duplicateGate(analysis)

    const existing = await existingKeysFor(analysis.rows.map((row) => row.record.dedupeKey))
    const lineKeys = await existingLineKeys()
    const summary = summarise(analysis.rows, existing, lineKeys)
    if (summary.valid === 0) {
      return res.status(422).json({
        error: 'Nothing could be imported',
        summary,
        missingMandatory: analysis.missingMandatory,
      })
    }

    const vendors = await vendorIndex()
    const importId = crypto.randomUUID()
    // The workbook is stored before the database transaction: the import either
    // has both its records and its source file, or neither.
    stored = await saveUpload({
      module: 'assessments',
      recordId: importId,
      kind: 'import',
      file: req.file,
      user: req.user,
    })

    const now = new Date().toISOString()
    let imported = 0
    const matchedVendors = new Set()
    const createdVendors = new Set()
    const preExistingKeys = new Set(vendors.keys())
    const vendorSummary = buildVendorSummary(analysis, vendors)

    // Any column that is not part of the standard structure is preserved as a
    // custom column, so an uploaded register is never silently trimmed to the
    // 23 standard columns. Columns already known by label are reused.
    const columnByLabel = new Map((await listCustomColumns('assessments')).map((column) => [normalizeHeader(column.label), column]))
    const preservedColumns = []
    for (const entry of analysis.extraColumns || []) {
      const key = normalizeHeader(entry.label)
      if (!key) continue
      if (columnByLabel.has(key)) {
        const column = columnByLabel.get(key)
        preservedColumns.push({ index: entry.index, key: column.key, label: column.label })
        continue
      }
      if (!analysis.rows.some((row) => String(row.raw?.[entry.index] ?? '').trim() !== '')) continue
      try {
        const column = await createCustomColumn({ module: 'assessments', label: entry.label, type: financialYearLabelStart(entry.label) ? 'currency' : 'text' }, req.user)
        columnByLabel.set(key, column)
        preservedColumns.push({ index: entry.index, key: column.key, label: column.label })
      } catch {
        // A label that cannot become a column (duplicate, too long) is not a
        // reason to lose the row; it is reported in the import warnings.
      }
    }

    await tx(async (scoped) => {
      for (const row of analysis.rows) {
        if (!row.valid || existing.has(row.record.dedupeKey)) continue
        const line = budgetLineKey(row.record)
        if (line && lineKeys.has(line)) continue
        const record = row.record
        let vendorId = null
        if (record.vendorName) {
          const result = await ensureVendor(scoped, record.vendorName, req.user.id, now, vendors, parseLocationText(record.location))
          vendorId = result.vendor?.id || null
          if (result.created) createdVendors.add(result.vendor.name)
          else if (result.vendor && preExistingKeys.has(normalizeVendorName(result.vendor.name))) {
            matchedVendors.add(result.vendor.name)
          }
        }
        const recordId = crypto.randomUUID()
        await scoped.query(
          INSERT_SQL,
          insertValues({
            id: recordId,
            record,
            vendorId,
            source: 'excel',
            importId,
            // The original cells and the exact header row they belong to, so
            // every sheet column can be shown in its own name and order.
            rawRow: JSON.stringify(row.raw),
            sourceHeaders: JSON.stringify(analysis.headers),
            dedupeKey: record.dedupeKey,
            userId: req.user.id,
            now,
          }),
        )
        // Year-wise quarterly and FY forecast values are stored per year and
        // never collapsed into four overwriting fields.
        await replacePeriods(scoped, recordId, record.periods, now)
        const values = {}
        for (const column of preservedColumns) {
          const value = row.raw?.[column.index]
          if (value == null || String(value).trim() === '') continue
          values[column.key] = value
        }
        await recordAllocation(scoped, {
          financialYear: assessmentFinancialYear(Number(record.assessmentYear)),
          previous: 0,
          next: financialYearSpendValue(values, preservedColumns, record.assessmentYear),
          reason: 'Dynamic financial-year expenditure imported from Excel',
          source: 'Excel Upload',
          project: record.projectId,
          user: req.user,
          now,
        })
        if (Object.keys(values).length) await saveCustomValues(scoped, recordId, values, req.user)
        imported += 1
      }

      const warnings = analysis.rows.flatMap((row) => row.warnings).slice(0, 50)
      if (analysis.standard?.missing?.length) {
        warnings.push(`Missing standard columns: ${analysis.standard.missing.map((field) => field.label).join(', ')}`)
      }
      if (vendorSummary.ambiguous.length) {
        warnings.push(
          `Possible vendor name variations flagged for review: ${vendorSummary.ambiguous
            .map((entry) => `${entry.name} (similar to ${entry.similarTo})`)
            .join(', ')}`,
        )
      }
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
          analysis.sheetName,
          summary.total,
          imported,
          summary.duplicates,
          summary.invalid,
          JSON.stringify(warnings),
          req.user.id,
          now,
          matchedVendors.size,
          createdVendors.size,
          JSON.stringify(analysis.headers || []),
        ],
      )

      for (const [kind, sheet] of Object.entries({ tickets: analysis.extras.tickets, maintenance: analysis.extras.maintenance })) {
        if (!sheet) continue
        await scoped.query('INSERT INTO import_sheets (id, import_id, kind, sheet_name, payload) VALUES (?, ?, ?, ?, ?)', [
          crypto.randomUUID(),
          importId,
          kind,
          sheet.sheetName,
          JSON.stringify({ sheetName: sheet.sheetName, headers: sheet.headers, mapping: sheet.mapping, rows: sheet.rows }),
        ])
      }
    })

    res.status(201).json({
      importId,
      summary: { ...summary, imported },
      standard: analysis.standard,
      preservedColumns: preservedColumns.map((column) => column.label),
      vendorSummary: {
        ...vendorSummary,
        matched: [...matchedVendors],
        created: [...createdVendors],
        matchedCount: matchedVendors.size,
        createCount: createdVendors.size,
      },
      unmatchedVendors: [...createdVendors],
      sheetName: analysis.sheetName,
    })
  } catch (error) {
    await discardUpload(stored)
    next(error)
  }
})

// Record field behind each finalized standard column, used when a record has no
// original header row of its own (manual entry, or an import from before the
// header snapshot existed).
const STANDARD_SOURCE_FIELDS = {
  department: 'department',
  costType: 'costType',
  projectId: 'projectId',
  projectName: 'projectName',
  category: 'category',
  memo: 'memo',
  description: 'description',
  bau: 'bau',
  supplier: 'vendorName',
  remarks: 'remarks',
  employeeGl: 'employeeGl',
  totalBudgetFy: 'totalBudgetFy',
  spendFy: 'spendFy',
  savings: 'savings',
  excess: 'excess',
  po: 'po',
  poDate: 'poDate',
  pr: 'pr',
  prDate: 'prDate',
}

// Sheet heading → standard field key (the same catalogue the importer uses),
// so a column whose value was edited after import shows the current value.
const FIELD_KEY_BY_HEADER = (() => {
  const map = new Map()
  ASSET_FIELDS.forEach((field) => {
    map.set(normalizeHeader(field.label), field.key)
    field.synonyms.forEach((synonym) => {
      const key = normalizeHeader(synonym)
      if (key && !map.has(key)) map.set(key, field.key)
    })
  })
  return map
})()

const RECORD_FIELD_BY_KEY = {
  assetId: 'assetId', serial: 'serial', name: 'name', category: 'category', brand: 'brand', model: 'model',
  quantity: 'quantity', employee: 'employee', department: 'department', location: 'location', status: 'assetStatus',
  purchaseDate: 'purchaseDate', price: 'price', currentValue: 'currentValue', warrantyStart: 'warrantyStart',
  warrantyEnd: 'warrantyEnd', storage: 'storage', storageType: 'storageType', ram: 'ram', processor: 'processor',
  os: 'os', supplier: 'vendorName', assessmentStatus: 'assessmentStatus', notes: 'notes', costType: 'costType',
  projectId: 'projectId', projectName: 'projectName', memo: 'memo', description: 'description', bau: 'bau', remarks: 'remarks',
  employeeGl: 'employeeGl',
  totalBudgetFy: 'totalBudgetFy', spendFy: 'spendFy', savings: 'savings', excess: 'excess', po: 'po',
  poDate: 'poDate', pr: 'pr', prDate: 'prDate',
}

/**
 * Value for one sheet column: the record's current value when the column maps
 * to a standard field (so inline edits and reimports show through), otherwise
 * the original cell. Nothing is invented when both are empty.
 */
function sheetColumnValue(item, label, rawValue) {
  const fieldKey = FIELD_KEY_BY_HEADER.get(normalizeHeader(label))
  const field = fieldKey ? RECORD_FIELD_BY_KEY[fieldKey] : null
  if (field) {
    const current = item[field]
    if (current != null && String(current).trim() !== '') return sourceValue(current)
  }
  return sourceValue(rawValue)
}

function sourceQuarterValue(item, label, rawValue, periods) {
  const period = parsePeriodHeader(label)
  if (period?.kind === 'quarter' && period.year != null) {
    const stored = periods.find(
      (entry) =>
        entry.kind === 'quarter' &&
        entry.year === period.year &&
        entry.quarter === period.quarter &&
        entry.valueType === period.valueType,
    )
    return stored ? stored.amount : sourceValue(rawValue)
  }
  return sheetColumnValue(item, label, rawValue)
}

const sourceValue = (value) => {
  if (value == null) return null
  if (typeof value === 'number' || typeof value === 'boolean') return value
  const text = String(value).trim()
  return text === '' ? null : text
}

/**
 * One custom-column value as it should read in a PDF: numbers stay numbers,
 * currency uses the Indian format and a Yes/No column never shows 1 or 0.
 */
function customExportValue(type, value, formatCurrency) {
  if (value == null || String(value).trim() === '') return ''
  if (type === 'currency') return formatCurrency(value)
  if (type === 'boolean') return Number(value) ? 'Yes' : 'No'
  if (type === 'date') return String(value).slice(0, 10)
  return String(value)
}

const sortableNumber = (value) => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  const text = String(value ?? '').trim()
  if (!text) return null
  const number = Number(text.replace(/[^0-9.-]/g, ''))
  return Number.isFinite(number) ? number : null
}

function readColumnFilters(raw) {
  if (!raw) return {}
  try {
    const value = typeof raw === 'string' ? JSON.parse(raw) : raw
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid')
    const entries = Object.entries(value).filter(([, filter]) => filter && typeof filter === 'object' && !Array.isArray(filter))
    if (entries.length > 80) throw new HttpError(422, 'Filter at most 80 Budget columns at a time')
    return Object.fromEntries(entries)
  } catch (error) {
    if (error instanceof HttpError) throw error
    throw new HttpError(422, 'Budget column filters could not be read')
  }
}

function matchesColumnFilters(item, filters, allowedKeys) {
  for (const [key, filter] of Object.entries(filters)) {
    if (!allowedKeys.has(key)) throw new HttpError(422, 'A selected Budget filter column is no longer available')
    const operator = String(filter.operator || 'contains')
    const expected = String(filter.value ?? '').trim()
    const expectedTo = String(filter.valueTo ?? '').trim()
    if (!expected && !expectedTo) continue
    const actual = item.values[key]
    if (actual == null || String(actual).trim() === '') return false
    if (['equals', 'eq', 'gt', 'lt', 'between'].includes(operator)) {
      const actualNumber = sortableNumber(actual)
      const from = sortableNumber(expected)
      const to = sortableNumber(expectedTo)
      if (actualNumber == null || from == null) return false
      if (operator === 'equals' || operator === 'eq') { if (actualNumber !== from) return false }
      else if (operator === 'gt') { if (actualNumber <= from) return false }
      else if (operator === 'lt') { if (actualNumber >= from) return false }
      else if (operator === 'between' && (actualNumber < from || (to != null && actualNumber > to))) return false
      continue
    }
    if (operator === 'dateFrom' || operator === 'dateTo' || operator === 'dateBetween') {
      const date = String(actual).slice(0, 10)
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false
      if ((operator === 'dateFrom' || operator === 'dateBetween') && expected && date < expected) return false
      if ((operator === 'dateTo' || operator === 'dateBetween') && (expectedTo || (operator === 'dateTo' && expected)) && date > (expectedTo || expected)) return false
      continue
    }
    const text = String(actual).toLocaleLowerCase()
    const wanted = expected.toLocaleLowerCase()
    if (operator === 'equals' || operator === 'select') {
      if (text !== wanted) return false
    } else if (!text.includes(wanted)) return false
  }
  return true
}

/* ------------------------------------------------------------------ *
 * Budget Excel export
 *
 * Builds a workbook from the rows actually stored in the database, in the
 * selected / filtered / all scope. Numbers and dates are written as native
 * Excel values so they can be sorted and formatted in the spreadsheet; custom
 * columns are included with their own headings, and empty cells stay empty.
 * ------------------------------------------------------------------ */
// Consolidated record export (all modules). It keeps the asset identity
// columns the register owns, and it never writes a generic Cost Q1-Q4 column:
// quarterly values come from the year-wise periods appended by the caller.
const EXPORT_COLUMNS = [
  ['department', 'Department', 'text'],
  ['assetId', 'Asset ID', 'text'],
  ['serial', 'Serial Number', 'text'],
  ['name', 'Asset Name', 'text'],
  ['category', 'Category', 'text'],
  ['memo', 'Memo', 'text'],
  ['description', 'Description', 'text'],
  ['bau', 'BAU', 'text'],
  ['vendorName', 'Vendor Name', 'text'],
  ['location', 'Location', 'text'],
  ['remarks', 'Remarks', 'text'],
  ['brand', 'Brand / Manufacturer', 'text'],
  ['model', 'Model', 'text'],
  ['quantity', 'Quantity', 'number'],
  ['employee', 'Assigned To', 'text'],
  ['assetStatus', 'Status', 'text'],
  ['purchaseDate', 'Purchase Date', 'date'],
  ['price', 'Purchase Price', 'number'],
  ['currentValue', 'Current Value', 'number'],
  ['warrantyStart', 'Warranty Start', 'date'],
  ['warrantyEnd', 'Warranty Expiry', 'date'],
  ['storage', 'Storage', 'text'],
  ['storageType', 'Storage Type', 'text'],
  ['ram', 'RAM', 'text'],
  ['processor', 'Processor', 'text'],
  ['os', 'Operating System', 'text'],
  ['costType', 'Cost Type', 'text'],
  ['projectId', 'Project ID', 'text'],
  ['projectName', 'Project Name', 'text'],
  ['po', 'PO', 'text'],
  ['poDate', 'PO Date', 'date'],
  ['pr', 'PR', 'text'],
  ['prDate', 'PR Date', 'date'],
  ['totalBudgetFy', 'Total Budget FY', 'number'],
  ['spendFy', 'Spend FY', 'number'],
  ['savings', 'Savings', 'number'],
  ['excess', 'Excess', 'number'],
  ['assessmentStatus', 'Assessment Status', 'text'],
  ['employeeGl', 'Employee ID / GL', 'text'],
  ['notes', 'Notes', 'text'],
]

// Every approved quarter exists in an export, even when no value was stored.
const approvedQuarterPeriods = BUDGET_SHEET_COLUMNS
  .filter((column) => column.quarter)
  .map((column) => ({ kind: 'quarter', year: column.year, quarter: column.quarter, valueType: column.valueType }))

/**
 * YYYY-MM-DD -> Excel date serial. The serial is computed from the calendar
 * date alone (not from a JS Date and the server's timezone), so the workbook
 * shows exactly the stored day on every machine.
 */
function excelDateSerial(value) {
  const match = String(value ?? '').slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!match) return null
  const utc = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  if (!Number.isFinite(utc)) return null
  return Math.round((utc - Date.UTC(1899, 11, 30)) / 86400000)
}

function excelNumber(value) {
  if (value == null || value === '') return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

function excelValue(value, type) {
  if (value == null || value === '') return null
  if (type === 'date') return excelDateSerial(value)
  if (type === 'number') return excelNumber(value)
  return String(value)
}

router.get('/export', async (req, res, next) => {
  try {
    const scope = ['all', 'filtered', 'selected'].includes(String(req.query.scope)) ? String(req.query.scope) : 'all'
    const search = String(req.query.search || '').trim().toLowerCase()

    let ids = null
    if (scope === 'selected') {
      const raw = String(req.query.ids || '')
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean)
      ids = [...new Set(raw)]
      if (!ids.length) throw new HttpError(422, 'Select at least one record to export')
      if (ids.length > 1000) throw new HttpError(422, 'Export at most 1000 records at a time')
    }

    const rows = ids
      ? await query(`${BASE_SELECT} WHERE a.id IN (${ids.map(() => '?').join(', ')}) ORDER BY a.created_at ASC`, ids)
      : await query(`${BASE_SELECT} ORDER BY a.created_at ASC, a.id ASC`)
    if (!rows.length) throw new HttpError(404, 'There are no records to export')

    const recordIds = rows.map((row) => row.id)
    const [customColumns, customValues, periodValues] = await Promise.all([
      listCustomColumns('assessments'),
      customValuesForRecords(recordIds),
      periodsForRecords(recordIds),
    ])
    const periodColumns = buildPeriodColumns([
      ...Object.values(periodValues).flat(),
      ...approvedQuarterPeriods,
    ]).columns

    const seenLabels = new Set()
    const headers = []
    const addHeader = (label) => {
      const normalized = normalizeHeader(label)
      if (!normalized || seenLabels.has(normalized)) return false
      seenLabels.add(normalized)
      headers.push(label)
      return true
    }

    const standardKeys = []
    for (const [key, label, type] of EXPORT_COLUMNS) {
      if (addHeader(label)) standardKeys.push({ key, label, type })
    }

    const customUsed = customColumns.filter((column) => addHeader(column.label))
    const periodUsed = periodColumns.filter((column) => {
      const hasValue = recordIds.some((id) =>
        (periodValues[id] || []).some((period) => periodKeyOf(period) === column.key && period.amount != null),
      )
      return hasValue && addHeader(column.label)
    })

    let data = rows.map((row) => {
      const item = shape(row)
      const record = {}
      for (const { key, label, type } of standardKeys) record[label] = excelValue(item[key], type)
      for (const column of customUsed) {
        const numeric = ['number', 'currency', 'percentage'].includes(column.type)
        record[column.label] = excelValue(customValues[item.id]?.[column.key], numeric ? 'number' : column.type)
      }
      for (const column of periodUsed) {
        const period = (periodValues[item.id] || []).find((entry) => periodKeyOf(entry) === column.key)
        record[column.label] = excelValue(period?.amount, 'number')
      }
      return record
    })

    if (scope === 'filtered' && search) {
      data = data.filter((record) =>
        Object.values(record).some((value) => {
          if (value == null || value instanceof Date) return false
          return String(value).toLowerCase().includes(search)
        }),
      )
      if (!data.length) throw new HttpError(404, 'No records match the current search')
    }

    const worksheet = XLSX.utils.json_to_sheet(data, { header: headers })

    // Date cells are written as date serials with a date number format, which
    // Excel treats as real dates (sortable, filterable) rather than text.
    const dateLabels = new Set(standardKeys.filter((entry) => entry.type === 'date').map((entry) => entry.label))
    const range = XLSX.utils.decode_range(worksheet['!ref'])
    for (let row = 1; row <= range.e.r; row += 1) {
      for (let column = 0; column <= range.e.c; column += 1) {
        if (!dateLabels.has(headers[column])) continue
        const address = XLSX.utils.encode_cell({ r: row, c: column })
        const cell = worksheet[address]
        if (cell) cell.z = 'yyyy-mm-dd'
      }
    }

    const workbook = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Budget')
    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' })

    const filename = `Budget-${new Date().toISOString().slice(0, 10)}.xlsx`
    res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    res.set('Cache-Control', 'private, no-store')
    res.set('Content-Disposition', `attachment; filename="${filename}"`)
    res.set('X-Record-Count', String(data.length))
    res.set('Content-Length', String(buffer.length))
    res.send(buffer)
  } catch (error) {
    next(error)
  }
})

/**
 * GET /api/assessments/source
 *
 * The Budget "View Records" table. The response retains source values and
 * dynamic source metadata, while the UI and downloadable Budget sheet use the
 * standard Budget fields followed by every available year-wise period.
 *
 * Values keyed by `raw|<label>` come straight from the sheet; cells that are
 * blank, null or whitespace-only are returned as null for UI-only formatting.
 */
router.get('/source', async (req, res, next) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1)
    const pageSize = Math.min(200, Math.max(5, Number(req.query.pageSize) || 50))
    const search = String(req.query.search || '').trim().toLowerCase()
    // The Budget table searches by Project ID. `search` stays as the broader
    // "match any value" filter used by downloads and older links.
    const projectIdFilter = String(req.query.projectId || '').trim().toLowerCase()
    const sortKey = String(req.query.sort || '').trim()
    const dir = String(req.query.dir) === 'desc' ? 'desc' : 'asc'
    const columnFilters = readColumnFilters(req.query.columnFilters)
    const requestedIds = [...new Set(String(req.query.ids || '').split(',').map((value) => value.trim()).filter(Boolean))]
    if (requestedIds.length > 1000) throw new HttpError(422, 'Export at most 1000 selected records at a time')

    const [rows, latestImport] = await Promise.all([
      query(`${BASE_SELECT} ORDER BY a.created_at DESC, a.id ASC`),
      one("SELECT headers FROM imports WHERE COALESCE(module, 'assessments') = 'assessments' ORDER BY created_at DESC LIMIT 1"),
    ])
    const ids = rows.map((row) => row.id)
    const [customColumns, customValues, periodValues] = await Promise.all([
      listCustomColumns('assessments'),
      customValuesForRecords(ids),
      periodsForRecords(ids),
    ])
    const parseHeaders = (value) => {
      try {
        const parsed = value ? JSON.parse(value) : null
        if (!Array.isArray(parsed) || !parsed.length) return null
        const headers = parsed.map((label) => String(label ?? '').trim())
        return headers.some(Boolean) ? headers : null
      } catch {
        return null
      }
    }
    const latestHeaders = parseHeaders(latestImport?.headers) || []
    const fallbackHeaders = STANDARD_ASSESSMENT_KEYS.map((key) => fieldLabel(key))
    const rowHeaders = rows.map(
      (row) => parseHeaders(row.source_headers) || (latestHeaders.length ? latestHeaders : fallbackHeaders),
    )
    const headerPeriods = rowHeaders.flatMap((headers) => headers
      .map((label) => parsePeriodHeader(label))
      .filter((period) => period?.year != null))
    // The four approved quarterly columns always exist, even before a workbook
    // carries them, so the Budget sheet keeps its 24 approved columns.
    const approvedQuarters = BUDGET_SHEET_COLUMNS
      .filter((column) => column.quarter)
      .map((column) => ({ kind: 'quarter', year: column.year, quarter: column.quarter, valueType: column.valueType }))
    const periodColumns = buildPeriodColumns([
      ...Object.values(periodValues).flat(),
      ...headerPeriods,
      ...approvedQuarters,
    ]).columns

    const columns = []
    const columnByHeader = new Map()
    const addColumn = (label, key, kind) => {
      const normalized = normalizeHeader(label)
      if (!normalized) return null
      const existing = columnByHeader.get(normalized)
      if (existing) return existing
      const column = { key, label, kind }
      columns.push(column)
      columnByHeader.set(normalized, column)
      return column
    }

    latestHeaders.forEach((label) => {
      const displayLabel = label
      addColumn(displayLabel, `raw|${displayLabel}`, 'sheet')
    })
    rowHeaders.forEach((headers) => headers.forEach((label) => {
      const displayLabel = label
      addColumn(displayLabel, `raw|${displayLabel}`, 'sheet')
    }))

    // The Budget sheet always has its supported columns, so a workbook that
    // does not carry one still gets that (empty) column. Only the canonical
    // Budget fields are added: catalogue fields the user never uploaded (Asset
    // ID, Brand, Warranty, RAM…) are never invented here.
    const fallbackBudgetColumns = []
    for (const budgetColumn of BUDGET_SHEET_COLUMNS) {
      // A quarterly column is supplied by its period column below, never by an
      // invented sheet column.
      if (budgetColumn.quarter) continue
      if (resolveBudgetSourceColumn(columns, budgetColumn)) continue
      const column = addColumn(budgetColumn.label, `raw|${budgetColumn.label}`, 'sheet')
      if (column) fallbackBudgetColumns.push({ column, recordKey: budgetColumn.recordKey })
    }

    const items = rows.map((row, rowIndex) => {
      const item = shape(row)
      const headers = rowHeaders[rowIndex]
      let raw = null
      try {
        const parsed = row.raw_row ? JSON.parse(row.raw_row) : null
        if (Array.isArray(parsed)) raw = parsed
      } catch {
        raw = null
      }

      const values = {}
      if (headers.length) {
        headers.forEach((label, index) => {
          const displayLabel = label
          const column = addColumn(displayLabel, `raw|${displayLabel}`, 'sheet')
          if (column) values[column.key] = sourceQuarterValue(item, label, raw ? raw[index] : null, periodValues[item.id] || [])
        })
      } else {
        STANDARD_ASSESSMENT_KEYS.forEach((key) => {
          const field = STANDARD_SOURCE_FIELDS[key]
          if (!field) return
          const label = fieldLabel(key)
          const column = addColumn(label, `raw|${label}`, 'sheet')
          values[column.key] = sourceValue(item[field])
        })
      }

      for (const { column, recordKey } of fallbackBudgetColumns) {
        if (!recordKey || values[column.key] !== undefined) continue
        values[column.key] = sourceValue(item[recordKey])
      }

      for (const column of customColumns) {
        const value = customValues[item.id]?.[column.key]
        if (value != null && String(value).trim() !== '') values[`custom|${column.key}`] = String(value)
      }
      for (const period of periodValues[item.id] || []) {
        values[`period|${periodKeyOf(period)}`] = period.amount
      }

      // The approved quarterly columns are period columns: each one reads its
      // own stored financial-year value below, so a quarter is never taken from
      // the annual allocation and never merged with another year.

      return {
        id: item.id,
        assetId: item.assetId,
        serial: item.serial,
        name: item.name,
        projectId: item.projectId,
        projectName: item.projectName,
        memo: item.memo,
        source: item.source,
        values,
      }
    })

    // Custom and dynamic period columns follow the worksheet and canonical fields.
    for (const column of customColumns) addColumn(column.label, `custom|${column.key}`, 'custom')
    // A quarter is listed once, under its approved year-wise heading. When an
    // uploaded sheet carries the same heading, the period column replaces that
    // sheet entry, so the response and every export hold one column per quarter.
    const heading = (label) => String(label ?? '').trim().toLowerCase()
    const periodLabels = new Set(periodColumns.map((column) => heading(column.label)))
    for (let index = columns.length - 1; index >= 0; index -= 1) {
      const column = columns[index]
      if (column.kind === 'sheet' && periodLabels.has(heading(column.label))) columns.splice(index, 1)
    }
    const uniquePeriodColumns = periodColumns
    for (const column of uniquePeriodColumns) {
      columns.push({
        key: `period|${column.key}`,
        label: column.label,
        longLabel: column.longLabel,
        kind: 'period',
        type: 'currency',
      })
    }

    const selected = requestedIds.length
      ? items.filter((item) => requestedIds.includes(item.id))
      : items
    const byProjectId = projectIdFilter
      ? selected.filter((item) => String(item.projectId || '').toLowerCase().includes(projectIdFilter))
      : selected
    const searched = search
      ? byProjectId.filter((item) => {
          const identity = [item.assetId, item.serial, item.name, item.projectId, item.projectName, item.memo]
            .filter(Boolean)
            .join(' ')
            .toLowerCase()
          if (identity.includes(search)) return true
          return Object.values(item.values).some((value) => value != null && String(value).toLowerCase().includes(search))
        })
      : byProjectId
    const filterableKeys = new Set(columns.map((column) => column.key))
    const filtered = Object.keys(columnFilters).length
      ? searched.filter((item) => matchesColumnFilters(item, columnFilters, filterableKeys))
      : searched

    const facets = Object.fromEntries(columns.map((column) => {
      const values = [...new Set(items
        .map((item) => item.values[column.key])
        .filter((value) => value != null && String(value).trim() !== '')
        .map((value) => String(value).trim()))]
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
        .slice(0, 500)
      return [column.key, values]
    }))

    const sorted = [...filtered]
    if (sortKey) {
      sorted.sort((a, b) => {
        const left = a.values[sortKey] ?? null
        const right = b.values[sortKey] ?? null
        if (left == null && right == null) return 0
        if (left == null) return 1
        if (right == null) return -1
        const leftNumber = sortableNumber(left)
        const rightNumber = sortableNumber(right)
        const comparison = leftNumber != null && rightNumber != null
          ? leftNumber - rightNumber
          : String(left).localeCompare(String(right), undefined, { numeric: true })
        return dir === 'desc' ? -comparison : comparison
      })
    }

    if (String(req.query.download || '') === 'all') {
      const format = String(req.query.format || 'xlsx').toLowerCase()
      if (!['xlsx', 'ods', 'pdf'].includes(format)) throw new HttpError(422, 'Choose Excel (.xlsx), OpenDocument (.ods), or PDF (.pdf)')
      if (format === 'pdf' && !sorted.length) throw new HttpError(404, 'No Budget records match the current selection or search')

      // One export plan feeds both Excel and PDF, so the two files can never
      // disagree: the approved Budget order, then every other column the
      // uploaded sheet carries, then the user's custom columns, then the
      // year-wise periods. A heading is written once, so an export cannot
      // contain duplicate columns, and a column with no value stays blank.
      const usedExportLabels = new Set()
      const exportPlan = []
      const planColumn = (label, key, type, valuesKey) => {
        const normalized = normalizeHeader(label)
        if (!normalized || usedExportLabels.has(normalized)) return
        usedExportLabels.add(normalized)
        exportPlan.push({ label: String(label), key, type, valuesKey })
      }
      const canonicalSourceKeys = new Set()
      for (const budgetColumn of BUDGET_SHEET_COLUMNS) {
        if (budgetColumn.quarter) {
          // The approved quarter reads its own year-wise period column.
          const periodColumn = uniquePeriodColumns.find((column) =>
            column.kind === 'quarter' &&
            column.year === budgetColumn.year &&
            column.quarter === budgetColumn.quarter &&
            column.valueType === budgetColumn.valueType,
          )
          planColumn(budgetColumn.label, `budget|${budgetColumn.key}`, 'currency', periodColumn ? `period|${periodColumn.key}` : null)
          continue
        }
        const sourceColumn = resolveBudgetSourceColumn(columns, budgetColumn)
        if (sourceColumn) canonicalSourceKeys.add(sourceColumn.key)
        planColumn(budgetColumn.label, `budget|${budgetColumn.key}`, budgetColumn.type, sourceColumn?.key || null)
      }
      // Uploaded columns the standard headings do not cover. Quarter headers are
      // represented once by their period column, so they are skipped here.
      for (const column of columns) {
        if (column.kind !== 'sheet' || canonicalSourceKeys.has(column.key)) continue
        if (parsePeriodHeader(column.label) || mapsToBudgetField(column.label)) continue
        planColumn(column.label, column.key, 'auto', column.key)
      }
      for (const column of customColumns) {
        planColumn(column.label, `custom|${column.key}`, column.type || 'text', `custom|${column.key}`)
      }
      for (const periodColumn of uniquePeriodColumns) {
        planColumn(periodColumn.label, `period|${periodColumn.key}`, 'currency', `period|${periodColumn.key}`)
      }

      const headers = exportPlan.map((column) => column.label)
      const valueOf = (item, entry) => (entry.valuesKey ? item.values[entry.valuesKey] : undefined)
      const excelCell = (entry, value) => {
        if (value == null || (typeof value === 'string' && !value.trim())) return ''
        if (entry.type === 'date') return excelDateSerial(value) ?? String(value)
        if (['number', 'currency', 'percentage'].includes(entry.type)) {
          const number = typeof value === 'number' ? value : Number(String(value).replace(/[₹,]/g, '').trim())
          return Number.isFinite(number) ? number : String(value)
        }
        if (entry.type === 'boolean') return Number(value) ? 'Yes' : 'No'
        if (entry.type === 'auto') return typeof value === 'number' ? value : String(value)
        return typeof value === 'boolean' ? (value ? 'Yes' : 'No') : String(value)
      }

      if (format === 'pdf') {
        const formatCurrency = (value) => {
          if (value == null || String(value).trim() === '') return ''
          const amount = typeof value === 'number' ? value : Number(String(value).replace(/[₹,]/g, '').trim())
          return Number.isFinite(amount)
            ? new Intl.NumberFormat('en-IN', {
                style: 'currency',
                currency: 'INR',
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              }).format(amount)
            : String(value)
        }
        const pdfCell = (entry, value) => {
          if (value == null || String(value).trim() === '') return '—'
          if (entry.type === 'currency') return formatCurrency(value)
          if (entry.type === 'boolean') return Number(value) ? 'Yes' : 'No'
          if (entry.type === 'date') return String(value).slice(0, 10)
          return String(value)
        }
        const single = sorted.length === 1
        const buffer = single
          ? await renderBudgetRecordPdf(
              exportPlan.map((entry) => ({
                label: entry.label,
                value: pdfCell(entry, valueOf(sorted[0], entry)),
              })),
            )
          : await renderBudgetSheetPdf({
              columns: exportPlan.map((column) => ({ label: column.label })),
              rows: sorted.map((item) => exportPlan.map((entry) => pdfCell(entry, valueOf(item, entry)))),
              subtitle: `Budget · ${sorted.length} records · generated ${new Date().toISOString().slice(0, 10)}`,
            })
        const filename = single
          ? `Budget_Record_${safeName(sorted[0].projectId || sorted[0].id)}.pdf`
          : `Application_Budget_Data_${new Date().toISOString().slice(0, 10)}.pdf`
        res.set('Content-Type', 'application/pdf')
        res.set('Cache-Control', 'private, no-store')
        res.set('Content-Disposition', `attachment; filename="${filename}"`)
        res.set('X-Record-Count', String(sorted.length))
        res.set('Content-Length', String(buffer.length))
        return res.send(buffer)
      }

      const data = sorted.map((item) => exportPlan.map((entry) => excelCell(entry, valueOf(item, entry))))
      const worksheet = XLSX.utils.aoa_to_sheet([headers, ...data])
      const widthByKey = new Map(BUDGET_SHEET_COLUMNS.map((column) => [`budget|${column.key}`, column.width]))
      worksheet['!cols'] = exportPlan.map((entry) => ({
        wch: Math.min(40, Math.max(12, Math.round((widthByKey.get(entry.key) || 140) / 8))),
      }))
      for (let column = 0; column < exportPlan.length; column += 1) {
        const type = exportPlan[column].type
        if (!['date', 'currency', 'percentage', 'number'].includes(type)) continue
        const numberFormat = type === 'date'
          ? 'yyyy-mm-dd'
          : type === 'currency'
            ? '"₹"#,##0.00'
            : type === 'percentage'
              ? '0.0%'
              : '#,##0.##'
        for (let row = 1; row <= data.length; row += 1) {
          const cell = worksheet[XLSX.utils.encode_cell({ r: row, c: column })]
          if (cell && cell.t === 'n') cell.z = numberFormat
        }
      }

      const workbook = XLSX.utils.book_new()
      XLSX.utils.book_append_sheet(workbook, worksheet, 'Budget')
      const buffer = XLSX.write(workbook, { type: 'buffer', bookType: format })
      const contentType = format === 'ods'
        ? 'application/vnd.oasis.opendocument.spreadsheet'
        : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      const filename = `Application_Budget_Data_${new Date().toISOString().slice(0, 10)}.${format}`
      res.set('Content-Type', contentType)
      res.set('Cache-Control', 'private, no-store')
      res.set('Content-Disposition', `attachment; filename="${filename}"`)
      res.set('X-Record-Count', String(data.length))
      res.set('Content-Length', String(buffer.length))
      return res.send(buffer)
    }

    if (String(req.query.download || '') === 'column') {
      const requestedColumnKeys = [...new Set(
        String(req.query.columnKeys || req.query.columnKey || '')
          .split(',')
          .map((key) => key.trim())
          .filter(Boolean),
      )]
      if (!requestedColumnKeys.length) throw new HttpError(422, 'Choose at least one Budget column to download')
      if (requestedColumnKeys.length > 1000) throw new HttpError(422, 'Download at most 1000 Budget columns at a time')
      if (!sorted.length) throw new HttpError(404, 'No Budget records match the current selection or search')

      const selectedColumns = requestedColumnKeys.map((columnKey) => {
        const budgetColumn = BUDGET_SHEET_COLUMNS.find((entry) => `budget|${entry.key}` === columnKey)
        const sourceColumn = budgetColumn
          ? resolveBudgetSourceColumn(columns, budgetColumn)
          : columns.find((entry) => entry.key === columnKey)
        if (!budgetColumn && !sourceColumn) throw new HttpError(422, 'A selected Budget column is no longer available')
        const label = budgetColumn?.label || sourceColumn.label
        const fieldKey = budgetColumn?.fieldKey || FIELD_KEY_BY_HEADER.get(normalizeHeader(sourceColumn?.label || ''))
        const fieldType = ASSET_FIELDS.find((field) => field.key === fieldKey)?.type || 'text'
        const customColumn = !budgetColumn && sourceColumn.kind === 'custom'
          ? customColumns.find((entry) => `custom|${entry.key}` === sourceColumn.key)
          : null
        const type = budgetColumn?.type || (sourceColumn?.kind === 'period' ? 'currency' : customColumn?.type || fieldType)
        return { key: columnKey, label, type, sourceColumn }
      })

      const exportValue = (item, column) => {
        const value = column.sourceColumn ? item.values[column.sourceColumn.key] : null
        if (value == null || (typeof value === 'string' && !value.trim())) return ''
        if (column.type === 'date') return excelDateSerial(value) ?? String(value)
        if (['number', 'currency', 'percentage'].includes(column.type)) {
          const number = typeof value === 'number' ? value : Number(String(value).replace(/[₹,]/g, '').trim())
          if (!Number.isFinite(number)) return String(value)
          return column.type === 'percentage' ? number / 100 : number
        }
        if (column.type === 'boolean') return Number(value) ? 'Yes' : 'No'
        return typeof value === 'boolean' ? (value ? 'Yes' : 'No') : String(value)
      }
      const data = sorted.map((item) => selectedColumns.map((column) => exportValue(item, column)))
      const worksheet = XLSX.utils.aoa_to_sheet([
        selectedColumns.map((column) => column.label),
        ...data,
      ])
      worksheet['!cols'] = selectedColumns.map((column) => ({
        wch: Math.min(40, Math.max(12, column.label.length + 3)),
      }))
      selectedColumns.forEach((column, columnIndex) => {
        const numberFormat = column.type === 'date'
          ? 'yyyy-mm-dd'
          : column.type === 'currency'
            ? '"₹"#,##0.00'
            : column.type === 'percentage'
              ? '0.0%'
              : column.type === 'number'
                ? '#,##0.##'
                : null
        if (!numberFormat) return
        for (let rowIndex = 1; rowIndex <= data.length; rowIndex += 1) {
          const cell = worksheet[XLSX.utils.encode_cell({ r: rowIndex, c: columnIndex })]
          if (cell && cell.t === 'n') cell.z = numberFormat
        }
      })

      const workbook = XLSX.utils.book_new()
      XLSX.utils.book_append_sheet(workbook, worksheet, 'Budget')
      const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' })
      const filename = selectedColumns.length === 1
        ? `Budget-${safeName(selectedColumns[0].label, 'Column')}-${new Date().toISOString().slice(0, 10)}.xlsx`
        : `Budget-Selected-Columns-${new Date().toISOString().slice(0, 10)}.xlsx`
      res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      res.set('Cache-Control', 'private, no-store')
      res.set('Content-Disposition', `attachment; filename="${filename}"`)
      res.set('X-Record-Count', String(sorted.length))
      res.set('Content-Length', String(buffer.length))
      return res.send(buffer)
    }

    const start = (page - 1) * pageSize
    res.json({
      columns,
      items: sorted.slice(start, start + pageSize),
      total: sorted.length,
      page,
      pageSize,
      facets,
    })
  } catch (error) {
    next(error)
  }
})

router.get('/:id', async (req, res, next) => {
  try {
    const row = await one(`${BASE_SELECT} WHERE a.id = ?`, [req.params.id])
    if (!row) return res.status(404).json({ error: 'Assessment not found' })
    const item = shape(row)
    res.json({ item: { ...item, custom: await customValuesForRecord(item.id), periods: await periodsForRecord(item.id) } })
  } catch (error) {
    next(error)
  }
})

router.post('/', requireWrite, async (req, res, next) => {
  try {
    const { record, errors } = normalizeAssessment(req.body || {}, { source: 'manual' })
    if (errors.length) return res.status(422).json({ error: errors[0], errors })

    const vendor = record.vendorName
      ? await one('SELECT id FROM vendors WHERE name_normalized = ?', [normalizeVendorName(record.vendorName)])
      : null
    const now = new Date().toISOString()
    const id = crypto.randomUUID()
    // Empty Budget rows are valid; give a row without natural identifiers a
    // unique database key so multiple blank rows can still be created.
    if (!record.dedupeKey) record.dedupeKey = id

    try {
      await tx(async (scoped) => {
        await scoped.query(
          INSERT_SQL,
          insertValues({
            id,
            record,
            vendorId: vendor?.id || null,
            source: 'manual',
            importId: null,
            rawRow: null,
            sourceHeaders: null,
            dedupeKey: record.dedupeKey,
            userId: req.user.id,
            now,
          }),
        )
        await replacePeriods(scoped, id, record.periods, now)
        const customColumns = req.body?.custom ? await listCustomColumns('assessments') : []
        const dynamicSpend = financialYearSpendValue(req.body?.custom, customColumns, record.assessmentYear)
        await recordAllocation(scoped, {
          financialYear: assessmentFinancialYear(Number(record.assessmentYear)),
          previous: 0,
          next: dynamicSpend,
          reason: 'Dynamic financial-year expenditure entered manually',
          source: 'Manual',
          project: record.projectId,
          user: req.user,
          now,
        })
        if (req.body?.custom) {
          const saved = await saveCustomValues(scoped, id, req.body.custom, req.user)
          if (saved.errors.length) throw new HttpError(422, saved.errors[0])
        }
        await writeAudit(scoped, {
          module: 'assessments',
          recordId: id,
          action: 'create',
          label: record.assetId || record.name || record.projectName || record.memo || null,
          user: req.user,
          changes: [],
        })
      })
    } catch (error) {
      if (/unique|duplicate/i.test(String(error.message))) {
        return res.status(409).json({ error: 'An assessment for this asset or project on this date already exists' })
      }
      throw error
    }

    const created = await one(`${BASE_SELECT} WHERE a.id = ?`, [id])
    const createdItem = shape(created)
    res.status(201).json({ item: { ...createdItem, custom: await customValuesForRecord(id), periods: await periodsForRecord(id) } })
  } catch (error) {
    next(error)
  }
})

router.patch('/:id', requireWrite, async (req, res, next) => {
  try {
    const existing = await one('SELECT * FROM assessments WHERE id = ?', [req.params.id])
    if (!existing) return res.status(404).json({ error: 'Assessment not found' })

    // A field present in the request wins even when it is blank, so an inline
    // edit can clear a cell; a field the request omits keeps its stored value.
    const pick = (key, column) => (Object.prototype.hasOwnProperty.call(req.body, key) ? req.body[key] : existing[column])
    const merged = {
      assetId: pick('assetId', 'asset_id'),
      serial: pick('serial', 'serial'),
      name: pick('name', 'name'),
      category: pick('category', 'category'),
      brand: pick('brand', 'brand'),
      model: pick('model', 'model'),
      quantity: pick('quantity', 'quantity'),
      employee: pick('employee', 'employee'),
      department: pick('department', 'department'),
      location: pick('location', 'location'),
      assetStatus: pick('assetStatus', 'asset_status'),
      purchaseDate: pick('purchaseDate', 'purchase_date'),
      price: pick('price', 'price'),
      currentValue: pick('currentValue', 'current_value'),
      warrantyStart: pick('warrantyStart', 'warranty_start'),
      warrantyEnd: pick('warrantyEnd', 'warranty_end'),
      storage: pick('storage', 'storage'),
      storageType: pick('storageType', 'storage_type'),
      ram: pick('ram', 'ram'),
      processor: pick('processor', 'processor'),
      os: pick('os', 'os'),
      vendorName: pick('vendorName', 'vendor_name'),
      assessmentStatus: pick('assessmentStatus', 'assessment_status'),
      notes: pick('notes', 'notes'),
      costType: pick('costType', 'cost_type'),
      projectId: pick('projectId', 'project_id'),
      projectName: pick('projectName', 'project_name'),
      memo: pick('memo', 'memo'),
      description: pick('description', 'description'),
      bau: pick('bau', 'bau'),
      remarks: pick('remarks', 'remarks'),
      employeeGl: pick('employeeGl', 'employee_gl'),
      totalBudgetFy: pick('totalBudgetFy', 'total_budget_fy'),
      spendFy: pick('spendFy', 'spend_fy'),
      savings: pick('savings', 'savings'),
      excess: pick('excess', 'excess'),
      po: pick('po', 'po'),
      poDate: pick('poDate', 'po_date'),
      pr: pick('pr', 'pr'),
      prDate: pick('prDate', 'pr_date'),
    }

    // Year-wise values: a full list from the edit form replaces them, one
    // period from an inline cell upserts or clears just that quarter/year.
    const currentPeriods = await periodsForRecord(existing.id)
    const mergedYear = classificationFromPoDate(merged.poDate)?.year ?? null
    let nextPeriods = currentPeriods
    let periodsOverride
    if (Array.isArray(req.body.periods)) {
      nextPeriods = normalisePeriods(req.body.periods, { defaultYear: mergedYear })
      periodsOverride = nextPeriods
    } else if (req.body.period && typeof req.body.period === 'object') {
      const key = periodKeyOf(req.body.period)
      nextPeriods = [
        ...currentPeriods.filter((period) => periodKeyOf(period) !== key),
        ...normalisePeriods([req.body.period], { defaultYear: mergedYear }),
      ]
      periodsOverride = nextPeriods
    }

    const { record, errors } = normalizeAssessment(merged, {
      source: existing.source || 'manual',
      periods: periodsOverride,
    })
    if (errors.length) return res.status(422).json({ error: errors[0], errors })

    const dedupeKey = record.dedupeKey || existing.dedupe_key || crypto.randomUUID()
    const clash = await one('SELECT id FROM assessments WHERE dedupe_key = ? AND id <> ?', [dedupeKey, existing.id])
          if (clash) return res.status(409).json({ error: 'Another assessment already exists for this asset or project with this PO Number, PO Date, vendor and cost type' })

    const vendor = record.vendorName
      ? await one('SELECT id FROM vendors WHERE name_normalized = ?', [normalizeVendorName(record.vendorName)])
      : null

    const before = { ...shape(existing), periodSignature: periodSignature(currentPeriods) }
    const beforeCustom = await customValuesForRecord(existing.id)
    const customColumns = await listCustomColumns('assessments')
    await tx(async (scoped) => {
      const now = new Date().toISOString()
      await scoped.query(
        UPDATE_SQL,
        updateValues(record, vendor?.id || null, dedupeKey, now, existing.id),
      )
      if (periodsOverride !== undefined) await replacePeriods(scoped, existing.id, record.periods, now)
      // Allocation ledger: the annual budget's allocated total is derived from
      // assessments, but every change is audited as a financial transaction.
      const oldAlloc = financialYearSpendValue(beforeCustom, customColumns, Number(existing.assessment_year))
      const updatedCustom = req.body?.custom ? { ...beforeCustom, ...req.body.custom } : beforeCustom
      const oldFy = assessmentFinancialYear(Number(existing.assessment_year))
      const newFy = assessmentFinancialYear(Number(record.assessmentYear))
      const newAlloc = financialYearSpendValue(updatedCustom, customColumns, Number(record.assessmentYear))
      const project = record.projectId || existing.project_id
      if (oldFy !== newFy) {
        // The money leaves one financial year and enters another. Each year's
        // figure moves on its own; no year is ever changed by another's edit.
        await recordAllocation(scoped, {
          financialYear: oldFy,
          previous: oldAlloc,
          next: 0,
          reason: 'Allocation moved to another financial year',
          source: 'Record edit',
          project,
          user: req.user,
          now,
        })
        await recordAllocation(scoped, {
          financialYear: newFy,
          previous: 0,
          next: newAlloc,
          reason: 'Allocation moved into this financial year',
          source: 'Record edit',
          project,
          user: req.user,
          now,
        })
      } else if (oldFy && oldAlloc !== newAlloc) {
        await recordAllocation(scoped, {
          financialYear: oldFy,
          previous: oldAlloc,
          next: newAlloc,
          reason: newAlloc > oldAlloc
            ? 'Dynamic FY expenditure increased: only the difference was deducted'
            : 'Dynamic FY expenditure reduced: only the difference was restored',
          source: 'Record edit',
          project,
          user: req.user,
          now,
        })
      }
      // A vendor created from the register stands where its rows stand. When the
      // last row in that city moves, the vendor moves with it, so the old city
      // keeps no stray marker. A city a person entered is never overwritten:
      // only a city that matches the location being left is updated.
      const newPlace = parseLocationText(record.location)
      const oldPlace = parseLocationText(before.location)
      if (vendor?.id && newPlace.city && normalizePlace(newPlace.city) !== normalizePlace(oldPlace.city)) {
        const vendorRows = await scoped.query('SELECT id, city FROM vendors WHERE id = ?', [vendor.id])
        const vendorRow = vendorRows[0]
        if (vendorRow && String(vendorRow.city || '').trim() && normalizePlace(vendorRow.city) === normalizePlace(oldPlace.city)) {
          const siblings = await scoped.query(
            `SELECT location FROM assessments
              WHERE vendor_id = ? AND id <> ? AND location IS NOT NULL AND TRIM(location) <> ''`,
            [vendor.id, existing.id],
          )
          const stillThere = siblings.some(
            (row) => normalizePlace(parseLocationText(row.location).city) === normalizePlace(oldPlace.city),
          )
          if (!stillThere) {
            await scoped.query('UPDATE vendors SET city = ?, state = ?, country = ?, updated_at = ? WHERE id = ?', [
              newPlace.city,
              newPlace.state || '',
              newPlace.country || null,
              now,
              vendor.id,
            ])
          }
        }
      }
      if (req.body?.custom) {
        const saved = await saveCustomValues(scoped, existing.id, req.body.custom, req.user)
        if (saved.errors.length) throw new HttpError(422, saved.errors[0])
      }
      // Custom-field edits are audited alongside standard fields, so a change to
      // a user-defined column is as traceable as a change to Cost Type.
      const customChanges = []
      if (req.body?.custom) {
        for (const [key, value] of Object.entries(req.body.custom)) {
          const column = customColumns.find((entry) => entry.key === key)
          if (!column) continue
          const from = beforeCustom[key] ?? null
          const to = value === '' || value == null ? null : String(value)
          if (String(from ?? '') !== String(to ?? '')) {
            customChanges.push({ field: `custom:${key}`, label: column.label, from, to })
          }
        }
      }
      // Only the fields that actually changed are written to the audit trail.
      const changes = [...diffRecords(before, record, AUDIT_LABELS), ...customChanges]
      if (changes.length) {
        await writeAudit(scoped, {
          module: 'assessments',
          recordId: existing.id,
          action: 'update',
          label: before.assetId || before.name || before.projectName || before.memo || null,
          user: req.user,
          changes,
        })
      }
    })

    const updated = await one(`${BASE_SELECT} WHERE a.id = ?`, [existing.id])
    const updatedItem = shape(updated)
    res.json({ item: { ...updatedItem, custom: await customValuesForRecord(updatedItem.id), periods: await periodsForRecord(updatedItem.id) } })
  } catch (error) {
    next(error)
  }
})

// Individual PDF: the whole stored record, not just the visible row.
router.get('/:id/pdf', async (req, res, next) => {
  try {
    const row = await one(`${BASE_SELECT} WHERE a.id = ?`, [req.params.id])
    if (!row) return res.status(404).json({ error: 'Assessment not found' })
    const record = shape(row)
    record.periods = await periodsForRecord(record.id)
    const buffer = await renderAssessmentPdf(record)
    const filename = assessmentFilename(record)
    res.set('Content-Type', 'application/pdf')
    res.set('Cache-Control', 'private, no-store')
    res.set('Content-Disposition', `attachment; filename="${filename}"`)
    res.set('Content-Length', String(buffer.length))
    res.send(buffer)
  } catch (error) {
    next(error)
  }
})

// Individual record Excel export. A single stored assessment, built on the
// server from the database so the file always reflects the current record
// (including inline edits and custom columns) rather than a browser row.
//
// Every cell is written as a literal value — numbers as native numbers, dates
// as date serials with a yyyy-mm-dd format, text as strings. No formula cells
// are generated, so untrusted text fields cannot inject spreadsheet formulas.
router.get('/:id/excel', async (req, res, next) => {
  try {
    const row = await one(`${BASE_SELECT} WHERE a.id = ?`, [req.params.id])
    if (!row) return res.status(404).json({ error: 'Assessment not found' })
    const record = shape(row)
    record.periods = await periodsForRecord(record.id)

    const customColumns = await listCustomColumns('assessments')
    const customValues = await customValuesForRecord(record.id)

    const seenLabels = new Set()
    const headers = []
    const addHeader = (label) => {
      const normalized = normalizeHeader(label)
      if (!normalized || seenLabels.has(normalized)) return false
      seenLabels.add(normalized)
      headers.push(label)
      return true
    }

    const columns = []
    for (const [key, label, type] of EXPORT_COLUMNS) {
      if (addHeader(label)) columns.push({ key, label, type })
    }
    const periodColumns = buildPeriodColumns([...record.periods, ...approvedQuarterPeriods]).columns
    for (const periodColumn of periodColumns) {
      if (addHeader(periodColumn.label)) {
        columns.push({ key: `period|${periodColumn.key}`, label: periodColumn.label, type: 'currency', period: periodColumn })
      }
    }
    // Custom columns, if any, appended after the standard fields so they never
    // collide with a standard heading the register already owns.
    for (const column of customColumns) {
      if (addHeader(column.label)) {
        columns.push({ key: column.key, label: column.label, type: column.type })
      }
    }

    const rowValues = {}
    for (const { key, label, type, period } of columns) {
      if (key.startsWith('period|')) {
        rowValues[label] = excelValue(periodAmount(record.periods, period), type)
      } else if (key === 'vendorName') {
        rowValues[label] = excelValue(record.vendorName, 'text')
      } else {
        rowValues[label] = excelValue(record[key], type)
      }
    }
    for (const column of customColumns) {
      const label = column.label
      if (!headers.includes(label)) continue
      const numeric = ['number', 'currency', 'percentage'].includes(column.type)
      rowValues[label] = excelValue(customValues[column.key], numeric ? 'number' : column.type)
    }

    const worksheet = XLSX.utils.json_to_sheet([rowValues], { header: headers })

    // Date cells are written as date serials with a date number format, which
    // Excel treats as real dates rather than text.
    const typeByLabel = new Map(columns.map((entry) => [entry.label, entry.type]))
    const range = XLSX.utils.decode_range(worksheet['!ref'])
    for (let rowIndex = 1; rowIndex <= range.e.r; rowIndex += 1) {
      for (let columnIndex = 0; columnIndex <= range.e.c; columnIndex += 1) {
        const type = typeByLabel.get(headers[columnIndex])
        if (!['date', 'currency', 'number'].includes(type)) continue
        const address = XLSX.utils.encode_cell({ r: rowIndex, c: columnIndex })
        const cell = worksheet[address]
        if (cell) cell.z = type === 'date' ? 'yyyy-mm-dd' : type === 'currency' ? '"₹"#,##0.00' : '#,##0.##'
      }
    }

    const workbook = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Budget')
    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' })

    const key = record.assetId || record.serial || record.projectId || record.id.slice(0, 8)
    const filename = `Budget_${safeName(key, 'Record')}.xlsx`
    res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    res.set('Cache-Control', 'private, no-store')
    res.set('Content-Disposition', `attachment; filename="${filename}"`)
    res.set('X-Record-Count', '1')
    res.set('Content-Length', String(buffer.length))
    res.send(buffer)
  } catch (error) {
    next(error)
  }
})

function safeName(value, fallback = 'Record') {
  const cleaned = String(value ?? '')
    .normalize('NFC')
    .replace(/[\u0000-\u001f<>:"/\\|?*]+/g, '')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
  return (cleaned || fallback).slice(0, 90)
}

// Bulk removal uses the same recycle bin as a single delete, so every selected
// record stays recoverable for the full 72 hours.
router.post('/bulk-delete', requireWrite, async (req, res, next) => {
  try {
    const raw = req.body?.ids
    if (!Array.isArray(raw)) throw new HttpError(422, 'Select the assessments to delete')
    const ids = [...new Set(raw.filter((value) => typeof value === 'string' && value.trim()).map((value) => value.trim()))]
    if (!ids.length) throw new HttpError(422, 'Select at least one assessment')
    if (ids.length > 200) throw new HttpError(422, 'Delete at most 200 assessments at a time')

    const [customValues, customColumns] = await Promise.all([
      customValuesForRecords(ids),
      listCustomColumns('assessments'),
    ])

    const result = await tx(async (scoped) => {
      const placeholders = ids.map(() => '?').join(', ')
      const rows = await scoped.query(`SELECT * FROM assessments WHERE id IN (${placeholders})`, ids)
      const recycleIds = []
      for (const row of rows) {
        recycleIds.push(await recordDeletion(scoped, 'assessments', row, req.user))
        await recordAllocation(scoped, {
          financialYear: assessmentFinancialYear(Number(row.assessment_year)),
          previous: financialYearSpendValue(customValues[row.id], customColumns, Number(row.assessment_year)),
          next: 0,
          reason: 'Allocation restored when the record was deleted',
          source: 'Deletion',
          project: row.project_id,
          user: req.user,
          now: new Date().toISOString(),
        })
        await scoped.query('DELETE FROM assessments WHERE id = ?', [row.id])
        await writeAudit(scoped, {
          module: 'assessments',
          recordId: row.id,
          action: 'delete',
          label: row.asset_id || row.name || row.project_name || row.memo || null,
          user: req.user,
          changes: [],
        })
      }
      return { deleted: rows.length, recycleIds }
    })

    res.json({ ok: true, ...result })
  } catch (error) {
    next(error)
  }
})

router.delete('/:id', requireWrite, async (req, res, next) => {
  try {
    const existing = await one('SELECT * FROM assessments WHERE id = ?', [req.params.id])
    if (!existing) return res.status(404).json({ error: 'Assessment not found' })
    const [customValues, customColumns] = await Promise.all([
      customValuesForRecord(existing.id),
      listCustomColumns('assessments'),
    ])
    const recycleId = await tx(async (scoped) => {
      const id = await recordDeletion(scoped, 'assessments', existing, req.user)
      await recordAllocation(scoped, {
        financialYear: assessmentFinancialYear(Number(existing.assessment_year)),
        previous: financialYearSpendValue(customValues, customColumns, Number(existing.assessment_year)),
        next: 0,
        reason: 'Allocation restored when the record was deleted',
        source: 'Deletion',
        project: existing.project_id,
        user: req.user,
        now: new Date().toISOString(),
      })
      await scoped.query('DELETE FROM assessments WHERE id = ?', [existing.id])
      await writeAudit(scoped, {
        module: 'assessments',
        recordId: existing.id,
        action: 'delete',
        label: existing.asset_id || existing.name || existing.project_name || existing.memo || null,
        user: req.user,
        changes: [],
      })
      return id
    })
    res.json({ ok: true, recycleId })
  } catch (error) {
    next(error)
  }
})

export { shape as shapeAssessment, INSERT_SQL, INSERT_COLUMNS, insertValues, UPDATE_SQL, updateValues }
export default router
