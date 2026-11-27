import express from 'express'
import crypto from 'node:crypto'
import { one, query, tx } from '../db.js'
import { authenticate, requireAdmin } from '../auth.js'
import { HttpError } from '../lib/http.js'
import { normalizeVendorName } from '../lib/vendors.js'
import { resolveLocation, resolveLocations } from '../lib/locations.js'
import { renderVendorPdf, vendorPdfFilename } from '../lib/vendorPdf.js'

const router = express.Router()
router.use(authenticate)

const shape = (row) => ({
  id: row.id,
  name: row.name,
  city: row.city,
  state: row.state,
  country: row.country,
  address: row.address,
  contactPerson: row.contact_person,
  email: row.email,
  phone: row.phone,
  category: row.category,
  notes: row.notes,
  // A city is enough to place a vendor: many countries have no state/province
  // in the address, and the country disambiguates repeated city names.
  hasLocation: Boolean(String(row.city || '').trim()),
  assessmentCount: row.assessment_count != null ? Number(row.assessment_count) : undefined,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
})

const text = (value, max = 300) => {
  if (value == null) return null
  const trimmed = String(value).replace(/\s+/g, ' ').trim()
  if (!trimmed) return null
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed
}

function validateVendor(body, { partial = false } = {}) {
  const errors = {}
  if (!partial || body.name !== undefined) {
    if (!text(body.name)) errors.name = 'Vendor name is required'
  }
  if (!partial || body.city !== undefined) {
    if (!text(body.city)) errors.city = 'City is required'
  }
  if (body.email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(body.email).trim())) {
    errors.email = 'Enter a valid email address'
  }
  return errors
}

