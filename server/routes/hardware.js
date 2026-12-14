import express from 'express'
import crypto from 'node:crypto'
import multer from 'multer'
import * as XLSX from 'xlsx'
import { authenticate, requireWrite } from '../auth.js'
import { one, query, tx } from '../db.js'
import { config } from '../config.js'
import { HttpError } from '../lib/http.js'
import { parseWorkbook, isAcceptedFileName } from '../lib/excel.js'
import { detectSheetStructure } from '../../src/lib/excel.js'
import { ASSET_FIELDS } from '../../src/lib/fields.js'
import { HARDWARE_FIELDS, hardwareIdentity } from '../../src/lib/hardwareFields.js'
import { analyseHardwareWorkbook } from '../lib/hardwareExcel.js'
import { isoDate, parseAssessmentDate } from '../lib/validate.js'
import { writeAudit } from '../lib/audit.js'
import { recordDeletion } from '../lib/recycleBin.js'
import { discardUpload, saveUpload } from '../lib/storedFiles.js'
import {
  BRAND, MUTED, corporateDocument, dataTable, detailTable, oneLine, pdfMake, preparePdf, sectionTitle,
} from '../lib/pdfTemplate.js'

const router = express.Router()
router.use(authenticate)
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 1 } })

const selectSql = 'SELECT * FROM hardware_assets'
const LEGACY_ALIASES = {
  asset_id: ['assetTag', 'assetId'],
  category: ['modelCategory', 'category'],
  employee: ['assignedTo', 'employee'],
  model_display_name: ['modelDisplayName'],
  serial: ['serialNumber', 'serial'],
  warranty_end: ['warrantyExpiration', 'warrantyEnd'],
  asset_status: ['installStatus', 'assetStatus'],
  notes: ['comments', 'notes'],
  location: ['location'],
  department: ['department'],
  model: ['model'],
}

const has = (object, key) => Object.prototype.hasOwnProperty.call(object || {}, key)
const textValue = (value, max = 2000) => {
  if (value == null) return null
  const text = String(value).replace(/\s+/g, ' ').trim()
  return text ? text.slice(0, max) : null
}
const dateValue = (value) => {
  if (value == null || String(value).trim() === '') return null
  const parts = parseAssessmentDate(value)
  if (!parts) throw new HttpError(422, 'Warranty Expiration must be a valid date')
  return isoDate(parts.year, parts.month, parts.day)
}

/** Every field the UI reads, plus the legacy keys older pages still use. */
const shape = (row) => {
  if (!row) return null
  const item = {
    id: row.id,
    source: row.source,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    importId: row.import_id ?? null,
  }
  for (const field of HARDWARE_FIELDS) item[field.key] = row[field.column] ?? null
  return {
    ...item,
    // Older Hardware/Assessment screens call the same values by these names.
    assetId: item.assetTag,
    serial: item.serialNumber,
    name: row.name ?? null,
    category: item.modelCategory,
    employee: item.assignedTo,
    notes: item.comments,
    assetStatus: item.installStatus,
    warrantyEnd: item.warrantyExpiration,
    quantity: row.quantity ?? null,
    price: row.price ?? null,
    currentValue: row.current_value ?? null,
    purchaseDate: row.purchase_date ?? null,
    hardwareOnly: true,
  }
}

/** Reads one canonical field from a request body, accepting the legacy name. */
function inputFor(body, column, fallback) {
  const field = HARDWARE_FIELDS.find((entry) => entry.column === column)
  const names = field ? [field.key, ...(LEGACY_ALIASES[column] || [])] : [column]
  for (const name of names) {
    if (has(body, name)) return body[name]
  }
  return fallback
}

