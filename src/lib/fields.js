import { parsePeriodHeader } from './periods.js'

// Field definitions and fuzzy header detection.
// Every supported asset column is described here; detection is data-driven.

export const ASSET_FIELDS = [
  {
    key: 'assetId',
    label: 'Asset ID',
    type: 'text',
    synonyms: ['asset id', 'asset tag', 'asset no', 'asset number', 'asset code', 'tag', 'tag no', 'inventory id', 'id'],
  },
  {
    key: 'serial',
    label: 'Serial Number',
    type: 'text',
    synonyms: ['serial no', 'serial number', 'serial', 'service tag', 'sn', 's/n', 'serial #'],
  },
  {
    key: 'quantity',
    label: 'Quantity',
    type: 'number',
    synonyms: ['quantity', 'qty', 'units', 'unit count', 'no of units', 'number of units', 'pieces', 'nos'],
  },
  {
    key: 'name',
    label: 'Asset Name',
    type: 'text',
    synonyms: ['asset name', 'device name', 'equipment name', 'item name', 'asset description', 'item', 'name'],
  },
  {
    key: 'category',
    label: 'Category',
    type: 'category',
    synonyms: ['asset type', 'asset category', 'device type', 'equipment type', 'hardware type', 'item type', 'category', 'device', 'kind', 'type'],
  },
  {
    key: 'brand',
    label: 'Brand',
    type: 'text',
    synonyms: ['brand', 'manufacturer', 'make', 'oem'],
  },
  {
    key: 'model',
    label: 'Model',
    type: 'text',
    synonyms: ['model no', 'model number', 'device model', 'model'],
  },
  {
    key: 'purchaseDate',
    label: 'Purchase Date',
    type: 'date',
    synonyms: ['purchase date', 'purchased date', 'date of purchase', 'purchase dt', 'buy date', 'invoice date', 'acquisition date', 'purchased on'],
  },
  {
    key: 'price',
    label: 'Purchase Price',
    type: 'number',
    synonyms: ['purchase price', 'purchase cost', 'unit price', 'invoice amount', 'total cost', 'cost', 'price', 'amount'],
  },
  {
    key: 'currentValue',
    label: 'Current Value',
    type: 'number',
    synonyms: ['current value', 'book value', 'present value', 'depreciated value', 'residual value', 'net value'],
  },
  {
    key: 'employee',
    label: 'Assigned Employee',
    type: 'text',
    synonyms: ['assigned to', 'assigned employee', 'allocated to', 'employee name', 'employee', 'custodian', 'user name', 'user', 'owner', 'holder'],
  },
  {
    key: 'department',
    label: 'Department',
    type: 'text',
    synonyms: ['department', 'dept', 'division', 'business unit', 'team'],
  },
  {
    key: 'location',
    label: 'Location',
    type: 'text',
    synonyms: ['location', 'site', 'office', 'building', 'floor', 'branch'],
  },
  {
    key: 'status',
    label: 'Status',
    type: 'status',
    synonyms: ['asset status', 'current status', 'allocation status', 'status', 'state', 'condition'],
  },
  {
    key: 'assessmentStatus',
    label: 'Assessment Status',
    type: 'status',
    synonyms: [
      'assessment status',
      'audit status',
      'inspection status',
      'review status',
      'assessment state',
      'completion status',
      'assessment result',
    ],
  },
  {
    key: 'warrantyStart',
    label: 'Warranty Start',
    type: 'date',
    synonyms: ['warranty start date', 'warranty start', 'warranty from', 'warranty purchase date'],
  },
  {
    key: 'warrantyEnd',
    label: 'Warranty Expiry',
    type: 'date',
    synonyms: ['warranty expiry date', 'warranty expiration', 'warranty end date', 'warranty expiry', 'warranty end', 'warranty until', 'warranty exp date', 'warranty to', 'expiry date', 'warranty'],
  },
  {
    key: 'storage',
    label: 'Storage Capacity',
    type: 'storage',
    synonyms: ['storage capacity', 'storage size', 'hard disk', 'disk size', 'hdd size', 'ssd size', 'capacity', 'storage', 'disk', 'drive'],
  },
  {
    key: 'storageType',
    label: 'Storage Type',
    type: 'text',
    synonyms: ['storage type', 'drive type', 'disk type', 'media type'],
  },
  {
    key: 'ram',
    label: 'RAM',
    type: 'storage',
    synonyms: ['ram size', 'memory size', 'ram', 'memory'],
  },
  {
    key: 'processor',
    label: 'Processor',
    type: 'text',
    synonyms: ['processor type', 'processor model', 'processor', 'cpu model', 'cpu', 'chip'],
  },
  {
    key: 'os',
    label: 'Operating System',
    type: 'text',
    synonyms: ['operating system', 'os version', 'os', 'platform'],
  },
  {
    key: 'supplier',
    label: 'Vendor Name',
    type: 'text',
    synonyms: [
      'vendor name / role',
      'vendor name and role',
      'vendor name/role',
      'vendor name',
      'vendor',
      'supplier',
      'purchased from',
      'dealer',
      'vendor company',
    ],
  },
  {
    key: 'lastMaintenance',
    label: 'Last Maintenance',
    type: 'date',
    synonyms: ['last maintenance', 'maintenance date', 'last service', 'service date', 'serviced on'],
  },
  {
    key: 'maintenanceCost',
    label: 'Maintenance Cost',
    type: 'number',
    synonyms: ['maintenance cost', 'maintenance charges', 'repair cost', 'repair charge', 'service cost', 'spare cost'],
  },
  {
    key: 'repairStatus',
    label: 'Repair Status',
    type: 'text',
    synonyms: ['repair status', 'service status', 'maintenance status', 'repair'],
  },
  {
    key: 'notes',
    label: 'Notes',
    type: 'text',
    synonyms: ['notes', 'note', 'internal notes', 'additional notes'],
  },
  {
    key: 'costType',
    label: 'Cost Type',
    type: 'text',
    synonyms: [
      'cost type',
      'cost category',
      'cost classification',
      'cost nature',
      'capex opex',
      'capex or opex',
      'capex opex type',
      'expense type',
      'expenditure type',
      'expense category',
      'expenditure category',
      'expense nature',
      'expenditure nature',
      'nature of expense',
      'nature of expenditure',
      'capital or operating',
      'capital operating',
    ],
  },
  {
    key: 'projectId',
    label: 'Project ID',
    type: 'text',
    synonyms: ['project id', 'project code', 'project no', 'project number', 'proj id', 'project ref'],
  },
  {
    key: 'projectName',
    label: 'Project Name',
    type: 'text',
    synonyms: ['project name', 'project title', 'project description'],
  },
  {
    key: 'memo',
    label: 'Memo header/Description',
    type: 'text',
    synonyms: [
      'memo header/description',
      'memo header',
      'memo description',
      'memo/description',
      'memo',
      'description',
      'item description',
      'memo header / description',
    ],
  },
  {
    key: 'bau',
    label: 'BAU',
    type: 'text',
    synonyms: ['bau', 'business as usual', 'bau flag'],
  },
  {
    key: 'remarks',
    label: 'Remarks',
    type: 'text',
    synonyms: ['remarks', 'remark', 'comments', 'comment'],
  },
  {
    key: 'employeeGl',
    label: 'Employee ID/GL',
    type: 'text',
    synonyms: [
      'employee id gl',
      'employee id/gl',
      'employee id / gl',
      'employee id',
      'employee gl',
      'employee/gl',
      'emp id',
      'employee code',
      'gl code',
      'gl number',
      'gl',
    ],
  },
  {
    key: 'costQ1',
    label: 'Cost Q1',
    type: 'number',
    synonyms: ['cost q1', 'q1 cost', 'quarter 1 cost', 'cost quarter 1'],
  },
  {
    key: 'costQ2',
    label: 'Cost Q2',
    type: 'number',
    synonyms: ['cost q2', 'q2 cost', 'quarter 2 cost', 'cost quarter 2'],
  },
  {
    key: 'costQ3',
    label: 'Cost Q3',
    type: 'number',
    synonyms: ['cost q3', 'q3 cost', 'quarter 3 cost', 'cost quarter 3'],
  },
  {
    key: 'costQ4',
    label: 'Cost Q4',
    type: 'number',
    synonyms: ['cost q4', 'q4 cost', 'quarter 4 cost', 'cost quarter 4'],
  },
  {
    key: 'totalBudgetFy',
    label: 'Total Budget FY',
    type: 'number',
    synonyms: ['total budget fy', 'total budget', 'budget fy', 'total fy budget', 'fy budget'],
  },
  {
    key: 'spendFy',
    label: 'Spend FY',
    type: 'number',
    synonyms: ['spend fy', 'spend', 'actual spend', 'fy spend', 'spend to date'],
  },
  {
    key: 'savings',
    label: 'Savings',
    type: 'number',
    synonyms: ['savings', 'saving', 'savings amount'],
  },
  {
    key: 'excess',
    label: 'Excess',
    type: 'number',
    synonyms: ['excess', 'overrun', 'excess amount'],
  },
  {
    key: 'po',
    label: 'PO',
    type: 'text',
    synonyms: ['po', 'po no', 'po number', 'purchase order', 'purchase order no', 'purchase order number'],
  },
  {
    key: 'poDate',
    label: 'PO Date',
    type: 'date',
    synonyms: [
      'po date',
      'date of po',
      'po dated',
      'po issue date',
      'po issued date',
      'purchase order date',
      'date of purchase order',
      'po dt',
      'po raised date',
    ],
  },
  {
    key: 'pr',
    label: 'PR',
    type: 'text',
    synonyms: ['pr', 'pr no', 'pr number', 'purchase requisition', 'purchase requisition no', 'purchase requisition number'],
  },
  {
    key: 'prDate',
    label: 'PR Date',
    type: 'date',
    synonyms: ['pr date', 'purchase requisition date', 'pr dt', 'pr raised date'],
  },
]

