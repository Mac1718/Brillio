import { one, query } from '../db.js'
import { resolveLocation } from './locations.js'
import { renderVendorPdf } from './vendorPdf.js'

/**
 * Everything the vendor PDF needs, loaded in one place so the individual
 * download and the bulk ZIP always render the same document.
 */
export async function loadVendorPdfBundle(vendor) {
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

  return { buffer, location, vendor: enriched }
}
