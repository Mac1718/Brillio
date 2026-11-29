import { useCallback, useEffect, useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight, ClipboardList, Download, Pencil, Plus, Search, Trash2 } from 'lucide-react'
import BulkBar from '../components/BulkBar'
import { downloadRecordPdf, downloadSelectionZip } from '../lib/downloads'
import { Badge, Card, CardHeader, EmptyState, PageHeader } from '../components/ui'
import { api, toQueryString } from '../lib/api'
import { useConfirm } from '../components/ConfirmDialog'
import { useAuth } from '../auth/AuthContext'
import { assessmentBadgeTone } from '../lib/records'
import { QUARTERS } from '../lib/quarters'

const STATUSES = ['Pending', 'In Progress', 'Completed', 'Cancelled']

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
  costQ1: '',
  costQ2: '',
  costQ3: '',
  costQ4: '',
  totalBudgetFy: '',
  spendFy: '',
  savings: '',
  excess: '',
  po: '',
  poDate: '',
  pr: '',
  prDate: '',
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
  costQ1: record.costQ1 ?? '',
  costQ2: record.costQ2 ?? '',
  costQ3: record.costQ3 ?? '',
  costQ4: record.costQ4 ?? '',
  totalBudgetFy: record.totalBudgetFy ?? '',
  spendFy: record.spendFy ?? '',
  savings: record.savings ?? '',
  excess: record.excess ?? '',
  po: record.po || '',
  poDate: record.poDate || '',
  pr: record.pr || '',
  prDate: record.prDate || '',
})