function recordFrom(body, existing = null) {
  const record = {}
  for (const field of HARDWARE_FIELDS) {
    const fallback = existing ? existing[field.column] ?? null : null
    const raw = inputFor(body, field.column, fallback)
    record[field.column] = field.type === 'date' ? dateValue(raw) : textValue(raw)
  }
  const number = (value) => {
    if (value == null || String(value).trim() === '') return null
    const parsed = Number(value)
    if (!Number.isFinite(parsed)) throw new HttpError(422, 'Quantity and price must be numbers')
    return parsed
  }
  record.quantity = number(has(body, 'quantity') ? body.quantity : existing?.quantity ?? null)
  record.price = number(has(body, 'price') ? body.price : existing?.price ?? null)
  record.current_value = number(has(body, 'currentValue') ? body.currentValue : existing?.current_value ?? null)
  record.purchase_date = existing?.purchase_date ?? null
  if (has(body, 'purchaseDate')) {
    const raw = body.purchaseDate
    record.purchase_date = raw == null || String(raw).trim() === '' ? null : dateValue(raw)
  }
  record.name = has(body, 'name') ? textValue(body.name, 200) : existing?.name ?? null
  record.source = existing?.source || textValue(body.source, 40) || 'manual'
  record.dedupe_key = hardwareIdentity({
    assetTag: record.asset_id,
    serialNumber: record.serial,
  })
  if (!record.asset_id && !record.serial) {
    throw new HttpError(422, 'Enter an Asset Tag or a Serial Number')
  }
  return record
}

const SORTABLE = new Set([...HARDWARE_FIELDS.map((field) => field.key), 'updatedAt', 'createdAt'])

function sortValue(record, key) {
  if (key === 'updatedAt') return record.updatedAt
  if (key === 'createdAt') return record.createdAt
  return record[key]
}

/** Applies the same search, column filters, sort and selection to list and export. */
function collect(req) {
  return query(`${selectSql} ORDER BY created_at DESC, id ASC`).then((rows) => {
    const items = rows.map(shape)
    const search = String(req.query.search || '').trim().toLowerCase()
    const ids = new Set(String(req.query.ids || '').split(',').map((value) => value.trim()).filter(Boolean))
    let selected = items
    if (urlScope(req) === 'selection' && ids.size) selected = items.filter((item) => ids.has(item.id))
    if (search) {
      selected = selected.filter((item) =>
        HARDWARE_FIELDS.map((field) => item[field.key]).filter(Boolean).join(' ').toLowerCase().includes(search),
      )
    }
    for (const field of HARDWARE_FIELDS) {
      const filter = String(req.query[`col_${field.key}`] || '').trim().toLowerCase()
      if (!filter) continue
      selected = selected.filter((item) => String(item[field.key] ?? '').toLowerCase().includes(filter))
    }
    for (const [key, field] of [['department', 'department'], ['location', 'location'], ['status', 'installStatus'], ['category', 'modelCategory'], ['vendor', 'vendor'], ['stockroom', 'stockroom']]) {
      const filter = String(req.query[key] || '').trim().toLowerCase()
      if (!filter || filter === 'all') continue
      selected = selected.filter((item) => String(item[field] ?? '').toLowerCase() === filter)
    }
    const sort = SORTABLE.has(String(req.query.sort || '')) ? String(req.query.sort) : ''
    if (sort) {
      const dir = String(req.query.dir) === 'desc' ? -1 : 1
      selected = [...selected].sort((a, b) => {
        const left = sortValue(a, sort)
        const right = sortValue(b, sort)
        if (left == null && right == null) return 0
        if (left == null) return 1
        if (right == null) return -1
        const comparison = String(left).localeCompare(String(right), undefined, { numeric: true, sensitivity: 'base' })
        return comparison * dir
      })
    }
    return { all: items, items: selected }
  })
}

const urlScope = (req) => String(req.query.scope || 'filtered')

function facets(rows) {
  const distinct = (key) => [...new Set(rows.map((row) => row[key]).filter(Boolean))].sort((a, b) => a.localeCompare(b))
  return {
    department: distinct('department'),
    location: distinct('location'),
    installStatus: distinct('installStatus'),
    modelCategory: distinct('modelCategory'),
    vendor: distinct('vendor'),
    stockroom: distinct('stockroom'),
  }
}

router.get('/', async (req, res, next) => {
  try {
    const { all, items } = await collect(req)
    const page = Math.max(1, Number(req.query.page) || 1)
    const pageSize = Math.min(500, Math.max(5, Number(req.query.pageSize) || 50))
    const start = (page - 1) * pageSize
    res.json({
      items: items.slice(start, start + pageSize),
      total: items.length,
      allTotal: all.length,
      page,
      pageSize,
      facets: facets(all),
      fields: HARDWARE_FIELDS.map((field) => ({ key: field.key, label: field.label, type: field.type || 'text' })),
    })
  } catch (error) {
    next(error)
  }
})

