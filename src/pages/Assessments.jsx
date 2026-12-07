import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ChevronLeft, ChevronRight, ClipboardList, Columns3, Download, Pencil, Plus, Search, Trash2, UploadCloud, X,
} from 'lucide-react'
import BulkBar from '../components/BulkBar'
import { downloadRecordPdf, downloadRecordExcel, downloadSelectionZip } from '../lib/downloads'
import FormatPopover from '../components/FormatPopover'
import { Badge, Card, CardHeader, EmptyState, PageHeader } from '../components/ui'
import { api, toQueryString } from '../lib/api'
import { useConfirm } from '../components/ConfirmDialog'
import { useAuth } from '../auth/AuthContext'
import { assessmentBadgeTone } from '../lib/records'
import { QUARTERS } from '../lib/quarters'
import { formatCurrency } from '../lib/format'
import { STANDARD_COLUMN_COUNT, normalizeHeader } from '../lib/fields'
import { BUDGET_RESERVED_LABELS } from '../lib/budgetSheetColumns'

const STATUSES = ['Pending', 'In Progress', 'Completed', 'Cancelled']
const EMPTY_FILTERS = { year: '', quarter: '', costType: '', status: '', vendorId: '', city: '' }

const EMPTY_FORM = {
  assetId: '',
  serial: '',
  name: '',
  category: '',
  brand: '',
  model: '',
  quantity: 1,
  employee: '',
  department: '',
  location: '',
  assetStatus: '',
  purchaseDate: '',
  price: '',
  currentValue: '',
  warrantyStart: '',
  warrantyEnd: '',
  storage: '',
  storageType: '',
  ram: '',
  processor: '',
  os: '',
  vendorName: '',
  assessmentStatus: 'Pending',
  notes: '',
  costType: '',
  projectId: '',
  projectName: '',
  memo: '',
  bau: '',
  remarks: '',
  employeeGl: '',
  totalBudgetFy: '',
  spendFy: '',
  savings: '',
  excess: '',
  po: '',
  poDate: '',
  pr: '',
  prDate: '',
}

/** Groups a record's period values into one editable row per (year, type). */
function periodRowsFrom(record) {
  const map = new Map()
  for (const period of record?.periods || []) {
    const key = `${period.year}|${period.valueType}`
    if (!map.has(key)) {
      map.set(key, {
        year: period.year,
        valueType: period.valueType === 'forecast' ? 'forecast' : 'actual',
        quarters: { Q1: '', Q2: '', Q3: '', Q4: '' },
        fy: '',
      })
    }
    const row = map.get(key)
    if (period.kind === 'fy') row.fy = period.amount ?? ''
    else if (period.quarter in row.quarters) row.quarters[period.quarter] = period.amount ?? ''
  }
  return [...map.values()].sort((a, b) => a.year - b.year || (a.valueType === 'actual' ? -1 : 1))
}

const periodsFromRows = (rows) => {
  const periods = []
  for (const row of rows) {
    for (const quarter of QUARTERS) {
      const value = row.quarters[quarter]
      if (value === '' || value == null) continue
      periods.push({ kind: 'quarter', year: row.year, quarter, valueType: row.valueType, amount: value })
    }
    if (row.fy !== '' && row.fy != null) {
      periods.push({ kind: 'fy', year: row.year, quarter: '', valueType: 'forecast', amount: row.fy })
    }
  }
  return periods
}

const fromRecord = (record) => ({
  ...EMPTY_FORM,
  assetId: record.assetId || '',
  serial: record.serial || '',
  name: record.name || '',
  category: record.category || '',
  brand: record.brand || '',
  model: record.model || '',
  quantity: record.quantity ?? 1,
  employee: record.employee || '',
  department: record.department || '',
  location: record.location || '',
  assetStatus: record.assetStatus || '',
  purchaseDate: record.purchaseDate || '',
  price: record.price ?? '',
  currentValue: record.currentValue ?? '',
  warrantyStart: record.warrantyStart || '',
  warrantyEnd: record.warrantyEnd || '',
  storage: record.storage || '',
  storageType: record.storageType || '',
  ram: record.ram || '',
  processor: record.processor || '',
  os: record.os || '',
  vendorName: record.vendorName || '',
  assessmentStatus: record.assessmentStatus || 'Pending',
  notes: record.notes || '',
  costType: record.costType || '',
  projectId: record.projectId || '',
  projectName: record.projectName || '',
  memo: record.memo || '',
  bau: record.bau || '',
  remarks: record.remarks || '',
  employeeGl: record.employeeGl || '',
  totalBudgetFy: record.totalBudgetFy ?? '',
  spendFy: record.spendFy ?? '',
  savings: record.savings ?? '',
  excess: record.excess ?? '',
  po: record.po || '',
  poDate: record.poDate || '',
  pr: record.pr || '',
  prDate: record.prDate || '',
})

const textCell = (value) =>
  value == null || value === '' ? <span className="faint">—</span> : <span className="block max-w-[180px] truncate" title={String(value)}>{value}</span>

/** Double-click to edit one cell; the saved value goes through the same API. */
function EditableCell({ value, type = 'text', align = '', display, disabled, title, onSave }) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')

  const start = () => {
    if (disabled) return
    setDraft(value == null ? '' : String(value))
    setEditing(true)
  }
  const commit = () => {
    if (!editing) return
    setEditing(false)
    if (String(draft) === String(value ?? '')) return
    onSave(draft)
  }

  if (editing) {
    return (
      <input
        autoFocus
        className="input inline-edit"
        type={type}
        step={type === 'number' ? '0.01' : undefined}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') { event.preventDefault(); commit() }
          else if (event.key === 'Escape') { setEditing(false) }
        }}
      />
    )
  }

  return (
    <div
      className={`inline-cell ${align}`}
      title={disabled ? title : `${title || 'Double-click to edit'}`}
      onDoubleClick={start}
    >
      {display ?? (value == null || value === '' ? <span className="faint">—</span> : String(value))}
    </div>
  )
}

