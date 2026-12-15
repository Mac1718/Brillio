import express from 'express'
import crypto from 'node:crypto'
import { one, query, tx } from '../db.js'
import { authenticate, requireAdmin } from '../auth.js'
import { HttpError } from '../lib/http.js'
import { normalizeVendorName } from '../lib/vendors.js'
import { normalizePlace } from '../lib/geocode.js'
import { suggestGlobalLocations } from '../lib/world.js'
import { parseLocationText, resolveLocation, resolveLocations } from '../lib/locations.js'
import { recordDeletion } from '../lib/recycleBin.js'
import { vendorPdfFilename } from '../lib/vendorPdf.js'
import { loadVendorPdfBundle } from '../lib/vendorPdfData.js'

const router = express.Router()
router.use(authenticate)

router.get('/locations/suggest', (req, res) => {
  res.json({ items: suggestGlobalLocations(req.query.q, 15) })
})

// A postal code is not a column of its own: when the address ends with one it
// is surfaced for search, otherwise the field simply stays absent.
const POSTAL_RE = /\b(\d{5,6}(?:-\d{4})?)\b(?!.*\b\d{5,6}(?:-\d{4})?\b)/
const postalCodeOf = (address) => {
  const match = POSTAL_RE.exec(String(address || ''))
  return match ? match[1] : null
}

const assetCountOf = (row) => Number(row?.assessment_count || 0) + Number(row?.software_count || 0)

