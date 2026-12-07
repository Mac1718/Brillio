import {
  preparePdf,
  pdfMake,
  BRAND,
  INK,
  BODY,
  MUTED,
  LINE,
  SOFT,
  text,
  oneLine,
  formatDate,
  money,
  sectionTitle,
  detailTable,
  heroBand,
  corporateDocument,
} from './pdfTemplate.js'
import { buildPeriodColumns, periodAmount } from '../../src/lib/periods.js'

/**
 * Individual assessment and software-licence PDFs.
 *
 * Rendered server-side through the shared corporate template (supplied Brillio
 * header artwork, company address, sectioned tables, page numbers) so the
 * download always contains the full stored record rather than the visible row.
 */

const documentShell = ({ title, subtitle, docType, recordLabel, meta, content, generated }) =>
  corporateDocument({
    title,
    subtitle,
    subject: docType,
    docType,
    recordLabel,
    generated,
    content: [...(Array.isArray(meta) ? meta : []), ...(Array.isArray(content) ? content : [])],
  })

function assessmentDocument(record) {
  const generated = formatDate(new Date().toISOString())
  const label = record.assetId || record.serial || record.projectId || record.memo || record.name || 'Assessment record'
  const period = [record.assessmentYear, record.assessmentQuarter].filter(Boolean).join(' ') || 'Not classified'
  const periodRows = buildPeriodColumns(record.periods || []).columns.map((column) => [
    column.longLabel,
    money(periodAmount(record.periods || [], column)),
  ])

  return documentShell({
    title: record.name || label,
    subtitle: `ASSET ${label}${record.projectName ? ` · ${record.projectName}` : ''}`,
    docType: 'IT assessment · asset record',
    recordLabel: `${label} — ${record.name || 'Assessment record'}`,
    generated,
    meta: [
      heroBand([
        { label: 'Asset ID', value: text(record.assetId || record.serial) },
        { label: 'Status', value: text(record.assessmentStatus) },
        { label: 'PO period', value: period, note: record.poDate ? `PO date ${record.poDate}` : 'PO date not recorded' },
        { label: 'Record ID', value: String(record.id || '').slice(0, 8).toUpperCase() },
      ]),
      sectionTitle('Record identification'),
      detailTable([
        ['Record name', text(record.name)],
        ['Asset ID', text(record.assetId)],
        ['Serial number', text(record.serial)],
        ['Category', text(record.category)],
        ['Brand', text(record.brand)],
        ['Model', text(record.model)],
        ['Quantity', text(record.quantity)],
        ['Asset status', text(record.assetStatus)],
        ['Source', record.source === 'excel' ? 'Excel import' : 'Manual entry'],
        ['Database record ID', text(record.id)],
      ]),
      sectionTitle('Assignment'),
      detailTable([
        ['Assigned to', text(record.employee)],
        ['Department', text(record.department)],
        ['Location', text(record.location)],
        ['Vendor', text(record.vendorName)],
        ['Vendor city', text(record.vendorCity)],
      ]),
      sectionTitle('Procurement & project'),
      detailTable([
        ['PO number', text(record.po)],
        ['PO date', text(record.poDate)],
        ['PR number', text(record.pr)],
        ['PR date', text(record.prDate)],
        ['Project ID', text(record.projectId)],
        ['Project name', text(record.projectName)],
        ['Cost type', text(record.costType)],
        ['BAU', text(record.bau)],
        ['Memo', text(record.memo)],
      ]),
      sectionTitle('Financials'),
      detailTable([
        ...periodRows,
        ['Total budget FY', money(record.totalBudgetFy)],
        ['Spend FY', money(record.spendFy)],
        ['Savings', money(record.savings)],
      ]),
      {
        margin: [0, 8, 0, 0],
        ...detailTable([
          ['Purchase price', money(record.price)],
          ['Current value', money(record.currentValue)],
          ['Excess', money(record.excess)],
        ]),
      },
      sectionTitle('Warranty & specification'),
      detailTable([
        ['Warranty start', text(record.warrantyStart)],
        ['Warranty end', text(record.warrantyEnd)],
        ['Processor', text(record.processor)],
        ['RAM', text(record.ram)],
        ['Storage', text(record.storage)],
        ['Storage type', text(record.storageType)],
        ['Operating system', text(record.os)],
      ]),
      {
        unbreakable: true,
        stack: [
          sectionTitle('Notes & remarks'),
          { text: text(record.notes, 'No notes recorded for this asset.'), fontSize: 9, color: BODY, lineHeight: 1.4 },
          { text: text(record.remarks, 'No remarks recorded for this asset.'), fontSize: 9, color: BODY, lineHeight: 1.4, margin: [0, 6, 0, 0] },
        ],
      },
      sectionTitle('Record metadata'),
      detailTable([
        ['Reporting period', period],
        ['Assessment status', text(record.assessmentStatus)],
        ['Created', formatDate(record.createdAt)],
        ['Last updated', formatDate(record.updatedAt)],
        ['Exported', generated],
      ]),
    ],
  })
}