function CustomFieldInput({ column, value, onChange }) {
  if (column.type === 'dropdown') {
    return (
      <select className="input" value={value ?? ''} onChange={onChange} required={column.required}>
        <option value="">—</option>
        {(column.options || []).map((option) => <option key={option} value={option}>{option}</option>)}
      </select>
    )
  }
  if (column.type === 'boolean') {
    return (
      <select className="input" value={value ?? ''} onChange={onChange} required={column.required}>
        <option value="">—</option>
        <option value="1">Yes</option>
        <option value="0">No</option>
      </select>
    )
  }
  return (
    <input
      className="input"
      type={column.type === 'date' ? 'date' : ['number', 'currency', 'percentage'].includes(column.type) ? 'number' : 'text'}
      step={column.type === 'currency' ? '0.01' : undefined}
      value={value ?? ''}
      onChange={onChange}
      required={column.required}
    />
  )
}

function AssessmentForm({ initial, vendors, columns = [], onClose, onSaved, notify }) {
  const [form, setForm] = useState(initial?.id ? fromRecord(initial) : { ...EMPTY_FORM, ...initial })
  const [custom, setCustom] = useState(initial?.id ? { ...(initial.custom || {}) } : {})
  const [periodRows, setPeriodRows] = useState(() => periodRowsFrom(initial))
  const [newPeriod, setNewPeriod] = useState({ year: '', valueType: 'actual' })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const isEdit = Boolean(initial?.id)

  const set = (key) => (event) => {
    setForm((prev) => ({ ...prev, [key]: event.target.value }))
    setError('')
  }
  const setCustomValue = (key) => (event) => setCustom((prev) => ({ ...prev, [key]: event.target.value }))
  const setQuarter = (index, quarter) => (event) =>
    setPeriodRows((prev) => prev.map((row, rowIndex) => (rowIndex === index
      ? { ...row, quarters: { ...row.quarters, [quarter]: event.target.value } }
      : row)))
  const setFy = (index) => (event) =>
    setPeriodRows((prev) => prev.map((row, rowIndex) => (rowIndex === index ? { ...row, fy: event.target.value } : row)))

  const addPeriodRow = () => {
    const year = Number(newPeriod.year)
    if (!Number.isInteger(year) || year < 1900 || year > 2999) {
      setError('Enter a four-digit financial year')
      return
    }
    setPeriodRows((prev) => {
      if (prev.some((row) => row.year === year && row.valueType === newPeriod.valueType)) return prev
      return [...prev, { year, valueType: newPeriod.valueType, quarters: { Q1: '', Q2: '', Q3: '', Q4: '' }, fy: '' }]
        .sort((a, b) => a.year - b.year || (a.valueType === 'actual' ? -1 : 1))
    })
    setNewPeriod({ year: '', valueType: 'actual' })
    setError('')
  }

  const removePeriodRow = (index) => setPeriodRows((prev) => prev.filter((_, rowIndex) => rowIndex !== index))

  const submit = async (event) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const payload = { ...form, custom, periods: periodsFromRows(periodRows) }
      if (isEdit) await api.patch(`/assessments/${initial.id}`, payload)
      else await api.post('/assessments', payload)
      notify?.(isEdit ? 'Assessment updated' : 'Assessment recorded')
      onSaved()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-label={isEdit ? 'Edit assessment' : 'New assessment'}>
      <div className="modal modal-lg">
        <div className="modal-head">
          <div>
            <h3>{isEdit ? 'Edit Assessment' : 'New Assessment'}</h3>
            <p className="text-[11.5px] faint">PO Date is required and determines the reporting year and quarter: Q1 Jan–Mar, Q2 Apr–Jun, Q3 Jul–Sep, Q4 Oct–Dec. Year-wise costs are stored per financial year, and Actual and Forecast values are never combined. Amounts are recorded in Indian Rupees (₹).</p>
          </div>
          <button type="button" className="btn btn-sm" onClick={onClose}>Close</button>
        </div>

        <form onSubmit={submit} className="modal-body" noValidate>
          <div className="form-grid">
            <label className="field">
              <span className="field-label">Asset ID</span>
              <input className="input" value={form.assetId} onChange={set('assetId')} placeholder="IT-1001" />
            </label>
            <label className="field">
              <span className="field-label">Serial number</span>
              <input className="input" value={form.serial} onChange={set('serial')} />
            </label>
            <label className="field">
              <span className="field-label">Assessment status</span>
              <select className="input" value={form.assessmentStatus} onChange={set('assessmentStatus')}>
                {STATUSES.map((status) => <option key={status} value={status}>{status}</option>)}
              </select>
            </label>

            <label className="field span-2">
              <span className="field-label">Asset name</span>
              <input className="input" value={form.name} onChange={set('name')} placeholder="Dell OptiPlex 7010" />
            </label>
            <label className="field">
              <span className="field-label">Category</span>
              <input className="input" value={form.category} onChange={set('category')} placeholder="Desktop" />
            </label>
            <label className="field">
              <span className="field-label">Quantity</span>
              <input className="input" type="number" min="1" value={form.quantity} onChange={set('quantity')} />
            </label>
            <label className="field">
              <span className="field-label">Brand</span>
              <input className="input" value={form.brand} onChange={set('brand')} />
            </label>
            <label className="field">
              <span className="field-label">Model</span>
              <input className="input" value={form.model} onChange={set('model')} />
            </label>
            <label className="field">
              <span className="field-label">Assigned to</span>
              <input className="input" value={form.employee} onChange={set('employee')} />
            </label>
            <label className="field">
              <span className="field-label">Department</span>
              <input className="input" value={form.department} onChange={set('department')} />
            </label>
            <label className="field">
              <span className="field-label">Employee ID/GL</span>
              <input className="input" value={form.employeeGl} onChange={set('employeeGl')} />
            </label>
            <label className="field">
              <span className="field-label">Location</span>
              <input className="input" value={form.location} onChange={set('location')} />
            </label>
            <label className="field">
              <span className="field-label">Asset status</span>
              <input className="input" value={form.assetStatus} onChange={set('assetStatus')} placeholder="Assigned, Available…" />
            </label>
            <label className="field">
              <span className="field-label">Vendor Name / Role</span>
              <select className="input" value={form.vendorName} onChange={set('vendorName')}>
                <option value="">Not linked</option>
                {vendors.map((vendor) => (
                  <option key={vendor.id} value={vendor.name}>{vendor.name}</option>
                ))}
              </select>
            </label>

            <label className="field">
              <span className="field-label">Purchase date</span>
              <input className="input" type="date" value={form.purchaseDate} onChange={set('purchaseDate')} />
            </label>
            <label className="field">
              <span className="field-label">Purchase price</span>
              <input className="input" type="number" step="0.01" value={form.price} onChange={set('price')} />
            </label>
            <label className="field">
              <span className="field-label">Current value</span>
              <input className="input" type="number" step="0.01" value={form.currentValue} onChange={set('currentValue')} />
            </label>
            <label className="field">
              <span className="field-label">Warranty start</span>
              <input className="input" type="date" value={form.warrantyStart} onChange={set('warrantyStart')} />
            </label>
            <label className="field">
              <span className="field-label">Warranty expiry</span>
              <input className="input" type="date" value={form.warrantyEnd} onChange={set('warrantyEnd')} />
            </label>
            <label className="field">
              <span className="field-label">Storage</span>
              <input className="input" value={form.storage} onChange={set('storage')} placeholder="512 GB SSD" />
            </label>
            <label className="field">
              <span className="field-label">Storage type</span>
              <input className="input" value={form.storageType} onChange={set('storageType')} placeholder="SSD" />
            </label>
            <label className="field">
              <span className="field-label">RAM</span>
              <input className="input" value={form.ram} onChange={set('ram')} placeholder="16 GB" />
            </label>
            <label className="field">
              <span className="field-label">Processor</span>
              <input className="input" value={form.processor} onChange={set('processor')} />
            </label>
            <label className="field">
              <span className="field-label">Operating system</span>
              <input className="input" value={form.os} onChange={set('os')} />
            </label>
            <label className="field span-2">
              <span className="field-label">Notes</span>
              <textarea className="input textarea" rows={2} value={form.notes} onChange={set('notes')} />
            </label>

            <div className="form-section-title span-2">Project &amp; Cost Centre</div>
            <label className="field">
              <span className="field-label">Cost Type</span>
              <select className="input" value={form.costType} onChange={set('costType')}>
                <option value="">Unclassified</option>
                <option value="CAPEX">CAPEX</option>
                <option value="OPEX">OPEX</option>
              </select>
            </label>
            <label className="field">
              <span className="field-label">Project ID</span>
              <input className="input" value={form.projectId} onChange={set('projectId')} placeholder="PRJ-001" />
            </label>
            <label className="field">
              <span className="field-label">Project Name</span>
              <input className="input" value={form.projectName} onChange={set('projectName')} />
            </label>
            <label className="field">
              <span className="field-label">BAU</span>
              <input className="input" value={form.bau} onChange={set('bau')} placeholder="Yes / No" />
            </label>
            <label className="field span-2">
              <span className="field-label">Memo header/Description</span>
              <input className="input" value={form.memo} onChange={set('memo')} />
            </label>

            <div className="form-section-title span-2">Year-wise cost — actual and forecast are stored separately</div>
            <div className="span-2 flex flex-col gap-2">
              {periodRows.length ? periodRows.map((row, index) => (
                <div key={`${row.year}-${row.valueType}`} className="rounded-[8px] border p-2" style={{ borderColor: 'var(--border)' }}>
                  <div className="mb-2 flex items-center gap-2">
                    <strong className="text-[12px]">FY {row.year}</strong>
                    <Badge tone={row.valueType === 'actual' ? 'blue' : 'amber'}>{row.valueType === 'actual' ? 'Actual' : 'Forecast'}</Badge>
                    <button type="button" className="icon-btn ml-auto" onClick={() => removePeriodRow(index)} aria-label={`Remove FY ${row.year}`}><X size={13} /></button>
                  </div>
                  <div className="form-grid">
                    {QUARTERS.map((quarter) => (
                      <label key={quarter} className="field">
                        <span className="field-label">Q{quarter.slice(1)}</span>
                        <input className="input" type="number" step="0.01" value={row.quarters[quarter]} onChange={setQuarter(index, quarter)} />
                      </label>
                    ))}
                    <label className="field">
                      <span className="field-label">FY Forecast</span>
                      <input className="input" type="number" step="0.01" value={row.fy} onChange={setFy(index)} />
                    </label>
                  </div>
                </div>
              )) : <p className="text-[12px] faint">No year-wise amounts yet. Add the financial year below; the record's PO year is used when a year is not stated.</p>}
              <div className="flex flex-wrap items-end gap-2">
                <label className="field" style={{ minWidth: 120 }}>
                  <span className="field-label">Financial year</span>
                  <input className="input" inputMode="numeric" placeholder="2026" value={newPeriod.year} onChange={(event) => setNewPeriod((prev) => ({ ...prev, year: event.target.value }))} />
                </label>
                <label className="field" style={{ minWidth: 140 }}>
                  <span className="field-label">Value type</span>
                  <select className="input" value={newPeriod.valueType} onChange={(event) => setNewPeriod((prev) => ({ ...prev, valueType: event.target.value }))}>
                    <option value="actual">Actual</option>
                    <option value="forecast">Forecast</option>
                  </select>
                </label>
                <button type="button" className="btn" onClick={addPeriodRow}><Plus size={14} /> Add year</button>
              </div>
            </div>

            <div className="form-section-title span-2">Annual budget &amp; spend (FY columns)</div>
            <label className="field">
              <span className="field-label">Total Budget FY</span>
              <input className="input" type="number" step="0.01" value={form.totalBudgetFy} onChange={set('totalBudgetFy')} />
            </label>
            <label className="field">
              <span className="field-label">Spend FY</span>
              <input className="input" type="number" step="0.01" value={form.spendFy} onChange={set('spendFy')} />
            </label>
            <label className="field">
              <span className="field-label">Savings</span>
              <input className="input" type="number" step="0.01" value={form.savings} onChange={set('savings')} />
            </label>
            <label className="field">
              <span className="field-label">Excess</span>
              <input className="input" type="number" step="0.01" value={form.excess} onChange={set('excess')} />
            </label>

            <div className="form-section-title span-2">Procurement — PO Date sets the reporting year &amp; quarter</div>
            <label className="field">
              <span className="field-label">PO #</span>
              <input className="input" value={form.po} onChange={set('po')} placeholder="PO-000123" />
            </label>
            <label className="field">
              <span className="field-label">PO Date *</span>
              <input className="input" type="date" value={form.poDate} onChange={set('poDate')} />
            </label>
            <label className="field">
              <span className="field-label">PR #</span>
              <input className="input" value={form.pr} onChange={set('pr')} placeholder="PR-000456" />
            </label>
            <label className="field">
              <span className="field-label">PR Date</span>
              <input className="input" type="date" value={form.prDate} onChange={set('prDate')} />
            </label>
            <label className="field span-2">
              <span className="field-label">Remarks</span>
              <textarea className="input textarea" rows={2} value={form.remarks} onChange={set('remarks')} />
            </label>

            {columns.length ? (
              <>
                <div className="form-section-title span-2">Custom fields</div>
                {columns.map((column) => (
                  <label key={column.id} className="field">
                    <span className="field-label">
                      {column.label}{column.required ? <span style={{ color: 'var(--red)' }}> *</span> : null}
                    </span>
                    <CustomFieldInput
                      column={column}
                      value={custom[column.key]}
                      onChange={setCustomValue(column.key)}
                    />
                  </label>
                ))}
              </>
            ) : null}
          </div>

          {error ? <div className="auth-error">{error}</div> : null}

          <div className="modal-actions">
            <button type="button" className="btn" onClick={onClose}>Cancel</button>
            <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : isEdit ? 'Save changes' : 'Save assessment'}</button>
          </div>
        </form>
      </div>
    </div>
  )
}

