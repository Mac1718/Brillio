import express from 'express'
import crypto from 'node:crypto'
import multer from 'multer'
import * as XLSX from 'xlsx'
import { config } from '../config.js'
import { one, query, tx } from '../db.js'
import { authenticate, requireAdmin } from '../auth.js'
import { HttpError } from '../lib/http.js'
import { looksLikeHardwareWorkbook } from '../lib/hardwareExcel.js'
import { recordDeletion } from '../lib/recycleBin.js'
import { saveUpload, discardUpload } from '../lib/storedFiles.js'
import { renderSoftwarePdf, renderSoftwareRecordsPdf, softwareFilename } from '../lib/recordPdf.js'
import { LICENCE_TYPES, SOFTWARE_STATUSES, normalizeSoftware, withExpiry } from '../lib/software.js'
import {
  createCustomColumn,
  customValuesForRecord,
  customValuesForRecords,
  listCustomColumns,
  saveCustomValues,
} from '../lib/customFields.js'
import {
  analyseSamSheet,
  buildSamTemplate,
  isAcceptedSamFile,
  parseSamWorkbook,
} from '../lib/samExcel.js'

function normalizeHeader(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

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

function safeName(value, fallback = 'Record') {
  const cleaned = String(value ?? '')
    .normalize('NFC')
    .replace(/[\u0000-\u001f<>:"/\\|?*]+/g, '')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
  return (cleaned || fallback).slice(0, 90)
}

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

const shape = (row, now) => {
  return withExpiry(
    {
      id: row.id,
      name: row.name,
      purchasedDate: row.purchased_date,
      expiryDate: row.expiry_date,
      vendorId: row.vendor_id,
      vendorName: row.vendor_name,
      licenceType: row.licence_type,
      licenceQuantity: row.licence_quantity,
      softwareStatus: row.software_status,
      remarks: row.remarks,
      source: row.source || 'manual',
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    },
    now,
  )
}

const SORTS = {
  'expiry-asc': 's.expiry_date ASC, LOWER(s.name) ASC',
  'expiry-desc': 's.expiry_date DESC, LOWER(s.name) ASC',
  'purchase-asc': 's.purchased_date ASC, LOWER(s.name) ASC',
  'purchase-desc': 's.purchased_date DESC, LOWER(s.name) ASC',
  'name-asc': 'LOWER(s.name) ASC',
}

/** Comma-separated query parameter as a de-duplicated list of non-empty values. */
const queryList = (value) => [
  ...new Set(
    String(value ?? '')
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean),
  ),
]

const isoToday = (now = new Date()) =>
  `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-${String(now.getUTCDate()).padStart(2, '0')}`

const addDays = (iso, days) => {
  const date = new Date(`${iso}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return isoToday(date)
}

/** Live statistics over every stored record, independent of the table filters. */
export async function samStatistics() {
  const today = isoToday()
  const horizon = addDays(today, 30)
  const row = await one(
    `SELECT COUNT(*) AS total,
       COALESCE(SUM(CASE WHEN COALESCE(expiry_date, '') <> '' AND expiry_date < ? THEN 1 ELSE 0 END), 0) AS expired,
       COALESCE(SUM(CASE WHEN expiry_date >= ? AND expiry_date <= ? THEN 1 ELSE 0 END), 0) AS expiring30,
       COALESCE(SUM(CASE WHEN COALESCE(expiry_date, '') <> '' AND expiry_date > ? THEN 1 ELSE 0 END), 0) AS active
     FROM software_assets`,
    [today, today, horizon, horizon],
  )
  return {
    total: Number(row?.total || 0),
    active: Number(row?.active || 0),
    expired: Number(row?.expired || 0),
    expiring30: Number(row?.expiring30 || 0),
  }
}

router.get('/', async (req, res, next) => {
  try {
    const clauses = []
    const params = []

    const search = String(req.query.search || '').trim().toLowerCase()
    if (search) {
      const like = `%${search}%`
      clauses.push("(LOWER(COALESCE(s.name, '')) LIKE ? OR LOWER(COALESCE(s.vendor_name, '')) LIKE ? OR LOWER(COALESCE(s.software_status, '')) LIKE ? OR LOWER(COALESCE(s.expiry_date, '')) LIKE ? OR LOWER(COALESCE(s.licence_type, '')) LIKE ?)")
      params.push(...Array(5).fill(like))
    }
    if (req.query.softwareStatus) {
      clauses.push("LOWER(COALESCE(s.software_status, '')) = ?")
      params.push(String(req.query.softwareStatus).trim().toLowerCase())
    }
    if (req.query.vendorId) {
      clauses.push('s.vendor_id = ?')
      params.push(String(req.query.vendorId))
    }

    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    const order = SORTS[String(req.query.sort || '')] || SORTS['expiry-asc']

    const rows = await query(
      `SELECT s.*, v.city AS vendor_city, v.state AS vendor_state
       FROM software_assets s LEFT JOIN vendors v ON v.id = s.vendor_id
       ${where}
       ORDER BY ${order}`,
      params,
    )

    const now = new Date()
    const items = rows.map((row) => shape(row, now))
    const [customColumns, customValues] = await Promise.all([
      listCustomColumns('software'),
      customValuesForRecords(items.map((item) => item.id), 'software'),
    ])

    // Statistics describe exactly the records in view: search and status filters
    // therefore move the KPI cards and charts together with the table.
    const summary = items.reduce(
      (acc, item) => {
        acc.total += 1
        if (item.daysRemaining == null) acc.unknown += 1
        else if (item.daysRemaining < 0) acc.expired += 1
        else if (item.daysRemaining <= 30) acc.expiring30 += 1
        else acc.active += 1
        return acc
      },
      { total: 0, active: 0, expiring30: 0, expired: 0, unknown: 0 },
    )

    const vendorMap = new Map()
    items.forEach((item) => {
      const name = String(item.vendorName || '').trim()
      if (!name) return
      vendorMap.set(name, (vendorMap.get(name) || 0) + 1)
    })
    const byVendor = [...vendorMap.entries()]
      .map(([name, value]) => ({ name, value }))
      .sort((a, b) => b.value - a.value || a.name.localeCompare(b.name))

    const trendMap = new Map()
    items.forEach((item) => {
      if (!item.expiryDate) return
      const key = item.expiryDate.slice(0, 7)
      trendMap.set(key, (trendMap.get(key) || 0) + 1)
    })
    const expiryTrend = [...trendMap.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([key, value]) => {
        const [year, month] = key.split('-').map(Number)
        return {
          name: key,
          label: new Date(Date.UTC(year, month - 1, 1)).toLocaleDateString('en-GB', {
            month: 'short',
            year: '2-digit',
            timeZone: 'UTC',
          }),
          value,
        }
      })

    const statusRows = await query(
      "SELECT DISTINCT software_status FROM software_assets WHERE software_status IS NOT NULL AND software_status <> '' ORDER BY software_status",
    )
    const statuses = statusRows.map((row) => row.software_status)
    SOFTWARE_STATUSES.forEach((status) => {
      if (!statuses.some((entry) => entry.toLowerCase() === status.toLowerCase())) statuses.push(status)
    })

    res.json({
      items: items.map((item) => ({ ...item, custom: customValues[item.id] || {} })),
      columns: customColumns,
      summary,
      byVendor,
      expiryTrend,
      filters: {
        statuses,
        licenceTypes: LICENCE_TYPES,
      },
    })
  } catch (error) {
    next(error)
  }
})

router.get('/export', async (req, res, next) => {
  try {
    const format = String(req.query.format || 'xlsx').toLowerCase()
    if (!['xlsx', 'ods', 'pdf'].includes(format)) throw new HttpError(422, 'Choose Excel (.xlsx), OpenDocument (.ods), or PDF (.pdf)')

    const clauses = []
    const params = []
    const search = String(req.query.search || '').trim().toLowerCase()
    if (search) {
      const like = `%${search}%`
      clauses.push("(LOWER(COALESCE(s.name, '')) LIKE ? OR LOWER(COALESCE(s.vendor_name, '')) LIKE ? OR LOWER(COALESCE(s.software_status, '')) LIKE ? OR LOWER(COALESCE(s.expiry_date, '')) LIKE ? OR LOWER(COALESCE(s.licence_type, '')) LIKE ?)")
      params.push(...Array(5).fill(like))
    }
    if (req.query.softwareStatus) {
      clauses.push("LOWER(COALESCE(s.software_status, '')) = ?")
      params.push(String(req.query.softwareStatus).trim().toLowerCase())
    }

    // A record selection sends exactly the ids the user ticked. Without ids the
    // export keeps its original behaviour of exporting every filtered record.
    let selectedIds = null
    if (req.query.ids != null) {
      selectedIds = queryList(req.query.ids)
      if (!selectedIds.length) throw new HttpError(422, 'Select at least one software record to export')
      if (selectedIds.length > 1000) throw new HttpError(422, 'Export at most 1000 software records at a time')
      clauses.push(`s.id IN (${selectedIds.map(() => '?').join(', ')})`)
      params.push(...selectedIds)
    }

    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    const order = SORTS[String(req.query.sort || '')] || SORTS['expiry-asc']
    const rows = await query(
      `SELECT s.* FROM software_assets s ${where} ORDER BY ${order}`,
      params,
    )
    // Every ticked record must still exist, so an export never silently drops
    // records that were deleted in another tab.
    if (selectedIds && rows.length !== selectedIds.length) {
      throw new HttpError(404, 'Some selected software records are no longer available. Refresh the list and try again.')
    }
    const items = rows.map((row) => shape(row, new Date()))
    const customColumns = await listCustomColumns('software')
    const customValues = await customValuesForRecords(items.map((item) => item.id), 'software')
    const allColumns = [
      { key: 'name', label: 'Software Name', type: 'text' },
      { key: 'vendorName', label: 'Vendor', type: 'text' },
      { key: 'softwareStatus', label: 'Status', type: 'text' },
      { key: 'expiryDate', label: 'Expire Date', type: 'date' },
      ...customColumns.map((column) => ({
        key: `custom|${column.key}`,
        label: column.label,
        type: column.type,
        customKey: column.key,
      })),
    ]
    const requestedKeys = req.query.columnKeys == null ? null : queryList(req.query.columnKeys)
    if (requestedKeys && !requestedKeys.length) throw new HttpError(422, 'Choose at least one SAM column to download')
    if (requestedKeys?.length > 1000) throw new HttpError(422, 'Download at most 1000 SAM columns at a time')
    const columnByKey = new Map(allColumns.map((column) => [column.key, column]))
    const exportColumns = requestedKeys
      ? requestedKeys.map((key) => {
          const column = columnByKey.get(key)
          if (!column) throw new HttpError(422, 'A selected SAM column is no longer available')
          return column
        })
      : allColumns
    const valueFor = (item, column) =>
      column.customKey
        ? customValues[item.id]?.[column.customKey] ?? ''
        : item[column.key] ?? ''
    const excelValueFor = (value, type) => {
      if (value == null || String(value).trim() === '') return ''
      if (type === 'date') return excelDateSerial(value) ?? String(value)
      if (['number', 'currency', 'percentage'].includes(type)) return excelNumber(value) ?? String(value)
      if (type === 'boolean') {
        const normalized = String(value).trim().toLowerCase()
        return ['1', 'true', 'yes', 'y'].includes(normalized) ? 'Yes' : 'No'
      }
      return String(value)
    }
    const pdfValueFor = (value, type) => {
      if (value == null || String(value).trim() === '') return ''
      if (type === 'currency') {
        const number = excelNumber(value)
        if (number != null) {
          return new Intl.NumberFormat('en-IN', {
            style: 'currency',
            currency: 'INR',
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          }).format(number)
        }
      }
      if (type === 'boolean') {
        const normalized = String(value).trim().toLowerCase()
        if (['1', 'true', 'yes', 'y'].includes(normalized)) return 'Yes'
        if (['0', 'false', 'no', 'n'].includes(normalized)) return 'No'
      }
      return String(value)
    }
    const headers = exportColumns.map((column) => column.label)
    const rawData = items.map((item) => exportColumns.map((column) => valueFor(item, column)))
    const data = rawData.map((row) =>
      row.map((value, index) => excelValueFor(value, exportColumns[index].type)),
    )

    if (format === 'pdf') {
      const pdfData = rawData.map((row) =>
        row.map((value, index) => pdfValueFor(value, exportColumns[index].type)),
      )
      const buffer = await renderSoftwareRecordsPdf(headers, pdfData)
      const filename = `SAM_Software_Records_${new Date().toISOString().slice(0, 10)}.pdf`
      res.set('Content-Type', 'application/pdf')
      res.set('Cache-Control', 'private, no-store')
      res.set('Content-Disposition', `attachment; filename="${filename}"`)
      res.set('X-Record-Count', String(data.length))
      res.set('Content-Length', String(buffer.length))
      return res.send(buffer)
    }

    const worksheet = XLSX.utils.aoa_to_sheet([headers, ...data])
    const types = exportColumns.map((column) => column.type)
    for (let column = 0; column < types.length; column += 1) {
      const type = types[column]
      if (!['date', 'number', 'currency', 'percentage'].includes(type)) continue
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
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Software Records')
    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: format })
    const contentType = format === 'ods'
      ? 'application/vnd.oasis.opendocument.spreadsheet'
      : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    const filename = `SAM_Software_Records_${new Date().toISOString().slice(0, 10)}.${format}`
    res.set('Content-Type', contentType)
    res.set('Cache-Control', 'private, no-store')
    res.set('Content-Disposition', `attachment; filename="${filename}"`)
    res.set('X-Record-Count', String(data.length))
    res.set('Content-Length', String(buffer.length))
    res.send(buffer)
  } catch (error) {
    next(error)
  }
})

router.get('/template', (req, res, next) => {
  try {
    const buffer = buildSamTemplate()
    res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    res.set('Content-Disposition', 'attachment; filename="SAM-Software-Template.xlsx"')
    res.send(buffer)
  } catch (error) {
    next(error)
  }
})

async function readUpload(req) {
  const file = req.file
  if (!file) throw new HttpError(422, 'Choose an Excel file to upload')
  if (!isAcceptedSamFile(file.originalname)) {
    throw new HttpError(422, 'Only .xlsx and .xls files are supported for SAM uploads')
  }
  const sheets = parseSamWorkbook(file.buffer, file.originalname)
  return { file, sheets }
}

/**
 * A Hardware register must never become a SAM record. The SAM importer maps
 * unknown headings as custom columns, so a Hardware workbook uploaded from the
 * wrong panel used to create software records and Hardware-named SAM columns.
 */
function hardwareWorkbookGate(analysis) {
  if (!looksLikeHardwareWorkbook(analysis.headers)) return
  throw new HttpError(
    422,
    'This is a Hardware & Components workbook (Asset Tag / Serial Number / Hardware columns). Import it from Hardware & Components → Upload Excel. Nothing was added to SAM.',
  )
}

async function existingDedupeKeys() {
  const rows = await query('SELECT dedupe_key FROM software_assets WHERE dedupe_key IS NOT NULL')
  return new Set(rows.map((row) => row.dedupe_key))
}

router.post('/import/preview', requireAdmin, upload.single('file'), validateImportModule('software'), async (req, res, next) => {
  try {
    const { file, sheets } = await readUpload(req)
    const analysis = analyseSamSheet({
      sheets,
      fileName: file.originalname,
      existingKeys: await existingDedupeKeys(),
      customColumnDefinitions: await listCustomColumns('software'),
    })
    hardwareWorkbookGate(analysis)
    const rows = analysis.rows.slice(0, 200)
    res.json({ ...analysis, rows, rowsTruncated: analysis.rows.length > rows.length })
  } catch (error) {
    next(error)
  }
})

router.post('/import/commit', requireAdmin, upload.single('file'), validateImportModule('software'), async (req, res, next) => {
  let stored = null
  try {
    const { file, sheets } = await readUpload(req)
    const analysis = analyseSamSheet({
      sheets,
      fileName: file.originalname,
      existingKeys: await existingDedupeKeys(),
      customColumnDefinitions: await listCustomColumns('software'),
    })
    hardwareWorkbookGate(analysis)

    const importable = analysis.rows.filter((row) => row.valid && !row.duplicate)
    if (!importable.length) {
      return res.status(422).json({ error: 'No valid new rows were found in this file' })
    }

    // The SAM workbook is kept alongside the records it produced, so the source
    // of an import can be traced and downloaded later.
    stored = await saveUpload({ module: 'software', kind: 'sam-import', file, user: req.user })

    const vendorRows = await query('SELECT id, name FROM vendors')
    const vendors = new Map(vendorRows.map((row) => [String(row.name).toLowerCase(), row.id]))
    const now = new Date().toISOString()
    const userId = req.user.id

    const columnByLabel = new Map(
      (await listCustomColumns('software')).map((column) => [column.label.toLowerCase(), column]),
    )

    await tx(async (db) => {
      for (const row of importable) {
        const values = row.values
        const recordId = crypto.randomUUID()
        await db.query(
          `INSERT INTO software_assets (id, name, purchased_date, expiry_date, vendor_id, vendor_name, licence_type,
             licence_quantity, software_status, remarks, source, raw_row, dedupe_key, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            recordId,
            values.name ?? null,
            values.purchasedDate ?? null,
            values.expiryDate ?? null,
            values.vendorName ? vendors.get(values.vendorName.toLowerCase()) || null : null,
            values.vendorName ?? null,
            null,
            null,
            values.softwareStatus ?? null,
            null,
            'excel',
            JSON.stringify({ sheet: analysis.sheetName, values: row.raw }),
            row.dedupeKey,
            userId,
            now,
            now,
          ],
        )
        const custom = {}
        Object.entries(row.custom || {}).forEach(([label, value]) => {
          const column = columnByLabel.get(String(label).toLowerCase())
          if (column) custom[column.key] = value
        })
        if (Object.keys(custom).length) {
          const saved = await saveCustomValues(db, recordId, custom, req.user, 'software')
          if (saved.errors.length) throw new HttpError(422, saved.errors[0])
        }
      }
    })

    const summary = await samStatistics()
    res.json({
      summary: {
        total: analysis.summary.total,
        imported: importable.length,
        duplicates: analysis.summary.duplicates,
        invalid: analysis.summary.invalid,
      },
      statistics: summary,
      createdColumns: [],
    })
  } catch (error) {
    await discardUpload(stored)
    if (/unique|duplicate/i.test(String(error.message))) {
      return res.status(409).json({ error: 'Some rows already exist in the SAM register. Nothing was imported.' })
    }
    next(error)
  }
})