router.get('/export', async (req, res, next) => {
  try {
    const { items } = await collect(req)
    if (!items.length) throw new HttpError(404, 'No Hardware records match the current selection or search')
    const format = String(req.query.format || 'xlsx').toLowerCase()
    if (!['xlsx', 'pdf'].includes(format)) throw new HttpError(422, 'Choose Excel (.xlsx) or PDF (.pdf)')
    const headers = HARDWARE_FIELDS.map((field) => field.label)
    const rowsData = items.map((item) => HARDWARE_FIELDS.map((field) => item[field.key] ?? ''))
    const stamp = new Date().toISOString().slice(0, 10)

    if (format === 'pdf') {
      const buffer = await hardwarePdfReport(items)
      res.set('Content-Type', 'application/pdf')
      res.set('Content-Disposition', `attachment; filename="Hardware_Report_${stamp}.pdf"`)
      res.set('X-Record-Count', String(items.length))
      return res.send(buffer)
    }

    const worksheet = XLSX.utils.aoa_to_sheet([headers, ...rowsData])
    worksheet['!cols'] = HARDWARE_FIELDS.map((field) => ({ wch: Math.min(40, Math.max(12, field.label.length + 4)) }))
    const workbook = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Hardware')
    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' })
    res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    res.set('Content-Disposition', `attachment; filename="Hardware_Records_${stamp}.xlsx"`)
    res.set('X-Record-Count', String(items.length))
    res.send(buffer)
  } catch (error) {
    next(error)
  }
})

router.get('/:id/pdf', async (req, res, next) => {
  try {
    const row = await one(`${selectSql} WHERE id = ?`, [req.params.id])
    if (!row) throw new HttpError(404, 'Hardware record not found')
    const item = shape(row)
    const buffer = await hardwarePdfRecord(item)
    res.set('Content-Type', 'application/pdf')
    res.set('Content-Disposition', `attachment; filename="Hardware_${String(item.assetTag || item.id).replace(/[^A-Za-z0-9_-]+/g, '_')}.pdf"`)
    res.send(buffer)
  } catch (error) {
    next(error)
  }
})

router.get('/:id', async (req, res, next) => {
  try {
    const row = await one(`${selectSql} WHERE id = ?`, [req.params.id])
    if (!row) throw new HttpError(404, 'Hardware record not found')
    res.json({ item: shape(row) })
  } catch (error) {
    next(error)
  }
})

const duplicateError = (existing) =>
  new HttpError(409, `A hardware record with this Asset Tag or Serial Number already exists (${existing.asset_id || existing.serial})`)

router.post('/', requireWrite, async (req, res, next) => {
  try {
    const record = recordFrom(req.body)
    const clash = await one(
      'SELECT * FROM hardware_assets WHERE (LOWER(asset_id) = LOWER(?) AND ? IS NOT NULL) OR (LOWER(serial) = LOWER(?) AND ? IS NOT NULL)',
      [record.asset_id, record.asset_id, record.serial, record.serial],
    )
    if (clash) throw duplicateError(clash)
    const id = crypto.randomUUID()
    const now = new Date().toISOString()
    await tx(async (scoped) => {
      await scoped.query(
        `INSERT INTO hardware_assets (id, ${HARDWARE_FIELDS.map((field) => field.column).join(', ')}, quantity, price, current_value, purchase_date, name, source, dedupe_key, created_by, created_at, updated_at)
         VALUES (?, ${Array(HARDWARE_FIELDS.length + 10).fill('?').join(', ')})`,
        [
          id,
          ...HARDWARE_FIELDS.map((field) => record[field.column]),
          record.quantity, record.price, record.current_value, record.purchase_date, record.name, 'manual',
          record.dedupe_key, req.user.id, now, now,
        ],
      )
      await writeAudit(scoped, {
        module: 'hardware',
        recordId: id,
        action: 'create',
        label: record.asset_id || record.serial,
        user: req.user,
        changes: [{ field: 'assetTag', label: 'Asset Tag', from: null, to: record.asset_id }],
      })
    })
    res.status(201).json({ item: shape(await one(`${selectSql} WHERE id = ?`, [id])) })
  } catch (error) {
    next(error)
  }
})