/**
 * The finalized standard logical columns, in the approved order.
 *
 * Q1–Q4 are year-wise groups, not four fixed fields: each financial year and
 * value type (actual/forecast) present in the data becomes its own four
 * columns, and FY Forecast is likewise stored once per year. Those columns are
 * therefore described by the period model rather than by a single field key.
 */
export const STANDARD_ASSESSMENT_KEYS = [
  'department',
  'costType',
  'projectId',
  'projectName',
  'category',
  'memo',
  'bau',
  'supplier',
  'remarks',
  'employeeGl',
  'totalBudgetFy',
  'spendFy',
  'savings',
  'excess',
  'po',
  'poDate',
  'pr',
  'prDate',
]

/** The 23 approved logical columns (Q1–Q4 and FY Forecast are year-wise). */
export const STANDARD_LOGICAL_LABELS = [
  'Department',
  'Cost Type',
  'Project ID',
  'Project Name',
  'Category',
  'Memo Header/Description',
  'BAU',
  'Vendor Name / Role',
  'Remarks',
  'Employee ID/GL',
  'Q1 – Year-wise',
  'Q2 – Year-wise',
  'Q3 – Year-wise',
  'Q4 – Year-wise',
  'Total Budget FY',
  'Spend FY',
  'Savings',
  'Excess',
  'PO #',
  'PO Date',
  'PR #',
  'PR Date',
  'FY Forecast',
]

