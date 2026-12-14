/**
 * Hardware register fields.
 *
 * One list drives the database columns, the import mapping, the table, the
 * editor and both exports, so a field can never be labelled one way in the UI
 * and another way in the workbook. `column` is the database column that stores
 * the value; fields without one are computed and never stored.
 */
export const HARDWARE_FIELDS = [
  {
    key: 'assetTag',
    label: 'Asset Tag',
    column: 'asset_id',
    aliases: ['asset tag', 'asset_tag', 'asset id', 'assetid', 'u asset tag'],
  },
  {
    key: 'modelCategory',
    label: 'Model Category',
    column: 'category',
    aliases: ['model_category', 'model category', 'category', 'device category', 'asset category'],
  },
  {
    key: 'assignedNumber',
    label: 'Assigned Employee Number',
    column: 'assigned_employee_number',
    aliases: ['assigned_to employee number', 'assigned to employee number', 'assigned employee number', 'employee number', 'employee id', 'emp id', 'assigned employee no'],
  },
  {
    key: 'assignedTo',
    label: 'Assigned To',
    column: 'employee',
    aliases: ['assigned_to', 'assigned to', 'assigned user', 'assigned employee', 'employee name'],
  },
  {
    key: 'modelDisplayName',
    label: 'Model Display Name',
    column: 'model_display_name',
    aliases: ['model.display name', 'model display name', 'display name', 'model display'],
  },
  {
    key: 'serialNumber',
    label: 'Serial Number',
    column: 'serial',
    aliases: ['serial_number', 'serial number', 'serial', 'serial no', 'service tag'],
  },
  {
    key: 'ci',
    label: 'Configuration Item',
    column: 'ci',
    aliases: ['ci', 'configuration item', 'configuration_item', 'config item'],
  },
  {
    key: 'assignedEmail',
    label: 'Assigned Employee Email',
    column: 'assigned_email',
    aliases: ['assigned_to email', 'assigned to email', 'assigned employee email', 'employee email', 'email'],
  },
  {
    key: 'warrantyExpiration',
    label: 'Warranty Expiration',
    column: 'warranty_end',
    type: 'date',
    aliases: ['warranty_expiration', 'warranty expiration', 'warranty expiry', 'warranty end', 'warranty_end', 'warranty date', 'warranty'],
  },
  {
    key: 'installStatus',
    label: 'Install Status',
    column: 'asset_status',
    aliases: ['install_status', 'install status', 'asset status', 'status'],
  },
  {
    key: 'stockroom',
    label: 'Stockroom',
    column: 'stockroom',
    aliases: ['stockroom', 'stock room', 'store room', 'storeroom'],
  },
  {
    key: 'location',
    label: 'Location',
    column: 'location',
    aliases: ['location', 'site', 'office', 'city', 'site name'],
  },
  {
    key: 'department',
    label: 'Department',
    column: 'department',
    aliases: ['department', 'dept', 'business unit'],
  },
  {
    key: 'comments',
    label: 'Comments',
    column: 'notes',
    aliases: ['comments', 'comment', 'department comments', 'notes', 'remarks'],
  },
  {
    key: 'poNumber',
    label: 'PO Number',
    column: 'po_number',
    aliases: ['po-number', 'po_number', 'po number', 'po', 'po no', 'po#', 'purchase order'],
  },
  {
    key: 'vendor',
    label: 'Vendor',
    column: 'vendor',
    aliases: ['vendor', 'supplier', 'vendor name'],
  },
  {
    key: 'leaseId',
    label: 'Lease ID',
    column: 'lease_id',
    aliases: ['lease-i’d', 'lease-id', 'lease_id', 'lease id', 'lease', 'lease i d'],
  },
  {
    key: 'managedBy',
    label: 'Managed By',
    column: 'managed_by',
    aliases: ['managed by', 'managed_by', 'manager', 'managed by name'],
  },
  {
    key: 'company',
    label: 'Company',
    column: 'company',
    aliases: ['company', 'organisation', 'organization', 'company name'],
  },
  {
    key: 'model',
    label: 'Model',
    column: 'model',
    aliases: ['model', 'model name'],
  },
  {
    key: 'sysUpdatedBy',
    label: 'System Updated By',
    column: 'sys_updated_by',
    aliases: ['sys-updated by', 'sys_updated_by', 'system updated by', 'sys updated by', 'updated by', 'sys updated'],
  },
  {
    key: 'uAssetConsolidate',
    label: 'U-Asset Consolidate',
    column: 'u_asset_consolidate',
    aliases: ['u-asset consolidate', 'u_asset_consolidate', 'u asset consolidate', 'uasset consolidate'],
  },
]

export const HARDWARE_FIELD_BY_KEY = new Map(HARDWARE_FIELDS.map((field) => [field.key, field]))

/** Lowercase, remove typographic apostrophes and punctuation, collapse spaces. */
export function normalizeHardwareHeader(value) {
  return String(value ?? '')
    .replace(/[\u2018\u2019\u201b\u2032`´]/g, "'")
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['"#]/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

const EXACT = new Map()
const ALIASES = new Map()
for (const field of HARDWARE_FIELDS) {
  EXACT.set(normalizeHardwareHeader(field.label), field.key)
  for (const alias of field.aliases) {
    const normalized = normalizeHardwareHeader(alias)
    if (!ALIASES.has(normalized)) ALIASES.set(normalized, field.key)
  }
}

/**
 * Maps one worksheet heading to a Hardware field.
 * An exact canonical heading always wins, so "Model" is never read as the
 * longer "Model Display Name" and "Comments" is never read as
 * "Department Comments".
 */
export function matchHardwareHeader(header) {
  const normalized = normalizeHardwareHeader(header)
  if (!normalized) return null
  return EXACT.get(normalized) || ALIASES.get(normalized) || null
}

export const HARDWARE_COLUMNS = HARDWARE_FIELDS.filter((field) => field.column)

/** Fields that identify one physical record during import. */
export const hardwareIdentity = (values = {}) => {
  const tag = String(values.assetTag ?? '').trim().toLowerCase()
  if (tag) return `tag:${tag}`
  const serial = String(values.serialNumber ?? '').trim().toLowerCase()
  if (serial) return `serial:${serial}`
  return null
}