router.patch('/:id', requireWrite, async (req, res, next) => {
  try {
    const existing = await one(`${selectSql} WHERE id = ?`, [req.params.id])
    if (!existing) throw new HttpError(404, 'Hardware record not found')
    const record = recordFrom(req.body, existing)
    const clash = await one(
      'SELECT * FROM hardware_assets WHERE id <> ? AND ((LOWER(asset_id) = LOWER(?) AND ? IS NOT NULL) OR (LOWER(serial) = LOWER(?) AND ? IS NOT NULL))',
      [existing.id, record.asset_id, record.asset_id, record.serial, record.serial],
    )
    if (clash) throw duplicateError(clash)
    const now = new Date().toISOString()
    await tx(async (scoped) => {
      await scoped.query(
        `UPDATE hardware_assets SET ${HARDWARE_FIELDS.map((field) => `${field.column} = ?`).join(', ')}, quantity = ?, price = ?, current_value = ?, purchase_date = ?, name = ?, dedupe_key = ?, updated_at = ? WHERE id = ?`,
        [
          ...HARDWARE_FIELDS.map((field) => record[field.column]),
          record.quantity, record.price, record.current_value, record.purchase_date, record.name,
          record.dedupe_key, now, existing.id,
        ],
      )
      const changes = HARDWARE_FIELDS
        .map((field) => ({
          field: field.key,
          label: field.label,
          from: existing[field.column] ?? null,
          to: record[field.column] ?? null,
        }))
        .filter((change) => String(change.from ?? '') !== String(change.to ?? ''))
      await writeAudit(scoped, {
        module: 'hardware',
        recordId: existing.id,
        action: 'update',
        label: record.asset_id || record.serial,
        user: req.user,
        changes,
      })
    })
    res.json({ item: shape(await one(`${selectSql} WHERE id = ?`, [existing.id])) })
  } catch (error) {
    next(error)
  }
})

router.delete('/:id', requireWrite, async (req, res, next) => {
  try {
    const existing = await one(`${selectSql} WHERE id = ?`, [req.params.id])
    if (!existing) throw new HttpError(404, 'Hardware record not found')
    await tx(async (scoped) => {
      await recordDeletion(scoped, 'hardware', existing, req.user)
      await scoped.query('DELETE FROM hardware_assets WHERE id = ?', [existing.id])
      await writeAudit(scoped, {
        module: 'hardware',
        recordId: existing.id,
        action: 'delete',
        label: existing.asset_id || existing.serial,
        user: req.user,
        changes: [],
      })
    })
    res.json({ ok: true })
  } catch (error) {
    next(error)
  }
})

/* ------------------------------------------------------------------ import */

function mappingFromBody(body) {
  if (!body?.mapping) return {}
  try {
    const parsed = JSON.parse(body.mapping)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    throw new HttpError(422, 'The column mapping is not valid JSON')
  }
}

function requireHardwareModule(req, res, next) {
  const moduleName = String(req.body?.module || '').trim()
  if (moduleName !== 'hardware') {
    return next(new HttpError(422, 'This import endpoint only accepts Hardware workbooks'))
  }
  next()
}

const existingRows = () => query('SELECT * FROM hardware_assets')

router.post('/import/preview', requireWrite, upload.single('file'), requireHardwareModule, async (req, res, next) => {
  try {
    if (!req.file || !isAcceptedFileName(req.file.originalname)) {
      throw new HttpError(422, 'Choose an .xlsx, .xls or .csv Hardware workbook')
    }
    const analysis = analyseHardwareWorkbook({
      buffer: req.file.buffer,
      fileName: req.file.originalname,
      mapping: mappingFromBody(req.body),
      existingRows: await existingRows(),
    })
    const rows = analysis.rows.slice(0, 200)
    res.json({
      ...analysis,
      rows,
      rowsTruncated: analysis.rows.length > rows.length,
      fileName: req.file.originalname,
    })
  } catch (error) {
    next(error)
  }
})

