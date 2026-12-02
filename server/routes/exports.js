import express from 'express'
import { one, query } from '../db.js'
import { authenticate } from '../auth.js'
import { HttpError } from '../lib/http.js'
import { createZip } from '../lib/zip.js'
import { assessmentFilename, renderAssessmentPdf, renderSoftwarePdf, softwareFilename, safeName } from '../lib/recordPdf.js'
import { loadVendorPdfBundle } from '../lib/vendorPdfData.js'
import { vendorPdfFilename } from '../lib/vendorPdf.js'
import { periodsForRecords } from '../lib/periodStore.js'
import { BASE_SELECT, shapeAssessment } from './assessments.js'
import { shapeSoftware } from './software.js'

const router = express.Router()
router.use(authenticate)

const MODULES = {
  assessments: {
    table: 'assessments',
    zipName: 'Selected_Assets.zip',
    label: 'asset',
  },
  vendors: {
    table: 'vendors',
    zipName: 'Selected_Vendors.zip',
    label: 'vendor',
  },
  software: {
    table: 'software_assets',
    zipName: 'Selected_Software.zip',
    label: 'software licence',
  },
}

/** Names inside a ZIP must stay unique even when two records share a label. */
function uniqueName(used, name) {
  if (!used.has(name)) {
    used.add(name)
    return name
  }
  const base = name.replace(/\.pdf$/i, '')
  let index = 2
  while (used.has(`${base}_${index}.pdf`)) index += 1
  const next = `${base}_${index}.pdf`
  used.add(next)
  return next
}

async function buildEntry(module, row, now, periodMap = {}) {
  if (module === 'assessments') {
    const record = shapeAssessment(row)
    record.periods = periodMap[record.id] || []
    return { name: assessmentFilename(record), data: await renderAssessmentPdf(record) }
  }
  if (module === 'software') {
    const record = shapeSoftware(row, now)
    return { name: softwareFilename(record), data: await renderSoftwarePdf(record) }
  }
  const { buffer, location, vendor } = await loadVendorPdfBundle(row)
  const { ascii } = vendorPdfFilename({ ...vendor, country: location?.country || vendor.country })
  return { name: ascii || `Vendor_${safeName(vendor.name)}.pdf`, data: buffer }
}

/**
 * POST /api/exports/zip  { module, ids }
 *
 * One PDF per selected record, packaged into a single ZIP. Rendering is
 * sequential so a large selection cannot exhaust memory, and records the
 * caller cannot see (deleted or unknown ids) are silently skipped.
 */
router.post('/zip', async (req, res, next) => {
  try {
    const module = String(req.body?.module || '')
    const entry = MODULES[module]
    if (!entry) throw new HttpError(422, `Unknown record type “${module}”`)

    const raw = req.body?.ids
    if (!Array.isArray(raw)) throw new HttpError(422, 'Select the records to export')
    const ids = [...new Set(raw.filter((value) => typeof value === 'string' && value.trim()).map((value) => value.trim()))]
    if (!ids.length) throw new HttpError(422, 'Select at least one record')
    if (ids.length > 200) throw new HttpError(422, 'Export at most 200 records at a time')

    const placeholders = ids.map(() => '?').join(', ')
    const rows =
      module === 'assessments'
        ? await query(`${BASE_SELECT} WHERE a.id IN (${placeholders}) ORDER BY a.created_at DESC`, ids)
        : await query(`SELECT * FROM ${entry.table} WHERE id IN (${placeholders}) ORDER BY created_at DESC`, ids)

    if (!rows.length) throw new HttpError(404, 'None of the selected records exist any more')

    const periodMap = module === 'assessments'
      ? await periodsForRecords(rows.map((row) => row.id))
      : {}
    const now = new Date()
    const used = new Set()
    const files = []
    for (const row of rows) {
      const built = await buildEntry(module, row, now, periodMap)
      files.push({ name: uniqueName(used, built.name), data: built.data })
    }

    const zip = createZip(files)
    const filename = entry.zipName
    res.set('Content-Type', 'application/zip')
    res.set('Cache-Control', 'private, no-store')
    res.set('Content-Disposition', `attachment; filename="${filename}"`)
    res.set('Content-Length', String(zip.length))
    res.set('X-Record-Count', String(files.length))
    res.set('X-Skipped-Count', String(ids.length - files.length))
    res.send(zip)
  } catch (error) {
    next(error)
  }
})

router.get('/counts', async (req, res, next) => {
  try {
    const [assessments, vendors, software] = await Promise.all([
      one('SELECT COUNT(*) AS total FROM assessments'),
      one('SELECT COUNT(*) AS total FROM vendors'),
      one('SELECT COUNT(*) AS total FROM software_assets'),
    ])
    res.json({
      assessments: Number(assessments?.total || 0),
      vendors: Number(vendors?.total || 0),
      software: Number(software?.total || 0),
    })
  } catch (error) {
    next(error)
  }
})

export default router
