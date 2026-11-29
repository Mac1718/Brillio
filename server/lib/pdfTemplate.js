import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Central corporate PDF template.
 *
 * Every downloadable PDF in the application — assessment, software licence and
 * vendor record, whether downloaded on its own or inside a bulk ZIP — is built
 * from this module so the supplied Brillio header artwork, the company address,
 * typography, tables, header/footer and page numbering stay identical.
 */
const require = createRequire(import.meta.url)
export const pdfMake = require('pdfmake')

const here = path.dirname(fileURLToPath(import.meta.url))

let prepared = false
export function preparePdf() {
  if (prepared) return pdfMake
  pdfMake.addFonts(require('pdfmake/fonts/Roboto.js'))
  pdfMake.setLocalAccessPolicy((file) => /pdfmake[\\/]fonts[\\/]Roboto/.test(file))
  // The document never embeds remote resources.
  pdfMake.setUrlAccessPolicy(() => false)
  prepared = true
  return pdfMake
}

export const BRAND = '#0c7f36'
export const INK = '#0b100c'
export const BODY = '#1f2a22'
export const MUTED = '#6b776d'
export const LINE = '#dfe6dd'
export const SOFT = '#f4f8f3'

export const COMPANY_ADDRESS = '4th Floor of Bren Optimus No 8/2, Dr.M.H Marigowda Road, Bangalore – 560029'
export const CONTENT_WIDTH = 515
export const PAGE_MARGINS = [40, 206, 40, 62]

let headerImage = null
function headerImageData() {
  if (!headerImage) {
    const bytes = readFileSync(path.join(here, '..', 'assets', 'brillio-header.png'))
    headerImage = `data:image/png;base64,${bytes.toString('base64')}`
  }
  return headerImage
}

export const corporateImages = () => ({ brillioHeader: headerImageData() })

export const text = (value, fallback = 'Not recorded') => {
  if (value === null || value === undefined) return fallback
  const cleaned = String(value).replace(/\r\n/g, '\n').trim()
  return cleaned || fallback
}

export const oneLine = (value, fallback = 'Not recorded') => text(value, fallback).replace(/\s*\n\s*/g, ', ')

export const formatDate = (value) => {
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

export const money = (value) => {
  if (value === null || value === undefined || value === '') return 'Not recorded'
  const number = Number(value)
  if (!Number.isFinite(number)) return String(value)
  return number.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

export const cell = (value, options = {}) => ({ text: oneLine(value, '—'), fontSize: 8, color: BODY, ...options })

export const sectionTitle = (label) => ({
  margin: [0, 12, 0, 5],
  stack: [
    { text: label.toUpperCase(), fontSize: 8, bold: true, color: BRAND, characterSpacing: 1.1 },
    { canvas: [{ type: 'line', x1: 0, y1: 3, x2: CONTENT_WIDTH, y2: 3, lineWidth: 0.7, lineColor: LINE }] },
  ],
})

export const detailTable = (rows) => ({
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

export const dataTable = (headers, rows) => {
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

export const heroBand = (items) => ({
  table: {
    widths: items.map(() => '*'),
    body: [
      items.map((item) => ({
        stack: [
          { text: item.label.toUpperCase(), fontSize: 7, bold: true, color: MUTED, characterSpacing: 0.9 },
          { text: item.value, fontSize: 10.5, bold: true, color: INK, margin: [0, 3, 0, 0] },
          item.note ? { text: item.note, fontSize: 7.8, color: MUTED, margin: [0, 2, 0, 0] } : '',
        ],
        margin: [10, 8, 10, 8],
      })),
    ],
  },
  layout: 'noBorders',
  fillColor: SOFT,
  margin: [0, 0, 0, 6],
})

export const corporateHeader = ({ docType, generated, recordLabel }) => (currentPage) => ({
  margin: [40, 20, 40, 0],
  stack: [
    { image: 'brillioHeader', width: CONTENT_WIDTH },
    {
      margin: [2, 9, 2, 0],
      columns: [
        { width: '*', text: COMPANY_ADDRESS, fontSize: 7.8, color: MUTED, characterSpacing: 0.45, lineHeight: 1.35 },
        {
          width: 'auto',
          margin: [16, 0, 0, 0],
          stack: [
            { text: docType.toUpperCase(), fontSize: 7.2, bold: true, color: BRAND, alignment: 'right', characterSpacing: 1.1 },
            { text: `Generated ${generated}`, fontSize: 7, color: MUTED, alignment: 'right', margin: [0, 2, 0, 0] },
          ],
        },
      ],
    },
    { canvas: [{ type: 'line', x1: 0, y1: 9, x2: CONTENT_WIDTH, y2: 9, lineWidth: 0.8, lineColor: LINE }] },
    ...(currentPage > 1 ? [{ text: recordLabel, fontSize: 7.4, color: MUTED, margin: [2, 7, 0, 0] }] : []),
  ],
})

export const corporateFooter = (note) => (currentPage, pageCount) => ({
  margin: [40, 12, 40, 0],
  stack: [
    { canvas: [{ type: 'line', x1: 0, y1: 0, x2: CONTENT_WIDTH, y2: 0, lineWidth: 0.7, lineColor: LINE }] },
    {
      margin: [0, 6, 0, 0],
      columns: [
        { width: '*', text: 'Brillio · IT Assessment Management', fontSize: 7, color: MUTED, characterSpacing: 0.2 },
        { width: 'auto', text: `Confidential — ${note}`, fontSize: 7, color: MUTED, alignment: 'center', margin: [16, 0, 22, 0] },
        { width: 'auto', text: `Page ${currentPage} of ${pageCount}`, fontSize: 7.4, color: MUTED, alignment: 'right' },
      ],
    },
  ],
})

/**
 * Assemble a complete corporate document definition: supplied header artwork,
 * address, title block, sections, disclaimer, footer and page numbers.
 */
export const corporateDocument = ({
  title,
  subtitle,
  subject,
  docType,
  recordLabel,
  generated,
  content = [],
  disclaimer = 'This document was generated from the Brillio record database. Share it only with people authorised to view this record.',
  footerNote = 'Brillio internal record',
}) => ({
  pageSize: 'A4',
  pageMargins: PAGE_MARGINS,
  info: { title: `${title} — ${docType}`, author: 'Brillio', subject, creator: 'Brillio IT Assessment' },
  defaultStyle: { font: 'Roboto', fontSize: 9, color: BODY, lineHeight: 1.3 },
  images: corporateImages(),
  header: corporateHeader({ docType, generated, recordLabel }),
  footer: corporateFooter(footerNote),
  content: [
    { text: title, fontSize: 21, bold: true, color: INK, lineHeight: 1.15 },
    { text: subtitle, fontSize: 9, color: BRAND, bold: true, margin: [0, 5, 0, 14] },
    ...content,
    {
      margin: [0, 14, 0, 0],
      table: {
        widths: ['*'],
        body: [[{ text: disclaimer, fontSize: 7.6, color: MUTED, fillColor: SOFT, margin: [10, 7, 10, 7] }]],
      },
      layout: 'noBorders',
    },
  ],
})