router.post('/import/commit', requireWrite, upload.single('file'), requireHardwareModule, async (req, res, next) => {
  let stored = null
  try {
    if (!req.file || !isAcceptedFileName(req.file.originalname)) {
      throw new HttpError(422, 'Choose an .xlsx, .xls or .csv Hardware workbook')
    }
    const analysis = analyseHardwareWorkbook({
      buffer: req.file.buffer,
      fileName: req.file.originalname,
      mapping: mappingFromBody(req.body),
      existingRows: await existingRows(),
    })
    const importable = analysis.rows.filter((row) => !row.errors.length && (row.action === 'create' || row.action === 'update'))
    if (!importable.length) {
      throw new HttpError(422, 'No new or changed Hardware rows were found in this file')
    }

    stored = await saveUpload({ module: 'hardware', kind: 'hardware-import', file: req.file, user: req.user })
    const now = new Date().toISOString()
    let created = 0
    let updated = 0

    await tx(async (scoped) => {
      for (const row of importable) {
        const values = row.values
        const raw = JSON.stringify({
          sheet: analysis.sheetName,
          headers: analysis.headers,
          cells: row.raw,
        })
        const headers = JSON.stringify(analysis.headers)
        const dedupe = hardwareIdentity(values)
        const columns = HARDWARE_FIELDS.map((field) => field.column)
        if (row.action === 'update' && row.existingId) {
          await scoped.query(
            `UPDATE hardware_assets SET ${columns.map((column) => `${column} = ?`).join(', ')},
               raw_row = ?, source_headers = ?, import_id = ?, dedupe_key = ?, source = 'excel', updated_at = ?
             WHERE id = ?`,
            [
              ...HARDWARE_FIELDS.map((field) => values[field.key] ?? null),
              raw, headers, stored.id, dedupe, now, row.existingId,
            ],
          )
          updated += 1
        } else {
          const id = crypto.randomUUID()
          await scoped.query(
            `INSERT INTO hardware_assets (id, ${columns.join(', ')}, raw_row, source_headers, import_id, dedupe_key, source, created_by, created_at, updated_at)
             VALUES (?, ${Array(columns.length + 8).fill('?').join(', ')})`,
            [
              id,
              ...HARDWARE_FIELDS.map((field) => values[field.key] ?? null),
              raw, headers, stored.id, dedupe, 'excel', req.user.id, now, now,
            ],
          )
          created += 1
        }
      }
      await writeAudit(scoped, {
        module: 'hardware',
        recordId: null,
        action: 'import',
        label: req.file.originalname,
        user: req.user,
        changes: [
          { field: 'imported', label: 'Records added', from: null, to: created },
          { field: 'updated', label: 'Records updated', from: null, to: updated },
        ],
      })
    })

    const total = await one('SELECT COUNT(*) AS total FROM hardware_assets')
    res.json({
      summary: {
        total: analysis.summary.total,
        imported: created,
        updated,
        duplicates: analysis.summary.duplicates,
        invalid: analysis.summary.invalid,
      },
      total: Number(total?.total || 0),
      fileName: req.file.originalname,
    })
  } catch (error) {
    await discardUpload(stored)
    next(error)
  }
})

/**
 * Legacy direct import kept for older bookmarks and clients. New uploads use
 * the preview/commit pair above; both write only to hardware_assets.
 */