function softwareDocument(record) {
  const generated = formatDate(new Date().toISOString())
  const expiry = formatDate(record.expiryDate).split(',')[0]

  return documentShell({
    title: record.name || 'Software record',
    subtitle: `SOFTWARE LICENCE${record.licenceType ? ` · ${record.licenceType}` : ''}`,
    docType: 'SAM · software licence',
    recordLabel: record.name || 'Software record',
    generated,
    meta: [
      heroBand([
        { label: 'Status', value: text(record.softwareStatus) },
        { label: 'Expiry date', value: expiry, note: record.daysRemaining != null ? `${record.daysRemaining} days remaining` : 'No expiry recorded' },
        { label: 'Vendor', value: text(record.vendorName) },
        { label: 'Record ID', value: String(record.id || '').slice(0, 8).toUpperCase() },
      ]),
      sectionTitle('Licence details'),
      detailTable([
        ['Software name', text(record.name)],
        ['Licence type', text(record.licenceType)],
        ['Licence quantity', text(record.licenceQuantity)],
        ['Software status', text(record.softwareStatus)],
        ['Expiry state', text(record.expiryState)],
        ['Database record ID', text(record.id)],
      ]),
      sectionTitle('Vendor & procurement'),
      detailTable([
        ['Software vendor', text(record.vendorName)],
        ['Purchased date', text(record.purchasedDate)],
        ['Expiry date', text(record.expiryDate)],
        ['Days remaining', record.daysRemaining != null ? String(record.daysRemaining) : 'Not calculated'],
      ]),
      {
        unbreakable: true,
        stack: [
          sectionTitle('Notes'),
          { text: text(record.remarks, 'No remarks recorded for this licence.'), fontSize: 9, color: BODY, lineHeight: 1.4 },
        ],
      },
      ...(record.customColumns?.length
        ? [
            sectionTitle('Custom columns'),
            detailTable(
              record.customColumns.map((column) => [
                column.label,
                column.value == null || String(column.value).trim() === '' ? '-' : String(column.value),
              ]),
            ),
          ]
        : []),
      sectionTitle('Record metadata'),
      detailTable([
        ['Source', record.source === 'excel' ? 'Excel import' : 'Manual entry'],
        ['Created', formatDate(record.createdAt)],
        ['Last updated', formatDate(record.updatedAt)],
        ['Exported', generated],
      ]),
    ],
  })
}

export async function renderAssessmentPdf(record) {
  preparePdf()
  return pdfMake.createPdf(assessmentDocument(record)).getBuffer()
}