export const STANDARD_COLUMN_COUNT = STANDARD_LOGICAL_LABELS.length

export const standardFieldLabel = (key) => ASSET_FIELDS.find((field) => field.key === key)?.label || key

export const TICKET_FIELDS = [
  { key: 'ticketId', label: 'Ticket ID', synonyms: ['ticket id', 'ticket no', 'ticket number', 'issue id', 'case id', 'call id', 'id'] },
  { key: 'subject', label: 'Issue / Subject', synonyms: ['subject', 'issue description', 'issue', 'problem', 'title', 'summary'] },
  { key: 'status', label: 'Ticket Status', synonyms: ['ticket status', 'resolution status', 'status', 'state'] },
  { key: 'priority', label: 'Priority', synonyms: ['priority', 'severity', 'urgency'] },
  { key: 'category', label: 'Issue Category', synonyms: ['issue category', 'issue type', 'problem type', 'category', 'type'] },
  { key: 'opened', label: 'Opened', synonyms: ['opened date', 'open date', 'created date', 'created on', 'created', 'reported date', 'ticket date', 'opened', 'date'] },
  { key: 'resolved', label: 'Resolved', synonyms: ['resolved date', 'resolution date', 'closed date', 'resolved on', 'closed on', 'resolved', 'closed'] },
  { key: 'resolutionHours', label: 'Resolution Time (h)', synonyms: ['resolution time hours', 'resolution time', 'time to resolve', 'resolution hours', 'hours', 'duration', 'tat'] },
  { key: 'assignee', label: 'Assigned To', synonyms: ['assigned to', 'assignee', 'agent', 'technician', 'engineer', 'owner'] },
  { key: 'department', label: 'Department', synonyms: ['department', 'dept', 'division', 'team', 'business unit'] },
  { key: 'cost', label: 'Ticket Cost', synonyms: ['repair cost', 'service cost', 'cost', 'charge'] },
]