router.post('/import', requireWrite, upload.single('file'), async (req, res, next) => {
  try {
    if (!req.file || !isAcceptedFileName(req.file.originalname)) throw new HttpError(422, 'Choose an .xlsx, .xls or .csv hardware workbook')
    const sheets = parseWorkbook(req.file.buffer, req.file.originalname)
    const candidates = sheets.map((sheet) => ({ sheet, structure: detectSheetStructure(sheet.matrix, ASSET_FIELDS) }))
      .filter(({ structure }) => structure && Object.keys(structure.mapping).some((key) => ASSET_FIELDS.some((field) => field.key === key)))
      .sort((a, b) => Object.keys(b.structure.mapping).length - Object.keys(a.structure.mapping).length)
    const selected = candidates[0]
    if (!selected) throw new HttpError(422, 'No hardware columns were recognized in the workbook')
    const mapKey = (key) => (key === 'status' ? 'assetStatus' : key)
    const allowed = new Set(HARDWARE_FIELDS.map((field) => field.key))
    const legacyKey = {
      assetId: 'assetTag', assetTag: 'assetTag', name: 'name', category: 'modelCategory', brand: 'brand', model: 'model',
      quantity: 'quantity', employee: 'assignedTo', department: 'department', location: 'location', assetStatus: 'installStatus',
      purchaseDate: 'purchaseDate', price: 'price', currentValue: 'currentValue', warrantyStart: 'warrantyStart',
      warrantyEnd: 'warrantyExpiration', storage: 'storage', storageType: 'storageType', ram: 'ram', processor: 'processor',
      os: 'os', notes: 'comments',
    }
    const now = new Date().toISOString()
    let imported = 0
    for (const row of selected.structure.rows) {
      const input = {}
      for (const [sourceKey, index] of Object.entries(selected.structure.mapping)) {
        const canonical = legacyKey[mapKey(sourceKey)] || mapKey(sourceKey)
        if (allowed.has(canonical) || canonical === 'name') input[canonical] = row.cells[index]
      }
      if (!Object.values(input).some((value) => value != null && String(value).trim() !== '')) continue
      const record = recordFrom(input)
      const id = crypto.randomUUID()
      await query(
        `INSERT INTO hardware_assets (id, ${HARDWARE_FIELDS.map((field) => field.column).join(', ')}, quantity, price, current_value, purchase_date, name, source, dedupe_key, created_by, created_at, updated_at)
         VALUES (?, ${Array(HARDWARE_FIELDS.length + 10).fill('?').join(', ')})`,
        [
          id,
          ...HARDWARE_FIELDS.map((field) => record[field.column]),
          record.quantity, record.price, record.current_value, record.purchase_date, record.name, 'excel',
          record.dedupe_key, req.user.id, now, now,
        ],
      )
      imported += 1
    }
    res.status(201).json({ imported, sheetName: selected.sheet.name })
  } catch (error) {
    next(error)
  }
})

/* --------------------------------------------------------------------- PDF */

async function hardwarePdfRecord(item) {
  preparePdf()
  const detail = HARDWARE_FIELDS.map((field) => [field.label, oneLine(item[field.key], '—')])
  const doc = corporateDocument({
    title: item.assetTag || item.serialNumber || 'Hardware record',
    subtitle: [item.modelDisplayName || item.model, item.serialNumber ? `Serial ${item.serialNumber}` : ''].filter(Boolean).join(' · ') || 'Hardware component',
    subject: 'Hardware component record',
    docType: 'Hardware record',
    recordLabel: item.assetTag || item.serialNumber || item.id,
    generated: new Date().toISOString().slice(0, 10),
    footerNote: 'Hardware register record',
    content: [sectionTitle('Component details'), detailTable(detail)],
  })
  return pdfMake.createPdf(doc).getBuffer()
}

async function hardwarePdfReport(items) {
  preparePdf()
  const compact = [
    ['assetTag', 'Asset Tag', 55],
    ['modelCategory', 'Category', 58],
    ['assignedTo', 'Assigned To', 75],
    ['serialNumber', 'Serial Number', 72],
    ['department', 'Department', 62],
    ['location', 'Location', 62],
    ['installStatus', 'Status', 50],
    ['vendor', 'Vendor', 55],
    ['warrantyExpiration', 'Warranty', 52],
  ]
  const rows = items.map((item) =>
    compact.map(([key]) => ({
      text: String(item[key] ?? '—').slice(0, 60),
      fontSize: 7,
      color: key === 'assetTag' ? BRAND : undefined,
    })),
  )
  const doc = corporateDocument({
    title: 'Hardware register',
    subtitle: `${items.length} component${items.length === 1 ? '' : 's'}`,
    subject: 'Hardware component register',
    docType: 'Hardware report',
    recordLabel: 'Hardware register',
    generated: new Date().toISOString().slice(0, 10),
    footerNote: 'Hardware register report',
    content: [
      { text: 'Summary', fontSize: 9, color: MUTED, margin: [0, 0, 0, 6] },
      dataTable(
        compact.map(([, label, width]) => ({ label, width })),
        rows,
      ),
    ],
  })
  return pdfMake.createPdf(doc).getBuffer()
}

export default router
