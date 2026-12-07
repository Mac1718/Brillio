import express from 'express'
import crypto from 'node:crypto'
import multer from 'multer'
import { authenticate, requireWrite } from '../auth.js'
import { one, query } from '../db.js'
import { config } from '../config.js'
import { HttpError } from '../lib/http.js'
import { parseWorkbook, isAcceptedFileName } from '../lib/excel.js'
import { detectSheetStructure } from '../../src/lib/excel.js'
import { ASSET_FIELDS } from '../../src/lib/fields.js'
import { isoDate, parseAssessmentDate } from '../lib/validate.js'

const router = express.Router()
router.use(authenticate)
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 1 } })

const COLUMNS = {
  assetId: 'asset_id', serial: 'serial', name: 'name', category: 'category', brand: 'brand', model: 'model',
  quantity: 'quantity', employee: 'employee', department: 'department', location: 'location', assetStatus: 'asset_status',
  purchaseDate: 'purchase_date', price: 'price', currentValue: 'current_value', warrantyStart: 'warranty_start',
  warrantyEnd: 'warranty_end', storage: 'storage', storageType: 'storage_type', ram: 'ram', processor: 'processor', os: 'os', notes: 'notes',
}
const KEYS = Object.keys(COLUMNS)
const shape = (row) => Object.fromEntries([
  ['id', row.id], ['source', row.source], ['createdAt', row.created_at], ['updatedAt', row.updated_at],
  ...KEYS.map((key) => [key, row[COLUMNS[key]]]),
])
const clean = (input) => Object.fromEntries(KEYS.map((key) => {
  const value = input?.[key]
  if (value == null || String(value).trim() === '') return [key, null]
  if (key === 'purchaseDate') {
    const parts = parseAssessmentDate(value)
    if (!parts) throw new HttpError(422, 'purchaseDate must be a valid date')
    return [key, isoDate(parts.year, parts.month, parts.day)]
  }
  if (['quantity', 'price', 'currentValue'].includes(key)) {
    const number = Number(value)
    if (!Number.isFinite(number)) throw new HttpError(422, `${key} must be a valid number`)
    return [key, number]
  }
  return [key, String(value).trim()]
}))
const values = (record) => KEYS.map((key) => record[key])
const selectSql = `SELECT * FROM hardware_assets`

router.get('/', async (req, res, next) => {
  try {
    const items = await query(`${selectSql} ORDER BY created_at DESC, name COLLATE NOCASE`)
    res.json({ items: items.map(shape), total: items.length })
  } catch (error) { next(error) }
})

router.get('/:id', async (req, res, next) => {
  try {
    const row = await one(`${selectSql} WHERE id = ?`, [req.params.id])
    if (!row) throw new HttpError(404, 'Hardware record not found')
    res.json({ item: shape(row) })
  } catch (error) { next(error) }
})

router.post('/', requireWrite, async (req, res, next) => {
  try {
    const record = clean(req.body)
    const now = new Date().toISOString()
    const id = crypto.randomUUID()
    await query(
      `INSERT INTO hardware_assets (id, ${KEYS.map((key) => COLUMNS[key]).join(', ')}, source, created_by, created_at, updated_at)
       VALUES (${Array(KEYS.length + 5).fill('?').join(', ')})`,
      [id, ...values(record), 'manual', req.user.id, now, now],
    )
    res.status(201).json({ item: shape(await one(`${selectSql} WHERE id = ?`, [id])) })
  } catch (error) { next(error) }
})

router.patch('/:id', requireWrite, async (req, res, next) => {
  try {
    const existing = await one(`${selectSql} WHERE id = ?`, [req.params.id])
    if (!existing) throw new HttpError(404, 'Hardware record not found')
    const incoming = clean(req.body)
    const record = Object.fromEntries(KEYS.map((key) => [key, Object.hasOwn(req.body || {}, key) ? incoming[key] : existing[COLUMNS[key]]]))
    await query(
      `UPDATE hardware_assets SET ${KEYS.map((key) => `${COLUMNS[key]} = ?`).join(', ')}, updated_at = ? WHERE id = ?`,
      [...values(record), new Date().toISOString(), req.params.id],
    )
    res.json({ item: shape(await one(`${selectSql} WHERE id = ?`, [req.params.id])) })
  } catch (error) { next(error) }
})

router.post('/import', requireWrite, upload.single('file'), async (req, res, next) => {
  try {
    if (!req.file || !isAcceptedFileName(req.file.originalname)) throw new HttpError(422, 'Choose an .xlsx, .xls or .csv hardware workbook')
    const sheets = parseWorkbook(req.file.buffer, req.file.originalname)
    const candidates = sheets.map((sheet) => ({ sheet, structure: detectSheetStructure(sheet.matrix, ASSET_FIELDS) }))
      .filter(({ structure }) => structure && Object.keys(structure.mapping).some((key) => KEYS.includes(key === 'status' ? 'assetStatus' : key)))
      .sort((a, b) => Object.keys(b.structure.mapping).length - Object.keys(a.structure.mapping).length)
    const selected = candidates[0]
    if (!selected) throw new HttpError(422, 'No hardware columns were recognized in the workbook')
    const mapKey = (key) => key === 'status' ? 'assetStatus' : key
    const now = new Date().toISOString()
    let imported = 0
    for (const row of selected.structure.rows) {
      const input = {}
      for (const [sourceKey, index] of Object.entries(selected.structure.mapping)) {
        const key = mapKey(sourceKey)
        if (KEYS.includes(key)) input[key] = row.cells[index]
      }
      const record = clean(input)
      if (!Object.values(record).some((value) => value != null)) continue
      const id = crypto.randomUUID()
      await query(
        `INSERT INTO hardware_assets (id, ${KEYS.map((key) => COLUMNS[key]).join(', ')}, source, created_by, created_at, updated_at)
         VALUES (${Array(KEYS.length + 5).fill('?').join(', ')})`,
        [id, ...values(record), 'excel', req.user.id, now, now],
      )
      imported += 1
    }
    res.status(201).json({ imported, sheetName: selected.sheet.name })
  } catch (error) { next(error) }
})

export default router