const shape = (row) => {
  const assets = row.assessment_count != null || row.software_count != null ? assetCountOf(row) : undefined
  return {
    id: row.id,
    name: row.name,
    city: row.city,
    state: row.state,
    country: row.country,
    address: row.address,
    postalCode: postalCodeOf(row.address),
    contactPerson: row.contact_person,
    email: row.email,
    phone: row.phone,
    category: row.category,
    notes: row.notes,
    // A city is enough to place a vendor: many countries have no state/province
    // in the address, and the country disambiguates repeated city names.
    hasLocation: Boolean(String(row.city || '').trim()),
    assessmentCount: row.assessment_count != null ? Number(row.assessment_count) : undefined,
    softwareCount: row.software_count != null ? Number(row.software_count) : undefined,
    assetCount: assets,
    // Status is derived, never stored: a vendor is active while at least one
    // assessment or licence still references it.
    status: assets == null ? undefined : assets > 0 ? 'active' : 'inactive',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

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
      clauses.push('(LOWER(v.name) LIKE ? OR LOWER(v.city) LIKE ? OR LOWER(v.state) LIKE ? OR LOWER(COALESCE(v.country, \'\')) LIKE ? OR LOWER(COALESCE(v.contact_person, \'\')) LIKE ? OR LOWER(COALESCE(v.category, \'\')) LIKE ?)')
      const like = `%${search}%`
      params.push(like, like, like, like, like, like)
    }
    if (req.query.city) {
      clauses.push('LOWER(v.city) = ?')
      params.push(String(req.query.city).toLowerCase())
    }
    if (req.query.state) {
      clauses.push('LOWER(v.state) = ?')
      params.push(String(req.query.state).toLowerCase())
    }
    if (req.query.country) {
      clauses.push('LOWER(COALESCE(v.country, \'\')) = ?')
      params.push(String(req.query.country).toLowerCase())
    }
    if (req.query.category) {
      clauses.push('LOWER(COALESCE(v.category, \'\')) = ?')
      params.push(String(req.query.category).toLowerCase())
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''

    const rows = await query(
      `SELECT v.*,
              (SELECT COUNT(*) FROM assessments a WHERE a.vendor_id = v.id) AS assessment_count,
              (SELECT COUNT(*) FROM software_assets s WHERE s.vendor_id = v.id) AS software_count
         FROM vendors v ${where}
        ORDER BY v.city ASC, v.name ASC`,
      params,
    )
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

    // Budget records carry their own place, and the register is the source of
    // truth for them. Each distinct Location is resolved on its own, so the
    // globe plots the actual records even when their vendor has no city, and a
    // city that appears only in a Budget row still gets a marker.
    const recordPlaceRows = await query(
      `SELECT location, COUNT(*) AS record_count
         FROM assessments
        WHERE location IS NOT NULL AND TRIM(location) <> ''
        GROUP BY location`,
    )
    const placeGroups = new Map()
    for (const row of recordPlaceRows) {
      const place = parseLocationText(row.location)
      if (!place.city) continue
      const signature = `${normalizePlace(place.city)}||${normalizePlace(place.state)}||${String(place.country || '').toLowerCase()}`
      const current = placeGroups.get(signature)
      if (current) {
        current.recordCount += Number(row.record_count || 0)
        current.texts.push(row.location)
      } else {
        placeGroups.set(signature, {
          ...place,
          recordCount: Number(row.record_count || 0),
          texts: [row.location],
        })
      }
    }
    const locatedPlaces = await resolveLocations([...placeGroups.values()])
    const budgetCityMap = new Map()
    const unresolvedBudgetLocations = []
    for (const group of locatedPlaces) {
      if (!group.location) {
        unresolvedBudgetLocations.push({
          location: group.texts[0],
          city: group.city,
          state: group.state,
          country: group.country,
          recordCount: group.recordCount,
        })
        continue
      }
      const placeholders = group.texts.map(() => '?').join(', ')
      const placeRecords = await query(
        `SELECT id, project_id, project_name, vendor_name, location, total_budget_fy
           FROM assessments
          WHERE location IN (${placeholders})
          ORDER BY COALESCE(po_date, created_at) DESC
          LIMIT 8`,
        group.texts,
      )
      const sample = placeRecords.map((record) => ({
        id: record.id,
        projectId: record.project_id,
        projectName: record.project_name,
        vendorName: record.vendor_name,
        location: record.location,
        totalBudgetFy: record.total_budget_fy == null ? null : Number(record.total_budget_fy),
      }))
      const current = budgetCityMap.get(group.location.key)
      if (current) {
        current.recordCount += group.recordCount
        const known = new Set(current.records.map((record) => record.id))
        for (const record of sample) {
          if (known.has(record.id) || current.records.length >= 20) continue
          current.records.push(record)
          known.add(record.id)
        }
      } else {
        budgetCityMap.set(group.location.key, {
          key: group.location.key,
          city: group.location.city,
          state: group.location.state,
          country: group.location.country || group.country || '',
          countryCode: group.location.countryCode || '',
          latitude: group.location.latitude,
          longitude: group.location.longitude,
          recordCount: group.recordCount,
          records: sample,
        })
      }
    }
    const budgetLocations = [...budgetCityMap.values()].sort((a, b) => b.recordCount - a.recordCount)
    const budgetRecordCount = budgetLocations.reduce((total, place) => total + place.recordCount, 0)

    // Map-scope hierarchy: countries above, then their states/regions, then the
    // resolved cities. Every level is derived from vendor records, no place is
    // hardcoded and no coordinate is invented.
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

    // State / region roll-up. Coordinates are the vendor-weighted centre of the
    // state's own resolved cities, so nothing is invented for a region.
    const stateMap = new Map()
    for (const city of cities) {
      if (!city.countryCode) continue
      const stateName = String(city.state || '').trim()
      if (!stateName) continue
      const key = `${city.countryCode}|${normalizePlace(stateName)}`
      const current = stateMap.get(key)
      if (current) {
        current.vendorCount += city.vendorCount
        current.cityCount += 1
        current.latSum += city.latitude * city.vendorCount
        current.lngSum += city.longitude * city.vendorCount
      } else {
        stateMap.set(key, {
          key,
          name: stateName,
          countryCode: city.countryCode,
          country: city.country || '',
          vendorCount: city.vendorCount,
          cityCount: 1,
          latSum: city.latitude * city.vendorCount,
          lngSum: city.longitude * city.vendorCount,
        })
      }
    }
    const states = [...stateMap.values()]
      .map(({ latSum, lngSum, ...state }) => ({
        ...state,
        latitude: state.vendorCount ? latSum / state.vendorCount : 0,
        longitude: state.vendorCount ? lngSum / state.vendorCount : 0,
      }))
      .sort((a, b) => b.vendorCount - a.vendorCount)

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
         (SELECT COUNT(*) FROM vendors WHERE city IS NULL OR TRIM(city) = '') AS without_location,
         (SELECT COUNT(*) FROM vendors v
            WHERE EXISTS (SELECT 1 FROM assessments a WHERE a.vendor_id = v.id)
               OR EXISTS (SELECT 1 FROM software_assets s WHERE s.vendor_id = v.id)) AS active`,
    )
    const unresolvedVendors = unresolvedLocations.reduce((total, group) => total + group.vendorCount, 0)
    const activeVendors = Number(totals?.active || 0)
    const allVendors = Number(totals?.vendors || 0)

    res.json({
      items,
      cities,
      countries,
      states,
      unresolvedLocations,
      budgetLocations,
      unresolvedBudgetLocations,
      categories: categories.map((row) => row.category),
      totals: {
        vendors: allVendors,
        assessments: Number(totals?.assessments || 0),
        unmapped: Number(totals?.without_location || 0) + unresolvedVendors,
        cities: cities.length,
        countries: countries.length,
        states: states.length,
        budgetLocations: budgetLocations.length,
        budgetRecords: budgetRecordCount,
        active: activeVendors,
        inactive: Math.max(0, allVendors - activeVendors),
      },
    })
  } catch (error) {
    next(error)
  }
})

// Server-side filtered, sorted and paginated vendor list for the results panel.
// The globe keeps its single full payload (`GET /vendors`) because it needs every
// location at once; this endpoint is what a growing vendor master list needs.
const LIST_SORTS = {
  name: 'v.name',
  city: 'v.city',
  state: 'v.state',
  country: 'v.country',
  status: 'status_rank',
  updated: 'v.updated_at',
  created: 'v.created_at',
}

const COUNTED = `v.*,
  (SELECT COUNT(*) FROM assessments a WHERE a.vendor_id = v.id) AS assessment_count,
  (SELECT COUNT(*) FROM software_assets s WHERE s.vendor_id = v.id) AS software_count`

router.get('/list', async (req, res, next) => {
  try {
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1)
    const pageSize = Math.min(100, Math.max(5, Number.parseInt(req.query.pageSize, 10) || 10))
    const clauses = []
    const params = []

    const search = String(req.query.search || '').trim().toLowerCase()
    if (search) {
      const like = `%${search}%`
      clauses.push(
        `(LOWER(v.name) LIKE ? OR LOWER(v.city) LIKE ? OR LOWER(v.state) LIKE ? OR LOWER(COALESCE(v.country, '')) LIKE ?
          OR LOWER(COALESCE(v.address, '')) LIKE ? OR LOWER(COALESCE(v.contact_person, '')) LIKE ?
          OR LOWER(COALESCE(v.category, '')) LIKE ? OR LOWER(COALESCE(v.email, '')) LIKE ? OR LOWER(COALESCE(v.phone, '')) LIKE ?)`,
      )
      params.push(like, like, like, like, like, like, like, like, like)
    }
    if (req.query.country) {
      clauses.push('(LOWER(COALESCE(v.country, \'\')) = LOWER(?) OR UPPER(COALESCE(v.country, \'\')) = UPPER(?))')
      params.push(String(req.query.country), String(req.query.country))
    }
    if (req.query.state) {
      clauses.push('LOWER(v.state) = LOWER(?)')
      params.push(String(req.query.state))
    }
    if (req.query.cities) {
      const names = String(req.query.cities)
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean)
      if (names.length) {
        clauses.push(`LOWER(v.city) IN (${names.map(() => '?').join(', ')})`)
        params.push(...names.map((name) => name.toLowerCase()))
      }
    }
    const status = String(req.query.status || '').trim().toLowerCase()
    const hasAssets =
      'EXISTS (SELECT 1 FROM assessments a WHERE a.vendor_id = v.id) OR EXISTS (SELECT 1 FROM software_assets s WHERE s.vendor_id = v.id)'
    if (status === 'active') clauses.push(`(${hasAssets})`)
    else if (status === 'inactive') clauses.push(`NOT (${hasAssets})`)

    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    const sortKey = LIST_SORTS[String(req.query.sort || '')] ? String(req.query.sort) : 'city'
    const dir = String(req.query.dir || '').toLowerCase() === 'desc' ? 'DESC' : 'ASC'
    const statusRank = `(CASE WHEN ${hasAssets} THEN 0 ELSE 1 END)`

    const counted = await one(`SELECT COUNT(*) AS total FROM vendors v ${where}`, params)
    const total = Number(counted?.total || 0)
    const pages = Math.max(1, Math.ceil(total / pageSize))
    const safePage = Math.min(page, pages)
    const offset = (safePage - 1) * pageSize

    const rows = await query(
      `SELECT ${COUNTED}, ${statusRank} AS status_rank FROM vendors v ${where}
        ORDER BY ${LIST_SORTS[sortKey]} ${dir}, v.name ASC
        LIMIT ? OFFSET ?`,
      [...params, pageSize, offset],
    )

    // Only this page's cities are resolved; the cache in city_locations means a
    // repeated page never geocodes again.
    const groups = []
    const seenGroup = new Set()
    for (const row of rows) {
      if (!String(row.city || '').trim()) continue
      const signature = `${row.city}||${row.state}||${row.country || ''}`.toLowerCase()
      if (seenGroup.has(signature)) continue
      seenGroup.add(signature)
      groups.push({ city: row.city, state: row.state, country: row.country })
    }
    const located = await resolveLocations(groups)
    const locationByRaw = new Map(
      located.map((group) => [
        `${String(group.city || '').trim().toLowerCase()}||${String(group.state || '').trim().toLowerCase()}`,
        group.location,
      ]),
    )

    res.json({
      items: rows.map((row) => ({
        ...shape(row),
        location:
          locationByRaw.get(
            `${String(row.city || '').trim().toLowerCase()}||${String(row.state || '').trim().toLowerCase()}`,
          ) || null,
      })),
      page: safePage,
      pageSize,
      total,
      pages,
      sort: sortKey,
      dir: dir.toLowerCase(),
    })
  } catch (error) {
    next(error)
  }
})

// Everything the intelligence panel shows for one vendor: the record itself,
// its resolved location, linked assets, licences and the documents it came from.
router.get('/:id', async (req, res, next) => {
  try {
    const vendor = await one(`SELECT ${COUNTED} FROM vendors v WHERE v.id = ?`, [req.params.id])
    if (!vendor) throw new HttpError(404, 'Vendor not found')

    const [location, assessments, software, documents] = await Promise.all([
      resolveLocation(vendor.city, vendor.state, vendor.country),
      query(
        `SELECT id, asset_id, name, category, asset_status, assessment_year, assessment_quarter, po_date, price
           FROM assessments WHERE vendor_id = ?
          ORDER BY COALESCE(po_date, created_at) DESC LIMIT 25`,
        [vendor.id],
      ),
      query(
        `SELECT id, name, licence_type, licence_quantity, software_status, expiry_date, purchased_date
           FROM software_assets WHERE vendor_id = ?
          ORDER BY COALESCE(expiry_date, created_at) DESC LIMIT 25`,
        [vendor.id],
      ),
      query(
        `SELECT DISTINCT i.id, i.file_name, i.created_at, i.row_count AS rows
           FROM imports i JOIN assessments a ON a.import_id = i.id
          WHERE a.vendor_id = ? ORDER BY i.created_at DESC LIMIT 12`,
        [vendor.id],
      ),
    ])

    res.json({
      item: shape(vendor),
      location,
      assessments: assessments.map((row) => ({
        id: row.id,
        assetId: row.asset_id,
        name: row.name,
        category: row.category,
        status: row.asset_status,
        year: row.assessment_year,
        quarter: row.assessment_quarter,
        poDate: row.po_date,
        price: row.price,
      })),
      software: software.map((row) => ({
        id: row.id,
        name: row.name,
        licenceType: row.licence_type,
        quantity: row.licence_quantity,
        status: row.software_status,
        expiryDate: row.expiry_date,
        purchasedDate: row.purchased_date,
      })),
      documents: documents.map((row) => ({
        id: row.id,
        fileName: row.file_name,
        createdAt: row.created_at,
        rows: row.rows,
      })),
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

    const body = req.body
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return res.status(422).json({ error: 'Vendor update must be a JSON object' })
    }

    const errors = validateVendor(body, { partial: true })
    if (Object.keys(errors).length) return res.status(422).json({ error: 'Please correct the highlighted fields', fields: errors })

    const nextName = body.name !== undefined ? text(body.name, 160) : existing.name
    const nextCity = body.city !== undefined ? text(body.city, 100) : existing.city
    if (!nextName) return res.status(422).json({ error: 'Vendor name is required' })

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
        body.state !== undefined ? text(body.state, 100) || '' : existing.state,
        body.country !== undefined ? text(body.country, 100) : existing.country,
        body.address !== undefined ? text(body.address, 500) : existing.address,
        body.contactPerson !== undefined ? text(body.contactPerson, 160) : existing.contact_person,
        body.email !== undefined ? text(body.email, 200) : existing.email,
        body.phone !== undefined ? text(body.phone, 60) : existing.phone,
        body.category !== undefined ? text(body.category, 80) : existing.category,
        body.notes !== undefined ? text(body.notes, 1000) : existing.notes,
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
      const found = await scoped.query(`SELECT * FROM vendors WHERE id IN (${placeholders})`, ids)
      if (!found.length) return { deleted: 0, detachedAssessments: 0, detachedSoftware: 0, recycleIds: [] }

      let detachedAssessments = 0
      let detachedSoftware = 0
      const recycleIds = []
      for (const vendor of found) {
        const assessments = await scoped.query('SELECT id FROM assessments WHERE vendor_id = ?', [vendor.id])
        const software = await scoped.query('SELECT id FROM software_assets WHERE vendor_id = ?', [vendor.id])
        // The links are cleared while the vendor is recycled, but their ids are
        // stored with the snapshot so a restore can put them back exactly.
        await scoped.query('UPDATE assessments SET vendor_id = NULL WHERE vendor_id = ?', [vendor.id])
        await scoped.query('UPDATE software_assets SET vendor_id = NULL WHERE vendor_id = ?', [vendor.id])
        recycleIds.push(
          await recordDeletion(scoped, 'vendors', vendor, req.user, {
            assessmentIds: assessments.map((row) => row.id),
            softwareIds: software.map((row) => row.id),
          }),
        )
        await scoped.query('DELETE FROM vendors WHERE id = ?', [vendor.id])
        detachedAssessments += assessments.length
        detachedSoftware += software.length
      }

      return { deleted: found.length, detachedAssessments, detachedSoftware, recycleIds }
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
    const { buffer, location, vendor: enriched } = await loadVendorPdfBundle(vendor)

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
    const existing = await one('SELECT * FROM vendors WHERE id = ?', [req.params.id])
    if (!existing) throw new HttpError(404, 'Vendor not found')

    const result = await tx(async (scoped) => {
      const linked = await scoped.query('SELECT id FROM assessments WHERE vendor_id = ?', [existing.id])
      const linkedSoftware = await scoped.query('SELECT id FROM software_assets WHERE vendor_id = ?', [existing.id])
      // Historical records keep their vendor name, but the association is cleared
      // while the vendor is recycled; the ids travel with the snapshot so a
      // restore re-links them instead of leaving them detached.
      await scoped.query('UPDATE assessments SET vendor_id = NULL WHERE vendor_id = ?', [existing.id])
      await scoped.query('UPDATE software_assets SET vendor_id = NULL WHERE vendor_id = ?', [existing.id])
      const recycleId = await recordDeletion(scoped, 'vendors', existing, req.user, {
        assessmentIds: linked.map((row) => row.id),
        softwareIds: linkedSoftware.map((row) => row.id),
      })
      await scoped.query('DELETE FROM vendors WHERE id = ?', [existing.id])
      return {
        detachedAssessments: linked.length,
        detachedSoftware: linkedSoftware.length,
        recycleId,
      }
    })
    res.json({ ok: true, ...result })
  } catch (error) {
    next(error)
  }
})

export default router