function budgetFieldsTable(fields) {
  const body = [
    [
      { text: 'Field', bold: true, color: '#ffffff', fillColor: BRAND, margin: [8, 6, 8, 6] },
      { text: 'Value', bold: true, color: '#ffffff', fillColor: BRAND, margin: [8, 6, 8, 6] },
    ],
    ...fields.map(({ label, value }, index) => [
      { text: label, bold: true, color: MUTED, fillColor: index % 2 ? '#ffffff' : SOFT, margin: [8, 5, 8, 5] },
      { text: value == null ? '' : String(value), color: BODY, fillColor: index % 2 ? '#ffffff' : SOFT, margin: [8, 5, 8, 5] },
    ]),
  ]
  return {
    table: { headerRows: 1, widths: ['28%', '72%'], body },
    layout: {
      hLineWidth: () => 0.5,
      vLineWidth: () => 0.5,
      hLineColor: () => LINE,
      vLineColor: () => LINE,
      paddingLeft: () => 0,
      paddingRight: () => 0,
      paddingTop: () => 0,
      paddingBottom: () => 0,
    },
  }
}

export async function renderBudgetRecordPdf(fields) {
  preparePdf()
  const document = {
    pageSize: 'A4',
    pageOrientation: 'landscape',
    pageMargins: [32, 32, 32, 32],
    defaultStyle: { font: 'Roboto', fontSize: 9, color: BODY },
    content: [
      { text: 'Budget Record', fontSize: 19, bold: true, color: INK, margin: [0, 0, 0, 5] },
      { text: 'Application Budget · Individual record export', fontSize: 9, color: MUTED, margin: [0, 0, 0, 14] },
      budgetFieldsTable(fields),
    ],
  }
  return pdfMake.createPdf(document).getBuffer()
}

/**
 * The Budget register as a printable sheet.
 *
 * A4 landscape cannot hold 25+ columns legibly, and a single table would shrink
 * or overlap them. The columns are therefore split into groups that fit the
 * page: each group is its own table with a real header row, and pdfmake repeats
 * that header whenever a group runs onto another page. The Project ID column is
 * repeated in each later group so a row stays identifiable, and every column of
 * the sheet is written exactly once — no column is ever dropped.
 */
const BUDGET_PDF_COLUMNS_PER_GROUP = 6

const budgetHeaderCell = {
  fontSize: 6.6,
  bold: true,
  color: '#ffffff',
  fillColor: INK,
  margin: [3, 3.4, 3, 3.4],
  lineHeight: 1.1,
}

const budgetBodyCell = {
  fontSize: 6.6,
  color: BODY,
  margin: [3, 3, 3, 3],
  lineHeight: 1.12,
}

export async function renderBudgetSheetPdf({ columns, rows, title = 'Budget Data', subtitle = 'Application Budget · Exported records' }) {
  preparePdf()
  if (!columns.length) throw new Error('There are no Budget columns to export')

  const keyIndex = columns.findIndex((column) => /^project id$/i.test(String(column.label).trim()))
  const groups = []
  for (let start = 0; start < columns.length; start += BUDGET_PDF_COLUMNS_PER_GROUP) {
    groups.push({
      start,
      indexes: columns.map((_, index) => index).slice(start, start + BUDGET_PDF_COLUMNS_PER_GROUP),
    })
  }

  const cellText = (value) => (value == null || String(value).trim() === '' ? '—' : String(value))

  const content = [
    { text: title, fontSize: 18, bold: true, color: INK, margin: [0, 0, 0, 4] },
    { text: subtitle, fontSize: 8.5, color: MUTED, margin: [0, 0, 0, 10] },
  ]

  groups.forEach((group, groupIndex) => {
    const pinned = groupIndex > 0 && keyIndex >= 0 && !group.indexes.includes(keyIndex) ? [keyIndex] : []
    const shown = [...pinned, ...group.indexes]
    const body = [
      [
        { text: '#', ...budgetHeaderCell, alignment: 'right' },
        ...shown.map((index) => ({ text: String(columns[index].label), ...budgetHeaderCell })),
      ],
      ...rows.map((row, rowIndex) => [
        { text: String(rowIndex + 1), ...budgetBodyCell, color: MUTED, alignment: 'right' },
        ...shown.map((index) => ({ text: cellText(row[index]), ...budgetBodyCell })),
      ]),
    ]
    const from = group.start + 1
    const to = group.start + group.indexes.length
    content.push({
      ...(groupIndex ? { pageBreak: 'before' } : {}),
      stack: [
        {
          text: groups.length > 1
            ? `Columns ${from}–${to} of ${columns.length}${pinned.length ? ` · ${columns[keyIndex].label} repeated` : ''}`
            : `${rows.length} record${rows.length === 1 ? '' : 's'}`,
          fontSize: 7.4,
          color: MUTED,
          margin: [0, 4, 0, 5],
        },
        {
          table: {
            headerRows: 1,
            widths: ['auto', ...shown.map(() => '*')],
            body,
          },
          layout: {
            hLineWidth: (rowIndex, node) => (rowIndex === 0 || rowIndex === 1 || rowIndex === node.table.body.length ? 0.5 : 0.2),
            vLineWidth: () => 0.2,
            hLineColor: () => LINE,
            vLineColor: () => LINE,
            paddingLeft: () => 0,
            paddingRight: () => 0,
            paddingTop: () => 0,
            paddingBottom: () => 0,
          },
        },
      ],
    })
  })

  const document = {
    pageSize: 'A4',
    pageOrientation: 'landscape',
    pageMargins: [24, 30, 24, 36],
    defaultStyle: { font: 'Roboto', fontSize: 6.6, color: BODY },
    info: { title: `${title} — Application Budget`, author: 'Brillio', subject: 'Budget export', creator: 'Brillio IT Assessment' },
    footer: (currentPage, pageCount) => ({
      margin: [24, 10, 24, 0],
      columns: [
        { text: 'Brillio · Application Budget', fontSize: 7, color: MUTED },
        { text: `Page ${currentPage} of ${pageCount}`, fontSize: 7, color: MUTED, alignment: 'right' },
      ],
    }),
    content,
  }
  return pdfMake.createPdf(document).getBuffer()
}