function AssessmentForm({ initial, vendors, onClose, onSaved, notify }) {
  const [form, setForm] = useState(initial?.id ? fromRecord(initial) : { ...EMPTY_FORM, ...initial })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const isEdit = Boolean(initial?.id)

  const set = (key) => (event) => {
    setForm((prev) => ({ ...prev, [key]: event.target.value }))
    setError('')
  }

  const submit = async (event) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      if (isEdit) await api.patch(`/assessments/${initial.id}`, form)
      else await api.post('/assessments', form)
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
            <p className="text-[11.5px] faint">PO Date is required and determines the financial year and quarter: Q1 Jan–Mar, Q2 Apr–Jun, Q3 Jul–Sep, Q4 Oct–Dec. Amounts are recorded in Indian Rupees (₹).</p>
          </div>
          <button type="button" className="btn btn-sm" onClick={onClose}>Close</button>
        </div>

        <form onSubmit={submit} className="modal-body" noValidate>
          <div className="form-grid">
            <label className="field">
              <span className="field-label">Asset ID *</span>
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
              <span className="field-label">Location</span>
              <input className="input" value={form.location} onChange={set('location')} />
            </label>
            <label className="field">
              <span className="field-label">Asset status</span>
              <input className="input" value={form.assetStatus} onChange={set('assetStatus')} placeholder="Assigned, Available…" />
            </label>
            <label className="field">
              <span className="field-label">Vendor</span>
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
              <input className="input" value={form.costType} onChange={set('costType')} placeholder="CAPEX, OPEX, AMC…" />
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

            <div className="form-section-title span-2">Financials — Reporting Year (from PO Date)</div>
            <label className="field">
              <span className="field-label">Cost Q1</span>
              <input className="input" type="number" step="0.01" value={form.costQ1} onChange={set('costQ1')} />
            </label>
            <label className="field">
              <span className="field-label">Cost Q2</span>
              <input className="input" type="number" step="0.01" value={form.costQ2} onChange={set('costQ2')} />
            </label>
            <label className="field">
              <span className="field-label">Cost Q3</span>
              <input className="input" type="number" step="0.01" value={form.costQ3} onChange={set('costQ3')} />
            </label>
            <label className="field">
              <span className="field-label">Cost Q4</span>
              <input className="input" type="number" step="0.01" value={form.costQ4} onChange={set('costQ4')} />
            </label>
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
              <span className="field-label">PO</span>
              <input className="input" value={form.po} onChange={set('po')} placeholder="PO-000123" />
            </label>
            <label className="field">
              <span className="field-label">PO Date *</span>
              <input className="input" type="date" value={form.poDate} onChange={set('poDate')} />
            </label>
            <label className="field">
              <span className="field-label">PR</span>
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

export default function Assessments({ notify, refreshKey = 0, onChanged }) {
  const { isAdmin } = useAuth()
  const [items, setItems] = useState([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(25)
  const [search, setSearch] = useState('')
  const [filters, setFilters] = useState({ year: '', quarter: '', status: '', vendorId: '', city: '' })
  const [meta, setMeta] = useState({ vendors: [], cities: [], years: [] })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState(null)
  const [selectedIds, setSelectedIds] = useState(() => new Set())
  const [bulk, setBulk] = useState({ busy: false, label: '' })

  const loadMeta = useCallback(async () => {
    try {
      const data = await api.get('/assessments/filters')
      setMeta(data)
    } catch {
      /* filters stay empty */
    }
  }, [])

  useEffect(() => {
    loadMeta()
  }, [loadMeta, refreshKey])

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

  const downloadOne = async (record) => {
    try {
      const key = record.assetId || record.serial || record.id.slice(0, 8)
      await downloadRecordPdf('assessments', record.id, `Asset_${key}.pdf`)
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

  return (
    <div className="fade-in">
      <PageHeader
        title="Assessment Records"
        description="Every record with its PO Date and the financial year and quarter derived from it. Admins can add, edit and delete; managers and staff see the same data read-only."
        actions={
          isAdmin ? (
            <button type="button" className="btn btn-primary" onClick={() => setEditing({ ...EMPTY_FORM })}>
              <Plus size={15} /> New assessment
            </button>
          ) : null
        }
      />

      <Card className="mb-4">
        <div className="filter-bar">
          <div className="input-group">
            <Search size={14} />
            <input className="input" placeholder="Search asset, serial, employee, vendor…" value={search} onChange={(event) => { setSearch(event.target.value); setPage(1) }} />
          </div>
          <select className="input input-auto" value={filters.year} onChange={updateFilter('year')}>
            <option value="">All years</option>
            {yearOptions.map((year) => <option key={year} value={year}>{year}</option>)}
          </select>
          <select className="input input-auto" value={filters.quarter} onChange={updateFilter('quarter')}>
            <option value="">All quarters</option>
            {QUARTERS.map((quarter) => <option key={quarter} value={quarter}>{quarter}</option>)}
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
            <button type="button" className="btn btn-sm" onClick={() => { setSearch(''); setFilters({ year: '', quarter: '', status: '', vendorId: '', city: '' }); setPage(1) }}>
              Clear
            </button>
          ) : null}
        </div>
      </Card>

      <Card>
        <CardHeader title="Records" subtitle={`${total} matching record${total === 1 ? '' : 's'}`} />

        {error ? <div className="p-4 text-[12.5px]" style={{ color: 'var(--red)' }}>{error}</div> : null}

        {!error && !loading && !items.length ? (
          <EmptyState
            icon={ClipboardList}
            title={hasFilters ? 'No records match these filters' : 'No assessment records available'}
            description={hasFilters ? 'Adjust the filters or clear them to see all records.' : 'Upload an Excel file to get started, or add the first record manually.'}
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
                  <th>Asset</th>
                  <th>Vendor</th>
                  <th>PO date</th>
                  <th>Year (PO)</th>
                  <th>Quarter (PO)</th>
                  <th>Status</th>
                  <th>Source</th>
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
                    <td>
                      <div className="font-medium">{record.assetId || record.serial || record.projectId || record.memo || '—'}</div>
                      <div className="max-w-[260px] truncate text-[11.5px] faint">
                        {[record.projectName, record.name || record.category, record.department, record.location].filter(Boolean).join(' · ') || '—'}
                      </div>
                    </td>
                    <td>
                      <div>{record.vendorName || '—'}</div>
                      <div className="text-[11.5px] faint">{record.vendorCity || ''}</div>
                    </td>
                    <td className="mono">
                      {record.poDate || <Badge tone="amber">No PO Date</Badge>}
                    </td>
                    <td className="mono">{record.assessmentYear ?? '—'}</td>
                    <td><Badge tone="neutral">{record.assessmentQuarter || '—'}</Badge></td>
                    <td><Badge tone={assessmentBadgeTone(record.assessmentStatus)}>{record.assessmentStatus}</Badge></td>
                    <td className="text-[11.5px] faint">{record.source === 'excel' ? 'Excel' : 'Manual'}</td>
                    <td>
                      <div className="flex justify-end gap-1">
                        <button
                          type="button"
                          className="icon-btn"
                          onClick={() => downloadOne(record)}
                          aria-label={`Download PDF for ${record.assetId || record.name || 'this assessment'}`}
                          title="Download PDF"
                        >
                          <Download size={14} />
                        </button>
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
          notify={notify}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null)
            load()
            loadMeta()
            if (onChanged) onChanged()
          }}
        />
      ) : null}
    </div>
  )
}