async function vendorIdFor(name) {
  if (!name) return null
  const vendor = await one('SELECT id FROM vendors WHERE LOWER(name) = ?', [name.toLowerCase()])
  return vendor?.id || null
}

router.post('/', requireAdmin, async (req, res, next) => {
  try {
    const { record, errors } = normalizeSoftware(req.body || {})
    if (Object.keys(errors).length) {
      return res.status(422).json({ error: Object.values(errors)[0], fields: errors })
    }

    const id = crypto.randomUUID()
    const now = new Date().toISOString()
    const vendorId = await vendorIdFor(record.vendorName)
    try {
      await tx(async (scoped) => {
        await scoped.query(
          `INSERT INTO software_assets (id, name, purchased_date, expiry_date, vendor_id, vendor_name, licence_type,
             licence_quantity, software_status, remarks, source, raw_row, dedupe_key, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id,
            record.name,
            record.purchasedDate,
            record.expiryDate,
            vendorId,
            record.vendorName,
            record.licenceType,
            record.licenceQuantity,
            record.softwareStatus,
            record.remarks,
            'manual',
            null,
            record.dedupeKey,
            req.user.id,
            now,
            now,
          ],
        )
        if (req.body?.custom) {
          const saved = await saveCustomValues(scoped, id, req.body.custom, req.user, 'software')
          if (saved.errors.length) throw new HttpError(422, saved.errors[0])
        }
      })
    } catch (error) {
      if (/unique|duplicate/i.test(String(error.message))) {
        return res.status(409).json({ error: 'A software record with the same name, vendor, status and dates already exists' })
      }
      throw error
    }

    const created = await one('SELECT * FROM software_assets WHERE id = ?', [id])
    res.status(201).json({ item: { ...shape(created), custom: await customValuesForRecord(id, 'software') } })
  } catch (error) {
    next(error)
  }
})

router.patch('/:id', requireAdmin, async (req, res, next) => {
  try {
    const existing = await one('SELECT * FROM software_assets WHERE id = ?', [req.params.id])
    if (!existing) throw new HttpError(404, 'Software record not found')

    const merged = {
      name: req.body.name ?? existing.name,
      purchasedDate: req.body.purchasedDate ?? existing.purchased_date,
      expiryDate: req.body.expiryDate ?? existing.expiry_date,
      vendorName: req.body.vendorName ?? existing.vendor_name,
      licenceType: req.body.licenceType ?? existing.licence_type,
      licenceQuantity: req.body.licenceQuantity ?? existing.licence_quantity,
      softwareStatus: req.body.softwareStatus ?? existing.software_status,
      remarks: req.body.remarks ?? existing.remarks,
    }

    const { record, errors } = normalizeSoftware(merged)
    if (Object.keys(errors).length) {
      return res.status(422).json({ error: Object.values(errors)[0], fields: errors })
    }

    const clash = await one('SELECT id FROM software_assets WHERE dedupe_key = ? AND id <> ?', [record.dedupeKey, existing.id])
    if (clash) return res.status(409).json({ error: 'Another software record already uses the same name, vendor, status and dates' })

    const vendorId = await vendorIdFor(record.vendorName)
    await tx(async (scoped) => {
      await scoped.query(
        `UPDATE software_assets SET name = ?, purchased_date = ?, expiry_date = ?, vendor_id = ?, vendor_name = ?,
           licence_type = ?, licence_quantity = ?, software_status = ?, remarks = ?, dedupe_key = ?, updated_at = ?
         WHERE id = ?`,
        [
          record.name,
          record.purchasedDate,
          record.expiryDate,
          vendorId,
          record.vendorName,
          record.licenceType,
          record.licenceQuantity,
          record.softwareStatus,
          record.remarks,
          record.dedupeKey,
          new Date().toISOString(),
          existing.id,
        ],
      )
      if (req.body?.custom) {
        const saved = await saveCustomValues(scoped, existing.id, req.body.custom, req.user, 'software')
        if (saved.errors.length) throw new HttpError(422, saved.errors[0])
      }
    })

    const updated = await one('SELECT * FROM software_assets WHERE id = ?', [existing.id])
    res.json({ item: { ...shape(updated), custom: await customValuesForRecord(existing.id, 'software') } })
  } catch (error) {
    next(error)
  }
})

router.get('/:id/pdf', async (req, res, next) => {
  try {
    const row = await one('SELECT * FROM software_assets WHERE id = ?', [req.params.id])
    if (!row) throw new HttpError(404, 'Software record not found')
    const [columns, values] = await Promise.all([
      listCustomColumns('software'),
      customValuesForRecord(req.params.id, 'software'),
    ])
    const record = {
      ...shape(row, new Date()),
      customColumns: columns.map((column) => ({ label: column.label, type: column.type, value: values[column.key] ?? null })),
    }
    const buffer = await renderSoftwarePdf(record)
    const filename = softwareFilename(record)
    res.set('Content-Type', 'application/pdf')
    res.set('Cache-Control', 'private, no-store')
    res.set('Content-Disposition', `attachment; filename="${filename}"`)
    res.set('Content-Length', String(buffer.length))
    res.send(buffer)
  } catch (error) {
    next(error)
  }
})

// Individual SAM record Excel export. A single stored software licence, built
// on the server from the database so the file always reflects the current
// record (including edits and custom columns). Every cell is a literal value -
// numbers as native numbers, dates as date serials with a yyyy-mm-dd format,
// text as strings. No formula cells are generated, so untrusted text fields
// cannot inject spreadsheet formulas.
router.get('/:id/excel', async (req, res, next) => {
  try {
    const row = await one('SELECT * FROM software_assets WHERE id = ?', [req.params.id])
    if (!row) throw new HttpError(404, 'Software record not found')
    const record = shape(row, new Date())

    const customColumns = await listCustomColumns('software')
    const customValues = await customValuesForRecord(req.params.id, 'software')

    const seenLabels = new Set()
    const headers = []
    const addHeader = (label) => {
      const normalized = normalizeHeader(label)
      if (!normalized || seenLabels.has(normalized)) return false
      seenLabels.add(normalized)
      headers.push(label)
      return true
    }

    // SAM standard fields, in a sensible display order.
    const columns = []
    const standard = [
      ['name', 'Software Name', 'text'],
      ['vendorName', 'Vendor', 'text'],
      ['softwareStatus', 'Status', 'text'],
      ['expiryDate', 'Expire Date', 'date'],
    ]
    for (const [key, label, type] of standard) {
      if (addHeader(label)) columns.push({ key, label, type })
    }
    // Custom columns, if any, appended after the standard fields so they never
    // collide with a standard heading SAM already owns.
    for (const column of customColumns) {
      if (addHeader(column.label)) {
        columns.push({ key: column.key, label: column.label, type: column.type })
      }
    }

    const rowValues = {}
    for (const { key, label, type } of columns) {
      rowValues[label] = excelValue(record[key], type)
    }
    // Apply custom values on top of the standard fields. Only columns that have a
    // stored custom value are overwritten; standard fields and custom columns with
    // no value for this record stay as written above. The de-duplicated `columns`
    // list is used so a duplicate label never overwrites a value.
    for (const column of columns) {
      if (customValues[column.key] == null) continue
      const label = column.label
      if (!headers.includes(label)) continue
      const numeric = ['number', 'currency', 'percentage'].includes(column.type)
      rowValues[label] = excelValue(customValues[column.key], numeric ? 'number' : column.type)
    }

    const worksheet = XLSX.utils.json_to_sheet([rowValues], { header: headers })

    // Date cells are written as date serials with a date number format.
    const dateLabels = new Set(columns.filter((entry) => entry.type === 'date').map((entry) => entry.label))
    const range = XLSX.utils.decode_range(worksheet['!ref'])
    for (let rowIndex = 1; rowIndex <= range.e.r; rowIndex += 1) {
      for (let columnIndex = 0; columnIndex <= range.e.c; columnIndex += 1) {
        if (!dateLabels.has(headers[columnIndex])) continue
        const address = XLSX.utils.encode_cell({ r: rowIndex, c: columnIndex })
        const cell = worksheet[address]
        if (cell) cell.z = 'yyyy-mm-dd'
      }
    }

    const workbook = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Software')
    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' })

    const filename = `Software_${safeName(record.name, 'Record')}.xlsx`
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

router.post('/bulk-delete', requireAdmin, async (req, res, next) => {
  try {
    const raw = req.body?.ids
    if (!Array.isArray(raw)) throw new HttpError(422, 'Select the software records to delete')
    const ids = [...new Set(raw.filter((value) => typeof value === 'string' && value.trim()).map((value) => value.trim()))]
    if (!ids.length) throw new HttpError(422, 'Select at least one software record')
    if (ids.length > 200) throw new HttpError(422, 'Delete at most 200 software records at a time')

    const result = await tx(async (scoped) => {
      const placeholders = ids.map(() => '?').join(', ')
      const rows = await scoped.query(`SELECT * FROM software_assets WHERE id IN (${placeholders})`, ids)
      const recycleIds = []
      for (const row of rows) {
        recycleIds.push(await recordDeletion(scoped, 'software', row, req.user))
        await scoped.query('DELETE FROM software_assets WHERE id = ?', [row.id])
      }
      return { deleted: rows.length, recycleIds }
    })

    res.json({ ok: true, ...result })
  } catch (error) {
    next(error)
  }
})

router.delete('/:id', requireAdmin, async (req, res, next) => {
  try {
    const existing = await one('SELECT * FROM software_assets WHERE id = ?', [req.params.id])
    if (!existing) throw new HttpError(404, 'Software record not found')
    const recycleId = await tx(async (scoped) => {
      const id = await recordDeletion(scoped, 'software', existing, req.user)
      await scoped.query('DELETE FROM software_assets WHERE id = ?', [existing.id])
      return id
    })
    res.json({ ok: true, recycleId })
  } catch (error) {
    next(error)
  }
})

export { shape as shapeSoftware }
export default router
