import crypto from 'node:crypto'
import { query } from '../db.js'

/**
 * Append-only audit trail. Every write that touches a record (manual edit,
 * cell edit, import, delete, custom-field change) calls writeAudit inside the
 * same transaction as the data change, so a rolled-back write never leaves a
 * log entry and a committed write never lacks one.
 */
export async function writeAudit(scoped, { module, recordId, action, label, user, changes }) {
  const trimmedChanges = (changes || [])
    .map((change) => ({
      field: String(change.field || ''),
      label: String(change.label || change.field || ''),
      from: change.from === undefined ? null : change.from,
      to: change.to === undefined ? null : change.to,
    }))
    .slice(0, 200)
  await scoped.query(
    `INSERT INTO audit_log (id, module, record_id, action, label, user_id, user_name, changes, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      crypto.randomUUID(),
      module,
      recordId || null,
      action,
      label ? String(label).slice(0, 300) : null,
      user?.id || null,
      user?.name || null,
      JSON.stringify(trimmedChanges),
      new Date().toISOString(),
    ],
  )
}

const same = (a, b) => {
  if (a == null && b == null) return true
  if (a == null || b == null) return false
  if (typeof a === 'number' || typeof b === 'number') return Number(a) === Number(b)
  return String(a) === String(b)
}

/**
 * Field-level diff between two shaped records. Only fields the caller can see
 * (the labels map) are compared, and unchanged fields are dropped, so the log
 * records what actually changed rather than a full snapshot.
 */
export function diffRecords(before, after, labels) {
  const changes = []
  Object.entries(labels).forEach(([field, label]) => {
    if (!same(before?.[field], after?.[field])) {
      changes.push({ field, label, from: before?.[field] ?? null, to: after?.[field] ?? null })
    }
  })
  return changes
}

export const AUDIT_LABELS = {
  assetId: 'Asset ID',
  serial: 'Serial Number',
  name: 'Asset Name',
  category: 'Category',
  brand: 'Brand',
  model: 'Model',
  quantity: 'Quantity',
  employee: 'Assigned Employee',
  department: 'Department',
  location: 'Location',
  assetStatus: 'Asset Status',
  assessmentStatus: 'Assessment Status',
  purchaseDate: 'Purchase Date',
  price: 'Purchase Price',
  currentValue: 'Current Value',
  warrantyStart: 'Warranty Start',
  warrantyEnd: 'Warranty Expiry',
  storage: 'Storage',
  storageType: 'Storage Type',
  ram: 'RAM',
  processor: 'Processor',
  os: 'Operating System',
  vendorName: 'Vendor Name',
  notes: 'Notes',
  costType: 'Cost Type',
  projectId: 'Project ID',
  projectName: 'Project Name',
  memo: 'Memo header/Description',
  bau: 'BAU',
  remarks: 'Remarks',
  employeeGl: 'Employee ID/GL',
  periodSignature: 'Year-wise quarterly values',
  costQ1: 'Cost Q1 (record year)',
  costQ2: 'Cost Q2 (record year)',
  costQ3: 'Cost Q3 (record year)',
  costQ4: 'Cost Q4 (record year)',
  totalBudgetFy: 'Total Budget FY',
  spendFy: 'Spend FY',
  savings: 'Savings',
  excess: 'Excess',
  po: 'PO',
  poDate: 'PO Date',
  pr: 'PR',
  prDate: 'PR Date',
}

/** Read the audit trail with optional filters, newest first. */
export async function listAudit({ module, action, recordId, limit = 100, offset = 0 }) {
  const clauses = []
  const params = []
  if (module) {
    clauses.push('module = ?')
    params.push(module)
  }
  if (action) {
    clauses.push('action = ?')
    params.push(action)
  }
  if (recordId) {
    clauses.push('record_id = ?')
    params.push(recordId)
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
  const rows = await query(
    `SELECT * FROM audit_log ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
    [...params, Math.min(500, Math.max(1, Number(limit) || 100)), Math.max(0, Number(offset) || 0)],
  )
  const totalRow = await query(`SELECT COUNT(*) AS total FROM audit_log ${where}`, params)
  return {
    items: rows.map((row) => ({
      id: row.id,
      module: row.module,
      recordId: row.record_id,
      action: row.action,
      label: row.label,
      userId: row.user_id,
      userName: row.user_name,
      changes: row.changes ? JSON.parse(row.changes) : [],
      createdAt: row.created_at,
    })),
    total: Number(totalRow[0]?.total || 0),
  }
}
