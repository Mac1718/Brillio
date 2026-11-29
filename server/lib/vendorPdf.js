import {
  preparePdf,
  pdfMake,
  BRAND,
  INK,
  BODY,
  MUTED,
  SOFT,
  text,
  oneLine,
  formatDate,
  cell,
  sectionTitle,
  detailTable,
  dataTable,
  corporateDocument,
} from './pdfTemplate.js'

/**
 * Individual vendor record PDF.
 *
 * Built through the shared corporate template so the vendor download matches
 * every other exported record exactly, and keeps the private data inside the
 * authenticated API.
 */

function buildDocument(vendor, location, assessments, software, documents) {
  const generated = formatDate(new Date().toISOString())
  const country = location?.country || vendor.country || 'Not recorded'
  const city = vendor.city || location?.city || ''
  const region = vendor.state || location?.state || ''
  const place = [city, region, country].filter(Boolean).join(', ') || 'Not recorded'

  const contactBlock = {
    width: '*',
    stack: [
      { text: 'PRIMARY CONTACT', fontSize: 7.5, bold: true, color: MUTED, characterSpacing: 0.9 },
      { text: text(vendor.contactPerson, 'No contact person recorded'), fontSize: 10, bold: true, margin: [0, 4, 0, 2] },
      { text: text(vendor.email, 'No email recorded'), fontSize: 8.5, color: BODY },
      { text: text(vendor.phone, 'No phone recorded'), fontSize: 8.5, color: BODY, margin: [0, 1, 0, 0] },
    ],
  }

  const locationBlock = {
    width: '*',
    stack: [
      { text: 'LOCATION', fontSize: 7.5, bold: true, color: MUTED, characterSpacing: 0.9 },
      { text: place, fontSize: 10, bold: true, margin: [0, 4, 0, 2] },
      { text: text(vendor.address, 'No street address recorded'), fontSize: 8.5, color: BODY },
      {
        text:
          location && Number.isFinite(location.latitude)
            ? `${Number(location.latitude).toFixed(4)}, ${Number(location.longitude).toFixed(4)}`
            : 'Coordinates not resolved',
        fontSize: 7.8,
        color: MUTED,
        margin: [0, 2, 0, 0],
      },
    ],
  }

  const details = detailTable([
    ['Vendor record ID', text(vendor.id)],
    ['Vendor / company', text(vendor.name)],
    ['Category', text(vendor.category)],
    ['Contact person', text(vendor.contactPerson)],
    ['Email', text(vendor.email)],
    ['Phone', text(vendor.phone)],
    ['Address', text(vendor.address)],
    ['City', text(city)],
    ['State / region', text(region)],
    ['Country', text(country)],
    ['Map coordinates', location && Number.isFinite(location.latitude) ? `${Number(location.latitude).toFixed(5)}, ${Number(location.longitude).toFixed(5)}` : 'Not resolved'],
    ['Assessments linked', String(assessments.total)],
    ['Software assets linked', String(software.total)],
    ['Vendor record created', formatDate(vendor.createdAt)],
    ['Last updated', formatDate(vendor.updatedAt)],
  ])

  const assessmentRows = assessments.items.map((row) => [
    cell(row.asset_id || row.name),
    cell(row.category),
    cell(row.assessment_status),
    cell(row.assessment_year ? `${row.assessment_year} ${row.assessment_quarter || ''}`.trim() : ''),
    cell(row.assessment_date ? formatDate(row.assessment_date).split(',')[0] : ''),
  ])

  const softwareRows = software.items.map((row) => [
    cell(row.name),
    cell(row.licence_type),
    cell(row.software_status),
    cell(row.expiry_date ? formatDate(row.expiry_date).split(',')[0] : ''),
  ])

  const documentRows = documents.map((row) => [
    cell(row.file_name),
    cell(formatDate(row.created_at)),
    cell(row.rows ? `${row.rows} rows` : ''),
  ])

  return corporateDocument({
    title: text(vendor.name),
    subtitle: text(vendor.category, 'Vendor'),
    subject: 'Vendor master record',
    docType: 'Vendor record',
    recordLabel: text(vendor.name),
    generated,
    disclaimer:
      'This document contains vendor master data held by Brillio. Share it only with people authorised to view vendor records.',
    content: [
      {
        table: { widths: ['*', 20, '*'], body: [[contactBlock, { text: '' }, locationBlock]] },
        layout: 'noBorders',
        fillColor: SOFT,
        margin: [0, 0, 0, 4],
      },

      sectionTitle('Company & contact details'),
      details,

      sectionTitle(`Linked assessments${assessments.total ? ` · ${assessments.total}` : ''}`),
      assessments.total > assessments.items.length
        ? {
            text: `Showing the ${assessments.items.length} most recent of ${assessments.total} assessments linked to this vendor.`,
            fontSize: 7.8,
            color: MUTED,
            margin: [0, 0, 0, 5],
          }
        : null,
      dataTable(
        [
          { label: 'Asset', width: '*' },
          { label: 'Category', width: '22%' },
          { label: 'Status', width: '17%' },
          { label: 'Period', width: '15%' },
          { label: 'Assessed', width: '17%' },
        ],
        assessmentRows,
      ),

      sectionTitle(`Software & licences${software.total ? ` · ${software.total}` : ''}`),
      dataTable(
        [
          { label: 'Software', width: '*' },
          { label: 'Licence', width: '25%' },
          { label: 'Status', width: '25%' },
          { label: 'Expiry', width: '18%' },
        ],
        softwareRows,
      ),

      sectionTitle('Documents & attachments'),
      documents.length
        ? dataTable(
            [
              { label: 'Uploaded document', width: '*' },
              { label: 'Imported', width: '30%' },
              { label: 'Rows', width: '15%' },
            ],
            documentRows,
          )
        : { text: 'No source documents are attached to this vendor record.', fontSize: 8.5, color: MUTED, italics: true },

      {
        // Heading and notes stay together, so a short record never leaves an
        // empty heading at the bottom of a page.
        unbreakable: true,
        stack: [
          sectionTitle('Notes'),
          {
            text: text(vendor.notes, 'No notes recorded for this vendor.'),
            fontSize: 9,
            color: BODY,
            lineHeight: 1.4,
          },
        ],
      },

    ].filter(Boolean),
  })
}

/** Build the PDF buffer for one vendor record. */
export async function renderVendorPdf(vendor, location, assessments, software, documents) {
  preparePdf()
  const document = buildDocument(vendor, location, assessments, software, documents)
  const pdf = pdfMake.createPdf(document)
  return pdf.getBuffer()
}

/** Filesystem-safe VendorName_Country.pdf plus an ASCII fallback. */
export function vendorPdfFilename(vendor) {
  const clean = (value) =>
    String(value || '')
      .normalize('NFC')
      .replace(/[\u0000-\u001f<>:"/\\|?*]+/g, '')
      .replace(/\s+/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_|_$/g, '')
  const country = clean(vendor.country) || 'Global'
  const name = clean(vendor.name) || 'Vendor'
  const namePart = name.length > 90 ? name.slice(0, 90) : name
  const countryPart = country.length > 40 ? country.slice(0, 40) : country
  const unicode = `${namePart}_${countryPart}.pdf`
  const ascii = unicode
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7e]/g, '')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
  return { unicode, ascii: ascii.endsWith('.pdf') ? ascii : `${namePart || 'Vendor'}_Global.pdf` }
}
