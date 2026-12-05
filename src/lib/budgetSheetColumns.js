import { ASSET_FIELDS, normalizeHeader } from './fields.js'

export const BUDGET_SHEET_COLUMNS = [
  { key: 'department', label: 'Department', fieldKey: 'department', aliases: ['Department'], type: 'text', width: 140 },
  { key: 'costType', label: 'Cost Type', fieldKey: 'costType', aliases: ['Cost Type'], type: 'text', width: 120 },
  { key: 'projectId', label: 'Project ID', fieldKey: 'projectId', aliases: ['Project ID'], type: 'text', width: 130 },
  { key: 'projectName', label: 'Proj Name', fieldKey: 'projectName', aliases: ['Proj Name', 'Project Name'], type: 'text', width: 190 },
  { key: 'category', label: 'Category', fieldKey: 'category', aliases: ['Category'], type: 'text', width: 130 },
  { key: 'memo', label: 'Memo', fieldKey: 'memo', aliases: ['Memo', 'Memo Header'], type: 'text', width: 190 },
  { key: 'description', label: 'Description', fieldKey: 'description', aliases: ['Description', 'Item Description'], type: 'text', width: 240 },
  { key: 'bau', label: 'BAU', fieldKey: 'bau', aliases: ['BAU'], type: 'text', width: 80 },
  { key: 'vendorName', label: 'Vendor Name', fieldKey: 'supplier', aliases: ['Vendor Name', 'Vendor Name / Role', 'Supplier', 'Vendor'], type: 'text', width: 170 },
  { key: 'location', label: 'Location', fieldKey: 'location', aliases: ['Location', 'Site', 'Office'], type: 'text', width: 150 },
  { key: 'remarks', label: 'Remarks', fieldKey: 'remarks', aliases: ['Remarks'], type: 'text', width: 210 },
  { key: 'totalQ1Q4', label: 'Total of Q1-Q4', aliases: ['Total of Q1-Q4'], type: 'currency', width: 160 },
  { key: 'totalBudgetFy', label: 'Total Budget FY', fieldKey: 'totalBudgetFy', aliases: ['Total Budget FY'], type: 'currency', width: 160 },
  { key: 'spendFy', label: 'Spend', fieldKey: 'spendFy', aliases: ['Spend', 'Spend FY'], type: 'currency', width: 130 },
  { key: 'savings', label: 'Savings', fieldKey: 'savings', aliases: ['Savings'], type: 'currency', width: 130 },
  { key: 'budgetSpendDifference', label: 'Difference of Total Budget vs Spend', aliases: ['Difference of Total Budget vs Spend'], type: 'currency', width: 240 },
  { key: 'excess', label: 'Excess', fieldKey: 'excess', aliases: ['Excess'], type: 'currency', width: 130 },
  { key: 'budgetSpendExcess', label: 'Excess of Total Budget vs Spend', aliases: ['Excess of Total Budget vs Spend'], type: 'currency', width: 240 },
  { key: 'po', label: 'PO #', fieldKey: 'po', aliases: ['PO #', 'PO', 'PO No', 'PO Number'], type: 'text', width: 120 },
  { key: 'poDate', label: 'PO Date', fieldKey: 'poDate', aliases: ['PO Date'], type: 'date', width: 130 },
  { key: 'pr', label: 'PR #', fieldKey: 'pr', aliases: ['PR #', 'PR', 'PR No', 'PR Number'], type: 'text', width: 120 },
  { key: 'prDate', label: 'PR Date', fieldKey: 'prDate', aliases: ['PR Date'], type: 'date', width: 130 },
]

const fieldKeyByHeader = new Map()
ASSET_FIELDS.forEach((field) => {
  fieldKeyByHeader.set(normalizeHeader(field.label), field.key)
  field.synonyms.forEach((alias) => fieldKeyByHeader.set(normalizeHeader(alias), field.key))
})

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