export async function renderSoftwarePdf(record) {
  preparePdf()
  return pdfMake.createPdf(softwareDocument(record)).getBuffer()
}

export async function renderSoftwareRecordsPdf(headers, rows) {
  preparePdf()
  const body = [
    headers.map((header) => ({
      text: String(header),
      bold: true,
      color: '#ffffff',
      fillColor: BRAND,
      fontSize: 8,
      margin: [5, 6, 5, 6],
    })),
    ...rows.map((row, rowIndex) =>
      headers.map((_, columnIndex) => ({
        text: row[columnIndex] == null ? '' : String(row[columnIndex]),
        color: BODY,
        fillColor: rowIndex % 2 ? '#ffffff' : SOFT,
        fontSize: 7,
        margin: [5, 5, 5, 5],
      })),
    ),
  ]
  const document = {
    pageSize: 'A4',
    pageOrientation: 'landscape',
    pageMargins: [24, 28, 24, 28],
    defaultStyle: { font: 'Roboto', fontSize: 7, color: BODY },
    content: [
      { text: 'SAM Software Records', fontSize: 17, bold: true, color: INK, margin: [0, 0, 0, 5] },
      { text: 'Software Asset Management · Exported records', fontSize: 8, color: MUTED, margin: [0, 0, 0, 12] },
      {
        table: {
          headerRows: 1,
          widths: headers.map(() => '*'),
          body,
        },
        layout: {
          hLineWidth: () => 0.5,
          vLineWidth: () => 0.5,
          hLineColor: () => LINE,
          vLineColor: () => LINE,
          paddingLeft: () => 0,
          paddingRight: () => 0,
          paddingTop: () => 0,
          paddingBottom: () => 0,
        },
      },
    ],
  }
  return pdfMake.createPdf(document).getBuffer()
}

export const safeName = (value, fallback = 'Record') => {
  const cleaned = String(value || '')
    .normalize('NFC')
    .replace(/[\u0000-\u001f<>:"/\\|?*]+/g, '')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
  return (cleaned || fallback).slice(0, 90)
}

export function assessmentFilename(record) {
  const key = record.assetId || record.serial || record.projectId || record.id.slice(0, 8)
  return `Asset_${safeName(key, 'Record')}.pdf`
}

export function softwareFilename(record) {
  return `Software_${safeName(record.name, 'Record')}.pdf`
}
