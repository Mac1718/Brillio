import { ASSET_FIELDS, normalizeHeader } from './fields.js'

/**
 * The Budget Sheet's canonical columns, in the approved order.
 *
 * `fieldKey` is the catalogue key used to map an uploaded header onto a column.
 * `recordKey` is the assessment field the column reads from and writes to; a
 * column without one exists only in an imported workbook and is never invented
 * for a row the user creates.
 */
export const BUDGET_SHEET_COLUMNS = [
  { key: 'department', label: 'Department', fieldKey: 'department', recordKey: 'department', aliases: ['Department'], type: 'text', width: 140 },
  { key: 'costType', label: 'Cost Type', fieldKey: 'costType', recordKey: 'costType', aliases: ['Cost Type'], type: 'text', width: 120 },
  { key: 'projectId', label: 'Project ID', fieldKey: 'projectId', recordKey: 'projectId', aliases: ['Project ID'], type: 'text', width: 130 },
  { key: 'projectName', label: 'Project Name', fieldKey: 'projectName', recordKey: 'projectName', aliases: ['Proj Name', 'Project Name'], type: 'text', width: 190 },
  { key: 'category', label: 'Category', fieldKey: 'category', recordKey: 'category', aliases: ['Category'], type: 'text', width: 130 },
  { key: 'memoDescription', label: 'Memo Header / Description', fieldKeys: ['memo', 'description'], fieldKey: 'memo', recordKey: 'memo', aliases: ['Memo Header / Description', 'Memo Header/Description', 'Memo/Description', 'Memo Header', 'Memo', 'Description', 'Item Description'], type: 'text', width: 240 },
  { key: 'bau', label: 'BAU', fieldKey: 'bau', recordKey: 'bau', aliases: ['BAU'], type: 'text', width: 80 },
  { key: 'vendorName', label: 'Vendor Name', fieldKey: 'supplier', recordKey: 'vendorName', aliases: ['Vendor Name', 'Vendor Name / Role', 'Supplier', 'Vendor'], type: 'text', width: 170 },
  { key: 'location', label: 'Location', fieldKey: 'location', recordKey: 'location', aliases: ['Location', 'City', 'Site', 'Office', 'Building', 'Floor', 'Branch'], type: 'text', width: 170 },
  { key: 'remarks', label: 'Remarks', fieldKey: 'remarks', recordKey: 'remarks', aliases: ['Remarks'], type: 'text', width: 210 },
  { key: 'costQ1', label: 'Cost - Q1', aliases: ['Cost - Q1', 'Cost Q1'], type: 'currency', width: 140, quarter: 'Q1' },
  { key: 'costQ2', label: 'Cost - Q2', aliases: ['Cost - Q2', 'Cost Q2'], type: 'currency', width: 140, quarter: 'Q2' },
  { key: 'costQ3', label: 'Cost - Q3', aliases: ['Cost - Q3', 'Cost Q3'], type: 'currency', width: 140, quarter: 'Q3' },
  { key: 'costQ4', label: 'Cost - Q4', aliases: ['Cost - Q4', 'Cost Q4'], type: 'currency', width: 140, quarter: 'Q4' },
  { key: 'totalQ1Q4', label: 'Total of Q1-Q4', aliases: ['Total of Q1-Q4'], type: 'currency', width: 160 },
  { key: 'totalBudgetFy', label: 'Total Budget FY', fieldKey: 'totalBudgetFy', recordKey: 'totalBudgetFy', aliases: ['Total Budget FY'], type: 'currency', width: 160 },
  { key: 'spendFy', label: 'Spend FY', fieldKey: 'spendFy', recordKey: 'spendFy', aliases: ['Spend FY', 'Spend'], type: 'currency', width: 130 },
  { key: 'savings', label: 'Savings', fieldKey: 'savings', recordKey: 'savings', aliases: ['Savings'], type: 'currency', width: 130 },
  { key: 'budgetSpendDifference', label: 'Difference of Total Budget vs Spend', aliases: ['Difference of Total Budget vs Spend'], type: 'currency', width: 240 },
  { key: 'excess', label: 'Excess', fieldKey: 'excess', recordKey: 'excess', aliases: ['Excess'], type: 'currency', width: 130 },
  { key: 'budgetSpendExcess', label: 'Excess of Total Budget vs Spend', aliases: ['Excess of Total Budget vs Spend'], type: 'currency', width: 240 },
  { key: 'po', label: 'PO #', fieldKey: 'po', recordKey: 'po', aliases: ['PO #', 'PO', 'PO No', 'PO Number'], type: 'text', width: 120 },
  { key: 'poDate', label: 'PO Date', fieldKey: 'poDate', recordKey: 'poDate', aliases: ['PO Date'], type: 'date', width: 130 },
  { key: 'pr', label: 'PR #', fieldKey: 'pr', recordKey: 'pr', aliases: ['PR #', 'PR', 'PR No', 'PR Number'], type: 'text', width: 120 },
  { key: 'prDate', label: 'PR Date', fieldKey: 'prDate', recordKey: 'prDate', aliases: ['PR Date'], type: 'date', width: 130 },
]

/** Labels a custom column may not reuse: they already own a sheet heading. */
export const BUDGET_RESERVED_LABELS = new Set(BUDGET_SHEET_COLUMNS.map((column) => normalizeHeader(column.label)))

const fieldKeyByHeader = new Map()
ASSET_FIELDS.forEach((field) => {
  fieldKeyByHeader.set(normalizeHeader(field.label), field.key)
  field.synonyms.forEach((alias) => fieldKeyByHeader.set(normalizeHeader(alias), field.key))
})

const BUDGET_FIELD_KEYS = new Set(BUDGET_SHEET_COLUMNS.flatMap((column) => column.fieldKeys || [column.fieldKey]).filter(Boolean))

/**
 * True when an uploaded heading already feeds a standard Budget column, even
 * under another name ("Business Unit" is the Department, "Supplier" the Vendor
 * Name). Such a heading is not shown or exported a second time.
 */
export function mapsToBudgetField(label) {
  const key = fieldKeyByHeader.get(normalizeHeader(label))
  return Boolean(key && BUDGET_FIELD_KEYS.has(key))
}

export function resolveBudgetSourceColumn(sourceColumns, budgetColumn) {
  const aliases = budgetColumn.aliases.map(normalizeHeader)
  for (const alias of aliases) {
    const match = sourceColumns.find((column) => normalizeHeader(column.label) === alias)
    if (match) return match
  }
  if (budgetColumn.fieldKey) {
    return sourceColumns.find((column) => fieldKeyByHeader.get(normalizeHeader(column.label)) === budgetColumn.fieldKey)
  }
  return undefined
}