router.get('/', async (req, res, next) => {
  try {
    const clauses = []
    const params = []
    const search = String(req.query.search || '').trim().toLowerCase()
    if (search) {
      clauses.push('(LOWER(name) LIKE ? OR LOWER(city) LIKE ? OR LOWER(state) LIKE ? OR LOWER(COALESCE(country, \'\')) LIKE ? OR LOWER(COALESCE(contact_person, \'\')) LIKE ? OR LOWER(COALESCE(category, \'\')) LIKE ?)')
      const like = `%${search}%`
      params.push(like, like, like, like, like, like)
    }
    if (req.query.city) {
      clauses.push('LOWER(city) = ?')
      params.push(String(req.query.city).toLowerCase())
    }
    if (req.query.state) {
      clauses.push('LOWER(state) = ?')
      params.push(String(req.query.state).toLowerCase())
    }
    if (req.query.country) {
      clauses.push('LOWER(COALESCE(country, \'\')) = ?')
      params.push(String(req.query.country).toLowerCase())
    }
    if (req.query.category) {
      clauses.push('LOWER(COALESCE(category, \'\')) = ?')
      params.push(String(req.query.category).toLowerCase())
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''

    const rows = await query(`SELECT * FROM vendors ${where} ORDER BY city ASC, name ASC`, params)
    const groups = await query(
      `SELECT v.city, v.state, COALESCE(v.country, '') AS country, COUNT(DISTINCT v.id) AS vendor_count, COUNT(a.id) AS assessment_count
       FROM vendors v LEFT JOIN assessments a ON a.vendor_id = v.id
       WHERE v.city IS NOT NULL AND TRIM(v.city) <> ''
       GROUP BY v.city, v.state, COALESCE(v.country, '') ORDER BY vendor_count DESC`,
    )
    // Every city in the master list is resolved against the bundled place
    // dataset (cached in city_locations), so new cities appear automatically.
    const rawGroups = groups.map((row) => ({
      city: row.city,
      state: row.state,
      country: row.country,
      vendorCount: Number(row.vendor_count),
      assessmentCount: Number(row.assessment_count),
    }))
    const located = await resolveLocations(rawGroups)

    // Alias spellings (Bangalore / Bengaluru) resolve to one city key, so they
    // share a single marker and their vendor counts are combined.
    const cityMap = new Map()
    for (const group of located) {
      if (!group.location) continue
      const current = cityMap.get(group.location.key)
      if (current) {
        current.vendorCount += group.vendorCount
        current.assessmentCount += group.assessmentCount
      } else {
        cityMap.set(group.location.key, {
          key: group.location.key,
          city: group.location.city,
          state: group.location.state,
          country: group.location.country || group.country || '',
          countryCode: group.location.countryCode || '',
          latitude: group.location.latitude,
          longitude: group.location.longitude,
          vendorCount: group.vendorCount,
          assessmentCount: group.assessmentCount,
        })
      }
    }
    const cities = [...cityMap.values()].sort((a, b) => b.vendorCount - a.vendorCount)
    const unresolvedLocations = located
      .filter((group) => !group.location)
      .map((group) => ({ city: group.city, state: group.state, country: group.country, vendorCount: group.vendorCount }))

    // Country roll-up for the globe legend and the country filter.
    const countryMap = new Map()
    for (const city of cities) {
      if (!city.countryCode) continue
      const current = countryMap.get(city.countryCode)
      if (current) {
        current.vendorCount += city.vendorCount
        current.cityCount += 1
        current.assessmentCount += city.assessmentCount
      } else {
        countryMap.set(city.countryCode, {
          code: city.countryCode,
          name: city.country || city.countryCode,
          vendorCount: city.vendorCount,
          cityCount: 1,
          assessmentCount: city.assessmentCount,
        })
      }
    }
    const countries = [...countryMap.values()].sort((a, b) => b.vendorCount - a.vendorCount)

    // Vendors carry their resolved location so the panel can filter by the same
    // canonical city key the map uses.
    const locationByRaw = new Map(
      located.map((group) => [`${String(group.city).trim().toLowerCase()}||${String(group.state).trim().toLowerCase()}`, group.location]),
    )
    const items = rows.map((row) => ({
      ...shape(row),
      location:
        locationByRaw.get(`${String(row.city || '').trim().toLowerCase()}||${String(row.state || '').trim().toLowerCase()}`) ||
        null,
    }))

    const categories = await query('SELECT DISTINCT category FROM vendors WHERE category IS NOT NULL ORDER BY category ASC')
    const totals = await one(
      `SELECT
         (SELECT COUNT(*) FROM vendors) AS vendors,
         (SELECT COUNT(*) FROM assessments WHERE vendor_id IS NOT NULL) AS assessments,
         (SELECT COUNT(*) FROM vendors WHERE city IS NULL OR TRIM(city) = '') AS without_location`,
    )
    const unresolvedVendors = unresolvedLocations.reduce((total, group) => total + group.vendorCount, 0)

    res.json({
      items,
      cities,
      countries,
      unresolvedLocations,
      categories: categories.map((row) => row.category),
      totals: {
        vendors: Number(totals?.vendors || 0),
        assessments: Number(totals?.assessments || 0),
        unmapped: Number(totals?.without_location || 0) + unresolvedVendors,
        cities: cities.length,
        countries: countries.length,
      },
    })
  } catch (error) {
    next(error)
  }
})

router.post('/', requireAdmin, async (req, res, next) => {
  try {
    const errors = validateVendor(req.body || {})
    if (Object.keys(errors).length) return res.status(422).json({ error: 'Please correct the highlighted fields', fields: errors })

    const name = text(req.body.name, 160)
    const city = text(req.body.city, 100)
    const normalized = normalizeVendorName(name)
    const duplicate = await one('SELECT id FROM vendors WHERE name_normalized = ?', [normalized])
    if (duplicate) return res.status(409).json({ error: 'A vendor with this name already exists in the master list' })

    const id = crypto.randomUUID()
    const now = new Date().toISOString()
    await query(
      `INSERT INTO vendors (id, name, name_normalized, city, state, country, address, contact_person, email, phone, category, notes, created_at, updated_at, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        name,
        normalized,
        city,
        // state is optional in the API; the column is NOT NULL, so store ''.
        text(req.body.state, 100) || '',
        text(req.body.country, 100),
        text(req.body.address, 500),
        text(req.body.contactPerson, 160),
        text(req.body.email, 200),
        text(req.body.phone, 60),
        text(req.body.category, 80),
        text(req.body.notes, 1000),
        now,
        now,
        req.user.id,
      ],
    )
    const created = await one('SELECT * FROM vendors WHERE id = ?', [id])
    // Resolve immediately so the new city is available on the next map read.
    const location = await resolveLocation(created.city, created.state, created.country)
    res.status(201).json({ item: shape(created), location })
  } catch (error) {
    next(error)
  }
})

router.patch('/:id', requireAdmin, async (req, res, next) => {
  try {
    const existing = await one('SELECT * FROM vendors WHERE id = ?', [req.params.id])
    if (!existing) throw new HttpError(404, 'Vendor not found')

    const errors = validateVendor(req.body || {}, { partial: true })
    if (Object.keys(errors).length) return res.status(422).json({ error: 'Please correct the highlighted fields', fields: errors })

    const nextName = req.body.name !== undefined ? text(req.body.name, 160) : existing.name
    const nextCity = req.body.city !== undefined ? text(req.body.city, 100) : existing.city
    if (!nextName || !nextCity) return res.status(422).json({ error: 'Vendor name and city are required' })

    const clash = await one('SELECT id FROM vendors WHERE name_normalized = ? AND id <> ?', [
      normalizeVendorName(nextName),
      existing.id,
    ])
    if (clash) return res.status(409).json({ error: 'A vendor with this name already exists in the master list' })

    await query(
      `UPDATE vendors SET name = ?, name_normalized = ?, city = ?, state = ?, country = ?, address = ?, contact_person = ?, email = ?, phone = ?,
         category = ?, notes = ?, updated_at = ? WHERE id = ?`,
      [
        nextName,
        normalizeVendorName(nextName),
        nextCity,
        req.body.state !== undefined ? text(req.body.state, 100) || '' : existing.state,
        req.body.country !== undefined ? text(req.body.country, 100) : existing.country,
        req.body.address !== undefined ? text(req.body.address, 500) : existing.address,
        req.body.contactPerson !== undefined ? text(req.body.contactPerson, 160) : existing.contact_person,
        req.body.email !== undefined ? text(req.body.email, 200) : existing.email,
        req.body.phone !== undefined ? text(req.body.phone, 60) : existing.phone,
        req.body.category !== undefined ? text(req.body.category, 80) : existing.category,
        req.body.notes !== undefined ? text(req.body.notes, 1000) : existing.notes,
        new Date().toISOString(),
        existing.id,
      ],
    )

    const updated = await one('SELECT * FROM vendors WHERE id = ?', [existing.id])
    const location = await resolveLocation(updated.city, updated.state, updated.country)
    res.json({ item: shape(updated), location })
  } catch (error) {
    next(error)
  }
})

// Bulk removal from the vendor master list. Administrators select rows in the
// UI; the API validates the id list, ignores ids that no longer exist and
// detaches linked records in the same transaction as the delete.
router.post('/bulk-delete', requireAdmin, async (req, res, next) => {
  try {
    const raw = req.body?.ids
    if (!Array.isArray(raw)) throw new HttpError(422, 'Select the vendors to delete')
    const ids = [...new Set(raw.filter((value) => typeof value === 'string' && value.trim()).map((value) => value.trim()))]
    if (!ids.length) throw new HttpError(422, 'Select at least one vendor')
    if (ids.length > 500) throw new HttpError(422, 'Delete at most 500 vendors at a time')

    const result = await tx(async (scoped) => {
      const placeholders = ids.map(() => '?').join(', ')
      const found = await scoped.query(`SELECT id FROM vendors WHERE id IN (${placeholders})`, ids)
      if (!found.length) return { deleted: 0, detachedAssessments: 0, detachedSoftware: 0 }

      const deleteIds = found.map((row) => row.id)
      const ph = deleteIds.map(() => '?').join(', ')
      const assessmentCount = await scoped.query(`SELECT COUNT(*) AS total FROM assessments WHERE vendor_id IN (${ph})`, deleteIds)
      const softwareCount = await scoped.query(`SELECT COUNT(*) AS total FROM software_assets WHERE vendor_id IN (${ph})`, deleteIds)

      await scoped.query(`UPDATE assessments SET vendor_id = NULL WHERE vendor_id IN (${ph})`, deleteIds)
      await scoped.query(`UPDATE software_assets SET vendor_id = NULL WHERE vendor_id IN (${ph})`, deleteIds)
      await scoped.query(`DELETE FROM vendors WHERE id IN (${ph})`, deleteIds)

      return {
        deleted: deleteIds.length,
        detachedAssessments: Number(assessmentCount[0]?.total || 0),
        detachedSoftware: Number(softwareCount[0]?.total || 0),
      }
    })

    res.json({ ok: true, ...result })
  } catch (error) {
    next(error)
  }
})

// Full vendor record as a PDF. Every record is rendered from the database, so
// the download is never limited to the page or row currently on screen.
router.get('/:id/pdf', async (req, res, next) => {
  try {
    const vendor = await one('SELECT * FROM vendors WHERE id = ?', [req.params.id])
    if (!vendor) throw new HttpError(404, 'Vendor not found')
    const location = await resolveLocation(vendor.city, vendor.state, vendor.country)

    const [assessmentTotal, assessmentItems, softwareTotal, softwareItems, documents] = await Promise.all([
      one('SELECT COUNT(*) AS total FROM assessments WHERE vendor_id = ?', [vendor.id]),
      query(
        `SELECT a.asset_id, a.name, a.category, a.assessment_status, a.assessment_year, a.assessment_quarter, a.po_date
           FROM assessments a WHERE a.vendor_id = ?
          ORDER BY COALESCE(a.po_date, a.created_at) DESC LIMIT 20`,
        [vendor.id],
      ),
      one('SELECT COUNT(*) AS total FROM software_assets WHERE vendor_id = ?', [vendor.id]),
      query(
        `SELECT name, licence_type, software_status, expiry_date FROM software_assets
          WHERE vendor_id = ? ORDER BY COALESCE(expiry_date, created_at) DESC LIMIT 20`,
        [vendor.id],
      ),
      query(
        `SELECT i.file_name, i.created_at, i.row_count AS rows FROM imports i
          WHERE i.id IN (SELECT DISTINCT import_id FROM assessments WHERE vendor_id = ? AND import_id IS NOT NULL)
          ORDER BY i.created_at DESC LIMIT 20`,
        [vendor.id],
      ),
    ])

    const enriched = {
      ...vendor,
      country: vendor.country || location?.country || '',
      createdAt: vendor.created_at,
      updatedAt: vendor.updated_at,
      contactPerson: vendor.contact_person,
    }
    const buffer = await renderVendorPdf(
      enriched,
      location,
      { total: Number(assessmentTotal?.total || 0), items: assessmentItems },
      { total: Number(softwareTotal?.total || 0), items: softwareItems },
      documents,
    )

    const { unicode, ascii } = vendorPdfFilename({ ...enriched, country: location?.country || enriched.country })
    res.set('Content-Type', 'application/pdf')
    res.set('Cache-Control', 'private, no-store')
    res.set('Content-Disposition', `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(unicode)}`)
    res.set('Content-Length', String(buffer.length))
    res.send(buffer)
  } catch (error) {
    next(error)
  }
})

router.delete('/:id', requireAdmin, async (req, res, next) => {
  try {
    const existing = await one('SELECT id FROM vendors WHERE id = ?', [req.params.id])
    if (!existing) throw new HttpError(404, 'Vendor not found')

    const linked = await one('SELECT COUNT(*) AS total FROM assessments WHERE vendor_id = ?', [existing.id])
    const linkedSoftware = await one('SELECT COUNT(*) AS total FROM software_assets WHERE vendor_id = ?', [existing.id])
    // Historical records keep their vendor name, but the association is cleared
    // so no assessment or licence is left pointing at a deleted vendor.
    await query('UPDATE assessments SET vendor_id = NULL WHERE vendor_id = ?', [existing.id])
    await query('UPDATE software_assets SET vendor_id = NULL WHERE vendor_id = ?', [existing.id])
    await query('DELETE FROM vendors WHERE id = ?', [existing.id])
    res.json({
      ok: true,
      detachedAssessments: Number(linked.total),
      detachedSoftware: Number(linkedSoftware.total),
    })
  } catch (error) {
    next(error)
  }
})

export default router