export const MAINTENANCE_FIELDS = [
  { key: 'workOrder', label: 'Work Order', synonyms: ['work order', 'workorder', 'job id', 'job no', 'service id', 'maintenance id', 'wo number', 'wo no', 'ticket id', 'id'] },
  { key: 'assetRef', label: 'Asset ID', synonyms: ['asset id', 'asset tag', 'asset code', 'serial number', 'serial no', 'serial', 'device id', 'equipment id'] },
  { key: 'assetName', label: 'Asset Name', synonyms: ['asset name', 'device name', 'equipment name', 'model', 'item', 'name'] },
  { key: 'date', label: 'Service Date', synonyms: ['service date', 'maintenance date', 'repair date', 'completed date', 'date of service', 'logged date', 'reported date', 'date'] },
  { key: 'status', label: 'Repair Status', synonyms: ['repair status', 'maintenance status', 'service status', 'work status', 'job status', 'status', 'state'] },
  { key: 'cost', label: 'Cost', synonyms: ['maintenance cost', 'repair cost', 'service cost', 'parts cost', 'labour cost', 'cost', 'amount', 'charge'] },
  { key: 'technician', label: 'Technician', synonyms: ['technician', 'engineer', 'assigned to', 'agent', 'vendor', 'serviced by', 'performed by'] },
  { key: 'issue', label: 'Issue', synonyms: ['issue', 'problem', 'fault', 'description', 'work description', 'remarks', 'notes', 'details'] },
]

export const normalizeHeader = (value) =>
  String(value ?? '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()

function score(header, synonym) {
  if (!header || !synonym) return 0
  if (header === synonym) return 1000 + synonym.length
  if (header.startsWith(synonym) || synonym.startsWith(header)) {
    if (Math.min(header.length, synonym.length) < 3) return 0
    return 500 + Math.min(header.length, synonym.length)
  }
  if (header.includes(synonym)) return 300 + synonym.length
  if (synonym.includes(header) && header.length >= 3) return 200 + header.length
  return 0
}

/**
 * Greedy global best-match assignment of headers -> field keys.
 * Exact matches win first so "Current Value" is not mistaken for "Purchase Price".
 */
export function detectMapping(headers, fields = ASSET_FIELDS) {
  const pairs = []
  headers.forEach((rawHeader, colIndex) => {
    const header = normalizeHeader(rawHeader)
    if (!header) return
    fields.forEach((field) => {
      field.synonyms.forEach((synonym) => {
        const s = score(header, normalizeHeader(synonym))
        if (s > 0) pairs.push({ field: field.key, colIndex, score: s })
      })
    })
    const period = parsePeriodHeader(rawHeader)
    if (period?.kind === 'quarter' && period.year != null) {
      const field = `cost${period.quarter}`
      if (fields.some((entry) => entry.key === field)) pairs.push({ field, colIndex, score: 800 })
    }
  })
  pairs.sort((a, b) => b.score - a.score)

  const mapping = {}
  const usedCols = new Set()
  const usedFields = new Set()
  for (const pair of pairs) {
    if (!mapping[pair.field] && !usedFields.has(pair.field) && !usedCols.has(pair.colIndex)) {
      mapping[pair.field] = pair.colIndex
      usedFields.add(pair.field)
      usedCols.add(pair.colIndex)
    }
  }
  return mapping
}

export const mappedFieldCount = (mapping) => Object.values(mapping || {}).filter((v) => v !== '' && v != null).length

export const fieldLabel = (key) => ASSET_FIELDS.find((f) => f.key === key)?.label || key
