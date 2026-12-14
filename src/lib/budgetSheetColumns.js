import { ASSET_FIELDS, normalizeHeader } from './fields.js'

/**
 * The Budget Sheet's approved columns, in the approved order.
 *
 * There are exactly 24: twenty standard fields and the four approved quarterly
 * columns of the FY 2026-27 template (Q1'26 A … Q4'26 F). The generic
 * "Cost Q1…Q4" columns and the two derived difference columns are gone.
 *
 * `fieldKey` is the catalogue key used to map an uploaded header onto a column.
 * `recordKey` is the assessment field the column reads from and writes to.
 * A quarterly column has `quarter`, `valueType` and `year` instead: it reads the
 * stored financial-year period, never the annual allocation.
 */
export const BUDGET_SHEET_COLUMNS = [
  { key: 'department', label: 'Department', fieldKey: 'department', recordKey: 'department', aliases: ['Department'], type: 'text', width: 150 },
  { key: 'costType', label: 'Cost Type', fieldKey: 'costType', recordKey: 'costType', aliases: ['Cost Type'], type: 'text', width: 120 },
  { key: 'projectId', label: 'Project ID', fieldKey: 'projectId', recordKey: 'projectId', aliases: ['Project ID'], type: 'text', width: 130 },
  { key: 'projectName', label: 'Project Name', fieldKey: 'projectName', recordKey: 'projectName', aliases: ['Proj Name', 'Project Name'], type: 'text', width: 190 },
  { key: 'employeeGl', label: 'Employee ID / GL', fieldKey: 'employeeGl', recordKey: 'employeeGl', aliases: ['Employee ID / GL', 'Employee ID/GL', 'Employee ID', 'Employee GL', 'GL'], type: 'text', width: 150 },
  { key: 'category', label: 'Category', fieldKey: 'category', recordKey: 'category', aliases: ['Category'], type: 'text', width: 130 },
  { key: 'memo', label: 'Memo Header', fieldKey: 'memo', recordKey: 'memo', aliases: ['Memo Header', 'Memo', 'Memo Header / Description', 'Memo Header/Description'], type: 'text', width: 220 },
  { key: 'description', label: 'Description', fieldKey: 'description', recordKey: 'description', aliases: ['Description', 'Item Description'], type: 'text', width: 240 },
  { key: 'bau', label: 'BAU', fieldKey: 'bau', recordKey: 'bau', aliases: ['BAU'], type: 'text', width: 80 },
  { key: 'vendorName', label: 'Vendor Name', fieldKey: 'supplier', recordKey: 'vendorName', aliases: ['Vendor Name', 'Vendor Name / Role', 'Supplier', 'Vendor'], type: 'text', width: 170 },
  { key: 'location', label: 'Location', fieldKey: 'location', recordKey: 'location', aliases: ['Location', 'City', 'Site', 'Office', 'Building', 'Floor', 'Branch'], type: 'text', width: 170 },
  { key: 'remarks', label: 'Remarks', fieldKey: 'remarks', recordKey: 'remarks', aliases: ['Remarks'], type: 'text', width: 210 },
  { key: 'po', label: 'PO #', fieldKey: 'po', recordKey: 'po', aliases: ['PO #', 'PO', 'PO No', 'PO Number'], type: 'text', width: 120 },
  { key: 'poDate', label: 'PO Date', fieldKey: 'poDate', recordKey: 'poDate', aliases: ['PO Date'], type: 'date', width: 130 },
  { key: 'pr', label: 'PR #', fieldKey: 'pr', recordKey: 'pr', aliases: ['PR #', 'PR', 'PR No', 'PR Number'], type: 'text', width: 120 },
  { key: 'prDate', label: 'PR Date', fieldKey: 'prDate', recordKey: 'prDate', aliases: ['PR Date'], type: 'date', width: 130 },
  { key: 'totalBudgetFy', label: 'Total Budget FY', fieldKey: 'totalBudgetFy', recordKey: 'totalBudgetFy', aliases: ['Total Budget FY'], type: 'currency', width: 160 },
  { key: 'spendFy', label: 'Spend FY', fieldKey: 'spendFy', recordKey: 'spendFy', aliases: ['Spend FY', 'Spend'], type: 'currency', width: 130 },
  { key: 'savings', label: 'Savings', fieldKey: 'savings', recordKey: 'savings', aliases: ['Savings'], type: 'currency', width: 130 },
  { key: 'excess', label: 'Excess', fieldKey: 'excess', recordKey: 'excess', aliases: ['Excess'], type: 'currency', width: 130 },
  { key: 'q1_2026_actual', label: "Q1'26 A", quarter: 'Q1', year: 2026, valueType: 'actual', aliases: ["Q1'26 A", 'Q1 26 A', "Q1'26", 'Q1 26'], type: 'currency', width: 130 },
  { key: 'q2_2026_actual', label: "Q2'26 A", quarter: 'Q2', year: 2026, valueType: 'actual', aliases: ["Q2'26 A", 'Q2 26 A', "Q2'26", 'Q2 26'], type: 'currency', width: 130 },
  { key: 'q3_2026_forecast', label: "Q3'26 F", quarter: 'Q3', year: 2026, valueType: 'forecast', aliases: ["Q3'26 F", 'Q3 26 F', "Q3'26", 'Q3 26'], type: 'currency', width: 130 },
  { key: 'q4_2026_forecast', label: "Q4'26 F", quarter: 'Q4', year: 2026, valueType: 'forecast', aliases: ["Q4'26 F", 'Q4 26 F', "Q4'26", 'Q4 26'], type: 'currency', width: 130 },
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

/** The four approved quarterly columns, as period descriptors. */
export const BUDGET_QUARTER_COLUMNS = BUDGET_SHEET_COLUMNS.filter((column) => column.quarter)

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
