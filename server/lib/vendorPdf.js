import { createRequire } from 'node:module'

/**
 * Individual vendor record PDF.
 *
 * Rendered server-side with pdfmake so the download contains the complete
 * record (not just what the current table shows), works for every vendor, and
 * keeps the private data inside the authenticated API. Roboto is embedded by
 * pdfmake, which covers accented Latin, Greek and Cyrillic addresses without
 * replacing characters.
 */
const require = createRequire(import.meta.url)
const pdfMake = require('pdfmake')

let fontsReady = false
function fonts() {
  if (!fontsReady) {
    pdfMake.addFonts(require('pdfmake/fonts/Roboto.js'))
    pdfMake.setLocalAccessPolicy((file) => /pdfmake[\\/]fonts[\\/]Roboto/.test(file))
    // The document never embeds remote resources.
    pdfMake.setUrlAccessPolicy(() => false)
    fontsReady = true
  }
}

const BRAND = '#0c7f36'
const INK = '#0b100c'
const BODY = '#1f2a22'
const MUTED = '#6b776d'
const LINE = '#dfe6dd'
const SOFT = '#f4f8f3'

const text = (value, fallback = 'Not recorded') => {
  if (value === null || value === undefined) return fallback
  const cleaned = String(value).replace(/\r\n/g, '\n').trim()
  return cleaned || fallback
}

const oneLine = (value, fallback = 'Not recorded') => text(value, fallback).replace(/\s*\n\s*/g, ', ')

const formatDate = (value) => {
  if (!value) return 'Not recorded'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  return date.toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
    timeZoneName: 'short',
  })
}

const sectionTitle = (label) => ({
  margin: [0, 11, 0, 5],
  stack: [
    { text: label.toUpperCase(), fontSize: 8, bold: true, color: BRAND, characterSpacing: 1.1 },
    { canvas: [{ type: 'line', x1: 0, y1: 3, x2: 515, y2: 3, lineWidth: 0.7, lineColor: LINE }] },
  ],
})

const detailTable = (rows) => ({
  table: {
    widths: [140, '*'],
    body: rows.map(([label, value]) => [
      { text: label, fontSize: 8.5, color: MUTED, fillColor: SOFT, margin: [7, 3.6, 7, 3.6] },
      { text: value, fontSize: 9, color: BODY, margin: [9, 3.6, 8, 3.6] },
    ]),
  },
  layout: {
    hLineWidth: () => 0.5,
    vLineWidth: () => 0,
    hLineColor: () => LINE,
    paddingLeft: () => 0,
    paddingRight: () => 0,
    paddingTop: () => 0,
    paddingBottom: () => 0,
  },
  dontBreakRows: true,
})

const dataTable = (headers, rows) => {
  if (!rows.length) return { text: 'None recorded', fontSize: 8.5, color: MUTED, italics: true }
  return {
    table: {
      headerRows: 1,
      widths: headers.map((header) => header.width),
      body: [
        headers.map((header) => ({
          text: header.label,
          fontSize: 7.6,
          bold: true,
          color: '#ffffff',
          fillColor: INK,
          margin: [6, 5, 6, 5],
        })),
        ...rows,
      ],
    },
    layout: {
      hLineWidth: (index, node) => (index === 0 || index === 1 || index === node.table.body.length ? 0.5 : 0.25),
      vLineWidth: () => 0,
      hLineColor: () => LINE,
      fillColor: (rowIndex) => (rowIndex === 0 ? null : rowIndex % 2 === 0 ? SOFT : null),
      paddingLeft: () => 4,
      paddingRight: () => 4,
      paddingTop: () => 4,
      paddingBottom: () => 4,
    },
  }
}

const cell = (value, options = {}) => ({
  text: oneLine(value, '—'),
  fontSize: 8,
  color: BODY,
  ...options,
})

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

  return {
    pageSize: 'A4',
    pageMargins: [40, 74, 40, 56],
    info: {
      title: `${vendor.name} — Vendor Record`,
      author: 'Brillio',
      subject: 'Vendor master record',
      creator: 'Brillio IT Assessment',
    },
    defaultStyle: { font: 'Roboto', fontSize: 9, color: BODY, lineHeight: 1.3 },
    header: (currentPage) => ({
      margin: [40, 22, 40, 0],
      stack: [
        {
          columns: [
            {
              width: '*',
              stack: [
                { text: 'BRILLIO', fontSize: 15, bold: true, color: INK, characterSpacing: 2.4 },
                { text: 'IT ASSESSMENT · VENDOR MASTER', fontSize: 7, color: MUTED, characterSpacing: 1.4, margin: [0, 1, 0, 0] },
              ],
            },
            {
              width: 'auto',
              stack: [
                { text: 'VENDOR RECORD', fontSize: 8, bold: true, color: BRAND, alignment: 'right', characterSpacing: 1 },
                { text: `Generated ${generated}`, fontSize: 7.5, color: MUTED, alignment: 'right', margin: [0, 2, 0, 0] },
              ],
            },
          ],
        },
        { canvas: [{ type: 'line', x1: 0, y1: 10, x2: 515, y2: 10, lineWidth: 1, lineColor: LINE }] },
        ...(currentPage > 1
          ? [{ text: text(vendor.name), fontSize: 8, color: MUTED, margin: [0, 6, 0, 0] }]
          : []),
      ],
    }),
    footer: (currentPage, pageCount) => ({
      margin: [40, 14, 40, 0],
      stack: [
        { canvas: [{ type: 'line', x1: 0, y1: 0, x2: 515, y2: 0, lineWidth: 0.7, lineColor: LINE }] },
        {
          margin: [0, 6, 0, 0],
          columns: [
            { text: 'Confidential — Brillio internal vendor record', fontSize: 7, color: MUTED },
            { text: `Page ${currentPage} of ${pageCount}`, fontSize: 7.5, color: MUTED, alignment: 'right' },
          ],
        },
      ],
    }),
    content: [
      { text: text(vendor.name), fontSize: 21, bold: true, color: INK, lineHeight: 1.15 },
      {
        text: text(vendor.category, 'Vendor'),
        fontSize: 9,
        color: BRAND,
        bold: true,
        margin: [0, 5, 0, 14],
      },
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

      {
        margin: [0, 14, 0, 0],
        table: {
          widths: ['*'],
          body: [
            [
              {
                text: 'This document contains vendor master data held by Brillio. Share it only with people authorised to view vendor records.',
                fontSize: 7.6,
                color: MUTED,
                fillColor: SOFT,
                margin: [10, 7, 10, 7],
              },
            ],
          ],
        },
        layout: 'noBorders',
      },
    ].filter(Boolean),
  }
}

/** Build the PDF buffer for one vendor record. */
export async function renderVendorPdf(vendor, location, assessments, software, documents) {
  fonts()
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