export default function Assessments({ notify, refreshKey = 0, onChanged, navigate, settings }) {
  const { isAdmin } = useAuth()
  const currency = settings?.currency || 'INR'
  const [items, setItems] = useState([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(25)
  const [search, setSearch] = useState('')
  const [filters, setFilters] = useState(EMPTY_FILTERS)
  const [meta, setMeta] = useState({ vendors: [], cities: [], years: [], periodColumns: [] })
  const [columns, setColumns] = useState([])
  // A custom column whose name repeats a standard heading would render twice in
  // this table and in the edit form, so it stays in "Manage columns" only.
  const visibleColumns = useMemo(
    () => columns.filter((column) => !BUDGET_RESERVED_LABELS.has(normalizeHeader(column.label))),
    [columns],
  )
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState(null)
  const [popoverOpen, setPopoverOpen] = useState(null)
  const [selectedIds, setSelectedIds] = useState(() => new Set())
  const [bulk, setBulk] = useState({ busy: false, label: '' })
  const [columnModal, setColumnModal] = useState(false)
  const [manageModal, setManageModal] = useState(false)

  const loadMeta = useCallback(async () => {
    try {
      const data = await api.get('/assessments/filters')
      setMeta(data)
    } catch {
      /* filters stay empty */
    }
  }, [])

  const loadColumns = useCallback(async () => {
    try {
      const data = await api.get('/custom-fields?module=assessments')
      setColumns(data.items || [])
    } catch {
      setColumns([])
    }
  }, [])

  useEffect(() => {
    loadMeta()
    loadColumns()
  }, [loadMeta, loadColumns, refreshKey])

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const query = toQueryString({ ...filters, search, page, pageSize })
      const data = await api.get(`/assessments${query}`)
      setItems(data.items)
      setTotal(data.total)
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }, [filters, search, page, pageSize])

  useEffect(() => {
    const timer = setTimeout(load, 200)
    return () => clearTimeout(timer)
  }, [load, refreshKey])

  const updateFilter = (key) => (event) => {
    setPage(1)
    setFilters((prev) => ({ ...prev, [key]: event.target.value }))
  }

  const confirm = useConfirm()

  const toggleSelected = (id) =>
    setSelectedIds((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const allPageSelected = items.length > 0 && items.every((record) => selectedIds.has(record.id))
  const togglePage = () =>
    setSelectedIds((current) => {
      const next = new Set(current)
      if (items.every((record) => next.has(record.id))) items.forEach((record) => next.delete(record.id))
      else items.forEach((record) => next.add(record.id))
      return next
    })

  /** One cell saved through PATCH; the server keeps every other field. */
  const saveInline = async (record, payload) => {
    try {
      const data = await api.patch(`/assessments/${record.id}`, payload)
      setItems((prev) => prev.map((item) => (item.id === record.id ? { ...item, ...data.item } : item)))
      notify?.('Saved')
      loadMeta()
      if (onChanged) onChanged()
    } catch (err) {
      notify?.(err.message)
      load()
    }
  }

  const downloadOne = async (record) => {
    try {
      const key = record.assetId || record.serial || record.id.slice(0, 8)
      await downloadRecordPdf('assessments', record.id, `Asset_${key}.pdf`)
    } catch (err) {
      notify?.(err.message)
    }
  }

  const downloadExcelOne = async (record) => {
    try {
      const key = record.assetId || record.serial || record.id.slice(0, 8)
      await downloadRecordExcel('assessments', record.id, `Asset_${key}.xlsx`)
    } catch (err) {
      notify?.(err.message)
    }
  }

  const downloadSelected = async () => {
    const ids = [...selectedIds]
    if (!ids.length || bulk.busy) return
    setBulk({ busy: true, label: `Preparing ${ids.length} PDF${ids.length === 1 ? '' : 's'}…` })
    try {
      const result = await downloadSelectionZip('assessments', ids, 'Selected_Assets.zip')
      notify?.(`${result.count || ids.length} PDFs downloaded as ${result.filename}`)
    } catch (err) {
      notify?.(err.message)
    } finally {
      setBulk({ busy: false, label: '' })
    }
  }

  const removeSelected = async () => {
    const ids = [...selectedIds]
    if (!ids.length || bulk.busy) return
    const approved = await confirm({
      title: 'Move to Recycle Bin?',
      recordName: `${ids.length} selected assessment record${ids.length === 1 ? '' : 's'}`,
      description:
        'The selected records disappear from the register, dashboards and reports. They stay in the Recycle Bin for 72 hours and can be restored together from there.',
      confirmLabel: `Move ${ids.length} to Recycle Bin`,
    })
    if (!approved) return
    setBulk({ busy: true, label: 'Moving to the Recycle Bin…' })
    try {
      const result = await api.post('/assessments/bulk-delete', { ids })
      notify?.(`${result.deleted} assessment record${result.deleted === 1 ? '' : 's'} moved to the Recycle Bin`)
      setSelectedIds(new Set())
      load()
      if (onChanged) onChanged()
    } catch (err) {
      notify?.(err.message)
    } finally {
      setBulk({ busy: false, label: '' })
    }
  }

  const remove = async (record) => {
    const label = record.name || record.assetId || record.serial || record.projectName || record.projectId || record.memo
    const approved = await confirm({
      title: 'Move to Recycle Bin?',
      recordName: label || 'Assessment record',
      recordMeta: [record.assetId ? `Asset ${record.assetId}` : '', record.department, record.vendorName]
        .filter(Boolean)
        .join(' · '),
      description:
        'This assessment disappears from the register, dashboards and reports. It stays in the Recycle Bin for 72 hours and can be restored with its original details.',
    })
    if (!approved) return
    try {
      await api.delete(`/assessments/${record.id}`)
      notify?.('Assessment moved to the Recycle Bin')
      load()
      if (onChanged) onChanged()
    } catch (err) {
      notify?.(err.message)
    }
  }

  const pages = Math.max(1, Math.ceil(total / pageSize))
  const hasFilters = search || Object.values(filters).some(Boolean)
  const yearOptions = useMemo(() => meta.years || [], [meta.years])
  const periodColumns = useMemo(() => meta.periodColumns || [], [meta.periodColumns])
  const quarterColumns = useMemo(() => periodColumns.filter((column) => column.kind === 'quarter'), [periodColumns])
  const forecastColumns = useMemo(() => periodColumns.filter((column) => column.kind === 'fy'), [periodColumns])

  const textField = (record, field, title, extra = {}) => (
    <EditableCell
      value={record[field]}
      title={title}
      disabled={!isAdmin}
      onSave={(value) => saveInline(record, { [field]: value === '' ? null : value })}
      {...extra}
    />
  )

  return (
    <div className="fade-in">
      <PageHeader
        title="Assessment Records"
        description={`The ${STANDARD_COLUMN_COUNT} finalized standard columns in the approved order, with year-wise quarters and FY forecasts. Double-click a cell to edit it inline. Imports live in Excel Center; custom columns and every additional Excel column are preserved.`}
        actions={
          <>
            {isAdmin ? (
              <>
                <button type="button" className="btn" onClick={() => setColumnModal(true)}><Columns3 size={14} /> Add Column</button>
                <button type="button" className="btn btn-primary" onClick={() => setEditing({ ...EMPTY_FORM })}>
                  <Plus size={15} /> Add Row
                </button>
              </>
            ) : null}
            {navigate ? (
              <button type="button" className="btn" onClick={() => navigate('excel')}>
                <UploadCloud size={14} /> Import / Export
              </button>
            ) : null}
          </>
        }
      />

      <Card className="mb-4">
        <div className="filter-bar">
          <div className="input-group">
            <Search size={14} />
            <input className="input" placeholder="Search asset, project, employee, vendor, GL, PO…" value={search} onChange={(event) => { setSearch(event.target.value); setPage(1) }} />
          </div>
          <select className="input input-auto" value={filters.year} onChange={updateFilter('year')}>
            <option value="">All years</option>
            {yearOptions.map((year) => <option key={year} value={year}>{year}</option>)}
          </select>
          <select className="input input-auto" value={filters.quarter} onChange={updateFilter('quarter')}>
            <option value="">All quarters</option>
            {QUARTERS.map((quarter) => <option key={quarter} value={quarter}>{quarter}</option>)}
          </select>
          <select className="input input-auto" value={filters.costType} onChange={updateFilter('costType')}>
            <option value="">All cost types</option>
            <option value="CAPEX">CAPEX</option>
            <option value="OPEX">OPEX</option>
            <option value="UNCLASSIFIED">Unclassified</option>
          </select>
          <select className="input input-auto" value={filters.status} onChange={updateFilter('status')}>
            <option value="">All statuses</option>
            {STATUSES.map((status) => <option key={status} value={status}>{status}</option>)}
          </select>
          <select className="input input-auto" value={filters.vendorId} onChange={updateFilter('vendorId')}>
            <option value="">All vendors</option>
            {meta.vendors.map((vendor) => <option key={vendor.id} value={vendor.id}>{vendor.name}</option>)}
          </select>
          <select className="input input-auto" value={filters.city} onChange={updateFilter('city')}>
            <option value="">All cities</option>
            {meta.cities.map((city) => <option key={city} value={city}>{city}</option>)}
          </select>
          {hasFilters ? (
            <button type="button" className="btn btn-sm" onClick={() => { setSearch(''); setFilters(EMPTY_FILTERS); setPage(1) }}>
              Clear
            </button>
          ) : null}
        </div>
      </Card>

      <Card>
        <CardHeader
          title="Records"
          subtitle={`${total} matching record${total === 1 ? '' : 's'} · blank cells show — · double-click a cell to edit`}
          action={isAdmin ? <button type="button" className="btn btn-sm" onClick={() => setManageModal(true)}>Manage columns</button> : null}
        />

        {error ? <div className="p-4 text-[12.5px]" style={{ color: 'var(--red)' }}>{error}</div> : null}

        {!error && !loading && !items.length ? (
          <EmptyState
            icon={ClipboardList}
            title={hasFilters ? 'No records match these filters' : 'No assessment records available'}
            description={hasFilters ? 'Adjust the filters or clear them to see all records.' : 'Import a register in Excel Center, or add the first record manually.'}
            action={!hasFilters && navigate ? <button type="button" className="btn btn-primary" onClick={() => navigate('excel')}>Open Excel Center</button> : null}
          />
        ) : null}

        {items.length ? (
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th className="w-9">
                    <input
                      type="checkbox"
                      className="row-check"
                      checked={allPageSelected}
                      onChange={togglePage}
                      aria-label="Select every record on this page"
                    />
                  </th>
                  <th>Record</th>
                  <th>Department</th>
                  <th>Cost Type</th>
                  <th>Project ID</th>
                  <th>Project Name</th>
                  <th>Category</th>
                  <th>Memo Header/Description</th>
                  <th>BAU</th>
                  <th>Vendor Name / Role</th>
                  <th>Remarks</th>
                  <th>Employee ID/GL</th>
                  {quarterColumns.map((column, index) => (
                    <th
                      key={column.key}
                      className="whitespace-nowrap text-right"
                      title={column.longLabel}
                      style={index === 0 || quarterColumns[index - 1].year !== column.year ? { borderLeft: '1px solid var(--border)' } : undefined}
                    >
                      {column.label}
                    </th>
                  ))}
                  <th className="whitespace-nowrap text-right">Total Budget FY</th>
                  <th className="whitespace-nowrap text-right">Spend FY</th>
                  <th className="whitespace-nowrap text-right">Savings</th>
                  <th className="whitespace-nowrap text-right">Excess</th>
                  <th>PO #</th>
                  <th>PO Date</th>
                  <th>PR #</th>
                  <th>PR Date</th>
                  {forecastColumns.map((column) => (
                    <th key={column.key} className="whitespace-nowrap text-right" title={column.longLabel}>{column.label}</th>
                  ))}
                  <th>Status</th>
                  <th>Source</th>
                  {visibleColumns.map((column) => <th key={column.id}>{column.label}</th>)}
                  <th className="text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {items.map((record) => (
                  <tr key={record.id}>
                    <td>
                      <input
                        type="checkbox"
                        className="row-check"
                        checked={selectedIds.has(record.id)}
                        onChange={() => toggleSelected(record.id)}
                        aria-label={`Select ${record.assetId || record.projectId || record.name || record.memo || record.id}`}
                      />
                    </td>
                    <td className="max-w-[220px]">
                      <div className="truncate text-[12.5px] font-medium">{record.assetId || record.serial || record.projectId || record.memo || '—'}</div>
                      <div className="max-w-[220px] truncate text-[11px] faint">{record.name || record.category || ''}</div>
                    </td>
                    <td>{textField(record, 'department', 'Department')}</td>
                    <td>
                      {isAdmin ? (
                        <EditableCell
                          value={record.costTypeNormalized || ''}
                          title="Cost Type"
                          display={<Badge tone={record.costTypeNormalized === 'CAPEX' ? 'blue' : record.costTypeNormalized === 'OPEX' ? 'violet' : 'amber'}>{record.costTypeNormalized}</Badge>}
                          onSave={(value) => saveInline(record, { costType: value === '' ? null : value })}
                        />
                      ) : (
                        <Badge tone={record.costTypeNormalized === 'CAPEX' ? 'blue' : record.costTypeNormalized === 'OPEX' ? 'violet' : 'amber'}>{record.costTypeNormalized}</Badge>
                      )}
                    </td>
                    <td>{textField(record, 'projectId', 'Project ID')}</td>
                    <td>{textField(record, 'projectName', 'Project Name')}</td>
                    <td>{textField(record, 'category', 'Category')}</td>
                    <td>{textField(record, 'memo', 'Memo header/Description')}</td>
                    <td>{textField(record, 'bau', 'BAU')}</td>
                    <td>{textField(record, 'vendorName', 'Vendor Name / Role')}</td>
                    <td>{textField(record, 'remarks', 'Remarks')}</td>
                    <td>{textField(record, 'employeeGl', 'Employee ID/GL')}</td>
                    {quarterColumns.map((column, index) => {
                      const amount = (record.periods || []).find(
                        (period) => period.kind === 'quarter'
                          && period.year === column.year
                          && period.quarter === column.quarter
                          && period.valueType === column.valueType,
                      )?.amount
                      return (
                        <td
                          key={column.key}
                          className="mono whitespace-nowrap text-right text-[11.5px]"
                          style={index === 0 || quarterColumns[index - 1].year !== column.year ? { borderLeft: '1px solid var(--border)' } : undefined}
                        >
                          <EditableCell
                            value={amount}
                            type="number"
                            align="text-right"
                            title={column.longLabel}
                            disabled={!isAdmin}
                            display={amount == null ? undefined : formatCurrency(amount, currency)}
                            onSave={(value) => saveInline(record, {
                              period: {
                                kind: 'quarter',
                                year: column.year,
                                quarter: column.quarter,
                                valueType: column.valueType,
                                amount: value === '' ? null : value,
                              },
                            })}
                          />
                        </td>
                      )
                    })}
                    {['totalBudgetFy', 'spendFy', 'savings', 'excess'].map((key) => (
                      <td key={key} className="mono whitespace-nowrap text-right text-[11.5px]">
                        <EditableCell
                          value={record[key]}
                          type="number"
                          align="text-right"
                          title={{ totalBudgetFy: 'Total Budget FY', spendFy: 'Spend FY', savings: 'Savings', excess: 'Excess' }[key]}
                          disabled={!isAdmin}
                          display={record[key] == null || record[key] === '' ? undefined : formatCurrency(record[key], currency)}
                          onSave={(value) => saveInline(record, { [key]: value === '' ? null : value })}
                        />
                      </td>
                    ))}
                    <td>{textField(record, 'po', 'PO #')}</td>
                    <td className="mono whitespace-nowrap">
                      <EditableCell
                        value={record.poDate}
                        type="date"
                        title="PO Date"
                        disabled={!isAdmin}
                        display={record.poDate || <Badge tone="amber">No PO Date</Badge>}
                        onSave={(value) => saveInline(record, { poDate: value === '' ? null : value })}
                      />
                    </td>
                    <td>{textField(record, 'pr', 'PR #')}</td>
                    <td className="mono whitespace-nowrap text-[11.5px]">
                      <EditableCell
                        value={record.prDate}
                        type="date"
                        title="PR Date"
                        disabled={!isAdmin}
                        onSave={(value) => saveInline(record, { prDate: value === '' ? null : value })}
                      />
                    </td>
                    {forecastColumns.map((column) => {
                      const amount = (record.periods || []).find(
                        (period) => period.kind === 'fy' && period.year === column.year,
                      )?.amount
                      return (
                        <td key={column.key} className="mono whitespace-nowrap text-right text-[11.5px]">
                          <EditableCell
                            value={amount}
                            type="number"
                            align="text-right"
                            title={column.longLabel}
                            disabled={!isAdmin}
                            display={amount == null ? undefined : formatCurrency(amount, currency)}
                            onSave={(value) => saveInline(record, {
                              period: {
                                kind: 'fy',
                                year: column.year,
                                quarter: '',
                                valueType: 'forecast',
                                amount: value === '' ? null : value,
                              },
                            })}
                          />
                        </td>
                      )
                    })}
                    <td><Badge tone={assessmentBadgeTone(record.assessmentStatus)}>{record.assessmentStatus}</Badge></td>
                    <td className="text-[11.5px] faint">{record.source === 'excel' ? 'Excel' : 'Manual'}</td>
                    {visibleColumns.map((column) => (
                      <td key={column.id}>
                        <EditableCell
                          value={record.custom?.[column.key]}
                          title={column.label}
                          disabled={!isAdmin}
                          onSave={(value) => saveInline(record, { custom: { [column.key]: value } })}
                        />
                      </td>
                    ))}
                    <td>
                      <div className="flex justify-end gap-1">
                        <FormatPopover
                          open={popoverOpen === record.id}
                          onOpen={() => setPopoverOpen(record.id)}
                          onClose={() => setPopoverOpen(null)}
                          onPdf={() => downloadOne(record)}
                          onExcel={() => downloadExcelOne(record)}
                          recordLabel={record.assetId || record.name || 'this assessment'}
                        />
                        {isAdmin ? (
                          <>
                            <button type="button" className="icon-btn" onClick={() => setEditing(record)} aria-label="Edit assessment"><Pencil size={14} /></button>
                            <button type="button" className="icon-btn" style={{ color: 'var(--red)' }} onClick={() => remove(record)} aria-label="Delete assessment"><Trash2 size={14} /></button>
                          </>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}

        <div className="table-footer">
          <div className="flex items-center gap-2 text-[11.5px] faint">
            <span>Rows per page</span>
            <select className="input input-mini" value={pageSize} onChange={(event) => { setPageSize(Number(event.target.value)); setPage(1) }}>
              {[10, 25, 50, 100].map((size) => <option key={size} value={size}>{size}</option>)}
            </select>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" className="icon-btn" onClick={() => setPage((value) => Math.max(1, value - 1))} disabled={page <= 1} aria-label="Previous page"><ChevronLeft size={15} /></button>
            <span className="text-[11.5px] muted">Page {page} of {pages}</span>
            <button type="button" className="icon-btn" onClick={() => setPage((value) => Math.min(pages, value + 1))} disabled={page >= pages} aria-label="Next page"><ChevronRight size={15} /></button>
          </div>
        </div>
      </Card>

      <BulkBar
        count={selectedIds.size}
        busy={bulk.busy}
        label={bulk.label}
        canDelete={isAdmin}
        onDownload={downloadSelected}
        onDelete={removeSelected}
        onClear={() => setSelectedIds(new Set())}
      />

      {editing ? (
        <AssessmentForm
          initial={editing}
          vendors={meta.vendors}
          columns={visibleColumns}
          notify={notify}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null)
            load()
            loadMeta()
            loadColumns()
            if (onChanged) onChanged()
          }}
        />
      ) : null}

      {columnModal ? (
        <ColumnModal
          notify={notify}
          onClose={() => setColumnModal(false)}
          onSaved={() => { setColumnModal(false); loadColumns(); load() }}
        />
      ) : null}

      {manageModal ? (
        <ManageColumns
          columns={columns}
          notify={notify}
          onClose={() => setManageModal(false)}
          onChanged={() => { loadColumns(); load() }}
        />
      ) : null}
    </div>
  )
}

function ColumnModal({ notify, onClose, onSaved }) {
  const [form, setForm] = useState({ label: '', type: 'text', required: false, options: '', defaultValue: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const submit = async (event) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await api.post('/custom-fields', form)
      notify?.(`Column “${form.label}” added`)
      onSaved()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Add custom column">
      <div className="modal">
        <div className="modal-head">
          <div>
            <h2 className="card-title">Add custom column</h2>
            <p className="card-subtitle">Applies to every record and is included in Excel exports and reimports.</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><X size={16} /></button>
        </div>
        <form onSubmit={submit}>
          <div className="modal-body">
            {error ? <div className="mb-3 rounded-[8px] px-3 py-2 text-[12px]" style={{ background: 'var(--red-soft)', color: 'var(--red)' }}>{error}</div> : null}
            <label className="field">
              <span className="field-label">Column name</span>
              <input className="input" value={form.label} onChange={(event) => setForm((prev) => ({ ...prev, label: event.target.value }))} required maxLength={80} autoFocus />
            </label>
            <label className="field mt-3">
              <span className="field-label">Field type</span>
              <select className="input" value={form.type} onChange={(event) => setForm((prev) => ({ ...prev, type: event.target.value }))}>
                <option value="text">Text</option>
                <option value="number">Number</option>
                <option value="currency">Currency</option>
                <option value="date">Date</option>
                <option value="dropdown">Dropdown</option>
                <option value="boolean">Boolean</option>
                <option value="percentage">Percentage</option>
              </select>
            </label>
            {form.type === 'dropdown' ? (
              <label className="field mt-3">
                <span className="field-label">Dropdown values (comma or new line separated)</span>
                <textarea className="textarea" rows={3} value={form.options} onChange={(event) => setForm((prev) => ({ ...prev, options: event.target.value }))} />
              </label>
            ) : null}
            <label className="field mt-3">
              <span className="field-label">Default value</span>
              <input className="input" value={form.defaultValue} onChange={(event) => setForm((prev) => ({ ...prev, defaultValue: event.target.value }))} />
            </label>
            <label className="mt-3 flex items-center gap-2 text-[12.5px]">
              <input type="checkbox" checked={form.required} onChange={(event) => setForm((prev) => ({ ...prev, required: event.target.checked }))} />
              Mandatory
            </label>
          </div>
          <div className="modal-actions">
            <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
            <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Adding…' : 'Add column'}</button>
          </div>
        </form>
      </div>
    </div>
  )
}

function ManageColumns({ columns, notify, onClose, onChanged }) {
  const confirm = useConfirm()
  const [labels, setLabels] = useState(() => Object.fromEntries(columns.map((column) => [column.id, column.label])))
  const [busy, setBusy] = useState(false)

  const rename = async (column) => {
    const label = (labels[column.id] || '').trim()
    if (!label || label === column.label) return
    setBusy(true)
    try {
      await api.patch(`/custom-fields/${column.id}`, { label })
      notify?.('Column renamed')
      onChanged()
    } catch (err) {
      notify?.(err.message)
    } finally {
      setBusy(false)
    }
  }

  const remove = async (column) => {
    const ok = await confirm({
      title: 'Delete this custom column?',
      recordName: column.label,
      description: 'The column disappears from every record and export. Stored values are kept so the deletion can be reversed by an administrator.',
      confirmLabel: 'Delete column',
      tone: 'danger',
    })
    if (!ok) return
    try {
      await api.delete(`/custom-fields/${column.id}`)
      notify?.('Column deleted')
      onChanged()
    } catch (err) {
      notify?.(err.message)
    }
  }

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Manage custom columns">
      <div className="modal">
        <div className="modal-head">
          <div>
            <h2 className="card-title">Custom columns</h2>
            <p className="card-subtitle">Rename a column or remove it. Standard fields cannot be deleted.</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><X size={16} /></button>
        </div>
        <div className="modal-body">
          {columns.length ? columns.map((column) => (
            <div key={column.id} className="mb-2 flex items-center gap-2">
              <input
                className="input"
                value={labels[column.id] ?? column.label}
                onChange={(event) => setLabels((prev) => ({ ...prev, [column.id]: event.target.value }))}
                onBlur={() => rename(column)}
                disabled={busy}
              />
              <span className="badge badge-neutral">{column.type}</span>
              <button type="button" className="icon-btn icon-btn-danger" onClick={() => remove(column)} title="Delete column"><Trash2 size={13} /></button>
            </div>
          )) : <p className="text-[12.5px] faint">No custom columns yet.</p>}
        </div>
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>Done</button>
        </div>
      </div>
    </div>
  )
}
