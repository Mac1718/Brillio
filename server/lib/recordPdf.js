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
  cell,
  sectionTitle,
  detailTable,
  dataTable,
  heroBand,
  corporateDocument,
} from './pdfTemplate.js'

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
      dataTable(
        [
          { label: 'Q1', width: '14%' },
          { label: 'Q2', width: '14%' },
          { label: 'Q3', width: '14%' },
          { label: 'Q4', width: '14%' },
          { label: 'Total budget', width: '16%' },
          { label: 'Spend', width: '14%' },
          { label: 'Savings', width: '14%' },
        ],
        [
          [
            cell(money(record.costQ1)),
            cell(money(record.costQ2)),
            cell(money(record.costQ3)),
            cell(money(record.costQ4)),
            cell(money(record.totalBudgetFy)),
            cell(money(record.spendFy)),
            cell(money(record.savings)),
          ],
        ],
      ),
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

export async function renderSoftwarePdf(record) {
  preparePdf()
  return pdfMake.createPdf(softwareDocument(record)).getBuffer()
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
