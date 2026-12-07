import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDownUp, Boxes, CalendarClock, Columns3, Download, FileSpreadsheet, FileText, Pencil, Plus, Search, ShieldAlert, Trash2, UploadCloud } from 'lucide-react'
import BulkBar from '../components/BulkBar'
import { downloadSelectionZip, downloadSoftwareRecords, downloadSoftwareColumns } from '../lib/downloads'
import DownloadRecordsDialog from '../components/DownloadRecordsDialog'
import DownloadColumnsDialog from '../components/DownloadColumnsDialog'
import { Badge, Card, CardHeader, EmptyState, KpiCard, PageHeader } from '../components/ui'
import { BarChartView, ChartFrame, NoChartData, TrendLineView } from '../components/charts'
import SamImportPanel from '../components/SamImportPanel'
import { CustomColumnDialog, ManageColumnsDialog } from '../components/CustomColumnDialogs'
import { api, toQueryString } from '../lib/api'
import { formatCurrency } from '../lib/format'
import { useConfirm } from '../components/ConfirmDialog'
import { useAuth } from '../auth/AuthContext'

const SAM_DOWNLOAD_FORMATS = [
  { value: 'xlsx', label: 'Excel', extension: '.xlsx', Icon: FileSpreadsheet },
  { value: 'pdf', label: 'PDF', extension: '.pdf', Icon: FileText },
]

const SAM_STANDARD_COLUMNS = [
  { key: 'name', label: 'Software Name' },
  { key: 'vendorName', label: 'Vendor' },
  { key: 'softwareStatus', label: 'Status' },
  { key: 'expiryDate', label: 'Expire Date' },
]

const EMPTY = {
  name: '',
  vendorName: '',
  softwareStatus: '',
  purchasedDate: '',
  expiryDate: '',
}

// Every SAM value is optional, so an empty value is displayed as a dash. The
// dash is display-only: the API stores NULL and never receives this value.
const show = (value) => {
  if (value == null) return '-'
  const text = String(value).trim()
  return text === '' ? '-' : text
}

const showCustom = (value, column) => {
  if (value == null || String(value).trim() === '') return '-'
  if (column?.type === 'currency') return formatCurrency(value)
  if (column?.type === 'boolean') {
    const text = String(value).trim().toLowerCase()
    if (['1', 'true', 'yes'].includes(text)) return 'Yes'
    if (['0', 'false', 'no'].includes(text)) return 'No'
  }
  return String(value)
}

const filledCustom = (columns = [], custom = {}) =>
  Object.fromEntries(columns.map((column) => [column.key, custom?.[column.key] == null ? '' : String(custom[column.key])]))

const STATUSES = ['Active', 'Inactive', 'Suspended', 'Retired']

const EXPIRY_META = {
  active: { tone: 'green', label: 'Active' },
  expiring60: { tone: 'amber', label: 'Expiring soon' },
  expiring30: { tone: 'amber', label: 'Expiring within 30 days' },
  expired: { tone: 'red', label: 'Expired' },
  unknown: { tone: 'neutral', label: 'No expire date' },
}

const SORTS = [
  { value: 'expiry-asc', label: 'Expire date · soonest first' },
  { value: 'expiry-desc', label: 'Expire date · latest first' },
  { value: 'purchase-desc', label: 'Purchase date · newest first' },
  { value: 'purchase-asc', label: 'Purchase date · oldest first' },
  { value: 'name-asc', label: 'Software name · A to Z' },
]

const filled = (record) =>
  Object.fromEntries(
    Object.keys(EMPTY).map((key) => {
      const value = record?.[key]
      return [key, value == null ? '' : String(value)]
    }),
  )

const daysLabel = (days) => {
  if (days == null) return '-'
  if (days === 0) return 'Expires today'
  if (days > 0) return `${days} day${days === 1 ? '' : 's'} left`
  return `${Math.abs(days)} day${Math.abs(days) === 1 ? '' : 's'} ago`
}

const downloadTemplate = async (notify) => {
  try {
    const response = await fetch('/api/software/template', { credentials: 'include' })
    if (!response.ok) throw new Error('Could not download the SAM template')
    const blob = await response.blob()
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'SAM-Software-Template.xlsx'
    document.body.appendChild(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(url)
  } catch (error) {
    notify?.(error.message)
  }
}

function SoftwareForm({ initial, statuses, columns = [], onClose, onSaved, notify }) {
  const [form, setForm] = useState(filled(initial))
  const [custom, setCustom] = useState(() => filledCustom(columns, initial?.custom))
  const [errors, setErrors] = useState({})
  const [formError, setFormError] = useState('')
  const [busy, setBusy] = useState(false)
  const isEdit = Boolean(initial?.id)

  const set = (key) => (event) => {
    setForm((prev) => ({ ...prev, [key]: event.target.value }))
    setErrors((prev) => ({ ...prev, [key]: undefined }))
    setFormError('')
  }

  const setCustomValue = (key) => (event) => {
    setCustom((prev) => ({ ...prev, [key]: event.target.value }))
    setFormError('')
  }

  const customInput = (column) => {
    const value = custom[column.key] ?? ''
    if (column.type === 'boolean') {
      return (
        <select className="input" value={value} onChange={setCustomValue(column.key)}>
          <option value="">-</option>
          <option value="true">Yes</option>
          <option value="false">No</option>
        </select>
      )
    }
    if (column.type === 'date') {
      return <input className="input" type="date" value={value} onChange={setCustomValue(column.key)} />
    }
    if (column.type === 'number' || column.type === 'currency' || column.type === 'percentage') {
      return <input className="input" type="number" step="any" value={value} onChange={setCustomValue(column.key)} />
    }
    if (column.type === 'dropdown') {
      return (
        <select className="input" value={value} onChange={setCustomValue(column.key)}>
          <option value="">-</option>
          {(column.options || []).map((option) => <option key={option} value={option}>{option}</option>)}
        </select>
      )
    }
    if (column.type === 'multiline') {
      return <textarea className="textarea" rows={3} value={value} onChange={setCustomValue(column.key)} />
    }
    return <input className="input" value={value} onChange={setCustomValue(column.key)} />
  }

  const submit = async (event) => {
    event.preventDefault()
    setBusy(true)
    setFormError('')
    const payload = { ...form, custom }
    try {
      if (isEdit) await api.patch(`/software/${initial.id}`, payload)
      else await api.post('/software', payload)
      notify?.(isEdit ? 'Software record updated' : 'Software record added')
      onSaved()
    } catch (error) {
      if (error.fields) setErrors(error.fields)
      setFormError(error.message)
    } finally {
      setBusy(false)
    }
  }

  const fields = (
    <>
      <div className="form-grid">
        <label className="field span-2">
          <span className="field-label">Software name</span>
          <input className="input" value={form.name} onChange={set('name')} placeholder="Microsoft 365 Business" />
        </label>
        <label className="field">
          <span className="field-label">Software vendor</span>
          <input className="input" value={form.vendorName} onChange={set('vendorName')} placeholder="Microsoft" />
        </label>
        <label className="field">
          <span className="field-label">Software status</span>
          <input className="input" list="sam-statuses" value={form.softwareStatus} onChange={set('softwareStatus')} placeholder="Active" />
          <datalist id="sam-statuses">
            {statuses.map((status) => <option key={status} value={status} />)}
          </datalist>
        </label>
        <label className="field">
          <span className="field-label">Purchase date</span>
          <input className="input" type="date" value={form.purchasedDate} onChange={set('purchasedDate')} />
          {errors.purchasedDate ? <span className="field-error">{errors.purchasedDate}</span> : null}
        </label>
        <label className="field">
          <span className="field-label">Expire date</span>
          <input className="input" type="date" value={form.expiryDate} onChange={set('expiryDate')} />
          {errors.expiryDate ? <span className="field-error">{errors.expiryDate}</span> : null}
        </label>
      </div>

      {columns.length ? (
        <div className="form-grid">
          {columns.map((column) => (
            <label key={column.id} className="field">
              <span className="field-label">{column.label}</span>
              {customInput(column)}
            </label>
          ))}
        </div>
      ) : null}

      {formError ? <div className="auth-error">{formError}</div> : null}
    </>
  )

  const actions = (
    <div className={isEdit ? 'modal-actions sam-edit-footer' : 'modal-actions'}>
      <button type="button" className="btn" onClick={onClose}>Cancel</button>
      <button type="submit" className="btn btn-primary" disabled={busy}>
        {busy ? 'Saving…' : isEdit ? 'Save changes' : 'Add software'}
      </button>
    </div>
  )

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-label={isEdit ? 'Edit software' : 'Add software'}>
      <div className={isEdit ? 'modal sam-edit-modal' : 'modal'}>
        <div className="modal-head">
          <div>
            <h3>{isEdit ? 'Edit Software Record' : 'Add Software Record'}</h3>
            <p className="text-[11.5px] faint">Every field is optional — leave anything blank and it is stored as an empty value.</p>
          </div>
          <button type="button" className="btn btn-sm" onClick={onClose}>Close</button>
        </div>

        <form onSubmit={submit} className={isEdit ? 'sam-edit-form' : 'modal-body'} noValidate>
          {isEdit ? <div className="modal-body sam-edit-body">{fields}</div> : fields}
          {actions}
        </form>
      </div>
    </div>
  )
}

function CustomColumnForm({ onClose, onSaved, notify }) {
  const [form, setForm] = useState({ label: '', type: 'text', options: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const submit = async (event) => {
    event.preventDefault()
    if (!form.label.trim()) {
      setError('Enter a column name')
      return
    }
    setBusy(true)
    setError('')
    try {
      await api.post('/custom-fields', {
        module: 'software',
        label: form.label.trim(),
        type: form.type,
        options: form.type === 'dropdown' ? form.options : undefined,
      })
      notify?.(`Column “${form.label.trim()}” added to SAM`)
      onSaved()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Add SAM custom column">
      <div className="modal">
        <div className="modal-head">
          <div>
            <h3>Add a custom column</h3>
            <p className="text-[11.5px] faint">
              Custom columns are optional everywhere and appear in the SAM table, form, Excel import and PDF export.
            </p>
          </div>
          <button type="button" className="btn btn-sm" onClick={onClose}>Close</button>
        </div>
        <form onSubmit={submit} className="modal-body" noValidate>
          <div className="form-grid">
            <label className="field">
              <span className="field-label">Column name</span>
              <input
                className="input"
                value={form.label}
                onChange={(event) => setForm((prev) => ({ ...prev, label: event.target.value }))}
                placeholder="Cost center"
              />
            </label>
            <label className="field">
              <span className="field-label">Type</span>
              <select
                className="input"
                value={form.type}
                onChange={(event) => setForm((prev) => ({ ...prev, type: event.target.value }))}
              >
                <option value="text">Text</option>
                <option value="multiline">Multiline Text</option>
                <option value="number">Number</option>
                <option value="currency">Currency (INR)</option>
                <option value="date">Date</option>
                <option value="dropdown">Dropdown</option>
                <option value="boolean">Yes/No</option>
              </select>
            </label>
            {form.type === 'dropdown' ? (
              <label className="field" style={{ gridColumn: '1 / -1' }}>
                <span className="field-label">Dropdown options (comma or new line separated)</span>
                <textarea
                  className="textarea"
                  rows={2}
                  value={form.options}
                  onChange={(event) => setForm((prev) => ({ ...prev, options: event.target.value }))}
                />
              </label>
            ) : null}
          </div>
          {error ? <div className="auth-error">{error}</div> : null}
          <div className="modal-actions">
            <button type="button" className="btn" onClick={onClose}>Cancel</button>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? 'Saving…' : 'Add column'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

export default function Sam({ notify, refreshKey = 0 }) {
  const { isAdmin } = useAuth()
  const [items, setItems] = useState([])
  const [summary, setSummary] = useState({ total: 0, active: 0, expired: 0, expiring30: 0, unknown: 0 })
  const [byVendor, setByVendor] = useState([])
  const [expiryTrend, setExpiryTrend] = useState([])
  const [statuses, setStatuses] = useState(STATUSES)
  const [columns, setColumns] = useState([])
  const [manageColumns, setManageColumns] = useState(false)
  const [columnForm, setColumnForm] = useState(false)
  const [filters, setFilters] = useState({ search: '', softwareStatus: '', sort: 'expiry-asc' })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState(null)
  const [uploading, setUploading] = useState(false)
  const [downloadOpen, setDownloadOpen] = useState(false)
  const [downloadRecord, setDownloadRecord] = useState(null)
  const [columnDownloadOpen, setColumnDownloadOpen] = useState(false)
  const [selectedIds, setSelectedIds] = useState(() => new Set())
  const [bulk, setBulk] = useState({ busy: false, label: '' })
  const recordsScrollRef = useRef(null)
  const recordsTableRef = useRef(null)
  const topScrollRef = useRef(null)
  const [recordsScrollWidth, setRecordsScrollWidth] = useState({ content: 0, viewport: 0 })

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const [data, fieldData] = await Promise.all([
        api.get(`/software${toQueryString(filters)}`),
        api.get('/custom-fields?module=software'),
      ])
      setItems(data.items)
      setColumns(fieldData.items || [])
      setSummary(data.summary)
      setByVendor(data.byVendor || [])
      setExpiryTrend(data.expiryTrend || [])
      setStatuses(data.filters?.statuses?.length ? data.filters.statuses : STATUSES)
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }, [filters])

  useEffect(() => {
    const timer = setTimeout(load, 180)
    return () => clearTimeout(timer)
  }, [load, refreshKey])

  useEffect(() => {
    const scrollContainer = recordsScrollRef.current
    const table = recordsTableRef.current
    if (!scrollContainer || !table) {
      setRecordsScrollWidth({ content: 0, viewport: 0 })
      return undefined
    }

    const measure = () => {
      const next = {
        content: table.scrollWidth,
        viewport: scrollContainer.clientWidth,
      }
      setRecordsScrollWidth((current) =>
        current.content === next.content && current.viewport === next.viewport ? current : next,
      )
    }

    measure()
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(scrollContainer)
    observer?.observe(table)
    window.addEventListener('resize', measure)

    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [items, columns])

  useEffect(() => {
    // Keep the page from scrolling behind SAM modals and the import panel.
    if (editing || columnForm || uploading) {
      document.body.classList.add('body-modal-open')
    } else {
      document.body.classList.remove('body-modal-open')
    }
    return () => document.body.classList.remove('body-modal-open')
  }, [editing, columnForm, uploading])

  const update = (key) => (event) => setFilters((prev) => ({ ...prev, [key]: event.target.value }))

  const confirm = useConfirm()

  const toggleSelected = (id) =>
    setSelectedIds((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const allPageSelected = items.length > 0 && items.every((item) => selectedIds.has(item.id))
  const togglePage = () =>
    setSelectedIds((current) => {
      const next = new Set(current)
      if (items.every((item) => next.has(item.id))) items.forEach((item) => next.delete(item.id))
      else items.forEach((item) => next.add(item.id))
      return next
    })

  const downloadSelected = async () => {
    const ids = [...selectedIds]
    if (!ids.length || bulk.busy) return
    setBulk({ busy: true, label: `Preparing ${ids.length} PDF${ids.length === 1 ? '' : 's'}…` })
    try {
      const result = await downloadSelectionZip('software', ids, 'Selected_Software.zip')
      notify?.(`${result.count || ids.length} PDFs downloaded as ${result.filename}`)
    } catch (err) {
      notify?.(err.message)
    } finally {
      setBulk({ busy: false, label: '' })
    }
  }

  const downloadData = async (format, ids) => {
    const result = await downloadSoftwareRecords(format, {}, null, ids)
    const count = result.count ?? ids.length
    notify?.(`${count} software record${count === 1 ? '' : 's'} downloaded as ${result.filename}`)
  }

  const removeSelected = async () => {
    const ids = [...selectedIds]
    if (!ids.length || bulk.busy) return
    const approved = await confirm({
      title: 'Move to Recycle Bin?',
      recordName: `${ids.length} selected software record${ids.length === 1 ? '' : 's'}`,
      description:
        'The selected licences disappear from SAM listings and renewal alerts. They stay in the Recycle Bin for 72 hours and can be restored together from there.',
      confirmLabel: `Move ${ids.length} to Recycle Bin`,
    })
    if (!approved) return
    setBulk({ busy: true, label: 'Moving to the Recycle Bin…' })
    try {
      const result = await api.post('/software/bulk-delete', { ids })
      notify?.(`${result.deleted} software record${result.deleted === 1 ? '' : 's'} moved to the Recycle Bin`)
      setSelectedIds(new Set())
      load()
    } catch (err) {
      notify?.(err.message)
    } finally {
      setBulk({ busy: false, label: '' })
    }
  }

  const remove = async (item) => {
    const approved = await confirm({
      title: 'Move to Recycle Bin?',
      recordName: item.name || 'Software record',
      recordMeta: [item.vendorName, item.licenceType, item.expiryDate ? `Expires ${item.expiryDate}` : '']
        .filter(Boolean)
        .join(' · '),
      description:
        'This licence disappears from SAM listings and renewal alerts. It stays in the Recycle Bin for 72 hours and can be restored with its original details.',
    })
    if (!approved) return
    try {
      await api.delete(`/software/${item.id}`)
      notify?.('Software record moved to the Recycle Bin')
      load()
    } catch (err) {
      notify?.(err.message)
    }
  }

  const hasFilters = Boolean(filters.search || filters.softwareStatus || filters.sort !== 'expiry-asc')
  const downloadColumns = useMemo(
    () => [
      ...SAM_STANDARD_COLUMNS,
      ...columns.map((column) => ({ key: `custom|${column.key}`, label: column.label })),
    ],
    [columns],
  )

  const downloadSelectedColumns = async (columnKeys, format) => {
    const result = await downloadSoftwareColumns(columnKeys, format, filters)
    notify?.(`${result.count || 0} software record${result.count === 1 ? '' : 's'} downloaded for ${columnKeys.length} column${columnKeys.length === 1 ? '' : 's'} as ${result.filename}`)
  }

  return (
    <div className="fade-in">
      <PageHeader
        title="SAM – Software Asset Management"
        description="Software licences with expiry monitoring derived from each record's expire date. Statistics are calculated live from stored SAM records."
        actions={
          isAdmin ? (
            <>
              <button type="button" className="btn" onClick={() => downloadTemplate(notify)}>
                <Download size={15} /> Download Template
              </button>
              <button type="button" className="btn" onClick={() => setColumnForm(true)}>
                <Plus size={15} /> Add Column
              </button>
              <button type="button" className="btn" onClick={() => setManageColumns(true)}>
                <Columns3 size={15} /> Manage Columns
              </button>
              <button type="button" className="btn" onClick={() => setUploading(true)}>
                <UploadCloud size={15} /> Upload Excel
              </button>
              <button type="button" className="btn btn-primary" onClick={() => setEditing({ ...EMPTY })}>
                <Plus size={15} /> Add Row
              </button>
            </>
          ) : null
        }
      />

      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard label="Total Software" value={summary.total} tone="brand" icon={Boxes} foot={hasFilters ? 'Matching current filters' : 'All SAM records'} />
        <KpiCard label="Active Software" value={summary.active} tone="green" icon={Boxes} foot="Expire date more than 30 days away" />
        <KpiCard label="Expired Software" value={summary.expired} tone="red" icon={ShieldAlert} foot={summary.expired ? 'Expire date has passed' : 'Nothing expired'} />
        <KpiCard label="Expiring Soon" value={summary.expiring30} tone="amber" icon={CalendarClock} foot="Expires today or within 30 days" />
      </div>

      {items.length ? (
        <div className="mb-4 grid gap-4 lg:grid-cols-2">
          <ChartFrame
            title="Software Vendor Distribution"
            subtitle={
              byVendor.length
                ? `${byVendor.length} vendor${byVendor.length === 1 ? '' : 's'} in view · top ${Math.min(8, byVendor.length)} shown`
                : 'No vendor values in view'
            }
            height={280}
          >
            {byVendor.length ? (
              <BarChartView data={byVendor.slice(0, 8)} horizontal name="Licences" />
            ) : (
              <NoChartData message="No software vendor values were recorded for these records." fields="Vendor column" />
            )}
          </ChartFrame>

          <ChartFrame
            title="Software Expiry Trend"
            subtitle="Records by expire-date month"
            height={280}
          >
            {expiryTrend.length ? (
              <TrendLineView data={expiryTrend} dataKey="value" name="Records" />
            ) : (
              <NoChartData message="No expire dates available for these records." fields="Expire Date column" />
            )}
          </ChartFrame>
        </div>
      ) : null}

      <Card className="mb-4">
        <div className="filter-bar">
          <div className="input-group">
            <Search size={14} />
            <input
              className="input"
              placeholder="Search name, vendor, status, expiry date…"
              value={filters.search}
              onChange={update('search')}
              aria-label="Search software records by name, vendor, status, expiry date or licence type"
            />
          </div>
          <select className="input input-auto" value={filters.softwareStatus} onChange={update('softwareStatus')}>
            <option value="">All statuses</option>
            {statuses.map((status) => (
              <option key={status} value={status}>{status}</option>
            ))}
          </select>
          <select className="input input-auto" value={filters.sort} onChange={update('sort')} aria-label="Sort records">
            {SORTS.map((sort) => <option key={sort.value} value={sort.value}>{sort.label}</option>)}
          </select>
          {hasFilters ? (
            <button type="button" className="btn btn-sm" onClick={() => setFilters({ search: '', softwareStatus: '', sort: 'expiry-asc' })}>
              Clear
            </button>
          ) : null}
          <button type="button" className="btn btn-sm" onClick={() => { setDownloadRecord(null); setDownloadOpen(true) }} disabled={loading}>
            <Download size={14} /> Download
          </button>
          <button type="button" className="btn btn-sm" onClick={() => setColumnDownloadOpen(true)} disabled={loading}>
            <Columns3 size={14} /> Download by Column
          </button>
        </div>
      </Card>

      <Card>
        <CardHeader
          title="Software Records"
          subtitle={`${items.length} record${items.length === 1 ? '' : 's'} · expired in red, expiring within 30 days in amber, active in green`}
          action={<span className="flex items-center gap-1 text-[11px] faint"><ArrowDownUp size={12} /> Sorted as selected</span>}
        />

        {error ? <div className="p-4 text-[12.5px]" style={{ color: 'var(--red)' }}>{error}</div> : null}

        {!error && !loading && !items.length ? (
          <EmptyState
            icon={Boxes}
            title={hasFilters ? 'No software matches these filters' : 'No software records yet'}
            description={
              hasFilters
                ? 'Clear or widen the filters to see the full SAM register.'
                : isAdmin
                  ? 'Upload a SAM Excel workbook or add the first software record manually.'
                  : 'An administrator needs to upload or add software records before this module has data.'
            }
          />
        ) : null}

        {items.length ? (
          <>
            {recordsScrollWidth.content > recordsScrollWidth.viewport + 1 ? (
              <div
                ref={topScrollRef}
                className="sam-records-top-scroll"
                role="region"
                aria-label="Scroll Software Records horizontally"
                tabIndex={0}
                onScroll={(event) => {
                  const tableContainer = recordsScrollRef.current
                  if (tableContainer && Math.abs(tableContainer.scrollLeft - event.currentTarget.scrollLeft) > 1) {
                    tableContainer.scrollLeft = event.currentTarget.scrollLeft
                  }
                }}
              >
                <div style={{ width: recordsScrollWidth.content, height: 1 }} />
              </div>
            ) : null}
            <div
              ref={recordsScrollRef}
              className="table-scroll"
              onScroll={(event) => {
                const topScrollbar = topScrollRef.current
                if (topScrollbar && Math.abs(topScrollbar.scrollLeft - event.currentTarget.scrollLeft) > 1) {
                  topScrollbar.scrollLeft = event.currentTarget.scrollLeft
                }
              }}
            >
            <table className="data-table" ref={recordsTableRef}>
              <thead>
                <tr>
                  <th className="w-9">
                    <input
                      type="checkbox"
                      className="row-check"
                      checked={allPageSelected}
                      onChange={togglePage}
                      aria-label="Select every software record on this page"
                    />
                  </th>
                  <th>Software Name</th>
                  <th>Vendor</th>
                  <th>Status</th>
                  <th>Expire Date</th>
                  {columns.map((column) => <th key={column.id}>{column.label}</th>)}
                  <th className="text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => {
                  const expiryMeta = EXPIRY_META[item.expiryState] || EXPIRY_META.unknown
                  const rowClass =
                    item.expiryState === 'expired'
                      ? 'sam-row-expired'
                      : item.expiryState === 'expiring30'
                        ? 'sam-row-expiring'
                        : item.expiryState === 'active'
                          ? 'sam-row-active'
                          : ''
                  return (
                    <tr key={item.id} className={rowClass}>
                      <td>
                        <input
                          type="checkbox"
                          className="row-check"
                          checked={selectedIds.has(item.id)}
                          onChange={() => toggleSelected(item.id)}
                          aria-label={`Select ${item.name}`}
                        />
                      </td>
                      <td className="font-medium">
                        <span title={item.name || undefined}>{show(item.name)}</span>
                        {item.source === 'excel' ? <span className="ml-1.5 text-[10px] faint">Excel</span> : null}
                      </td>
                      <td>{show(item.vendorName)}</td>
                      <td>
                        <div className="flex items-center gap-1.5">
                          <span className={`sam-dot sam-dot-${expiryMeta.tone}`} aria-hidden="true" />
                          <span>{show(item.softwareStatus)}</span>
                        </div>
                        {item.statusConflict ? (
                          <div className="mt-0.5 max-w-[240px] whitespace-normal text-[10.5px]" style={{ color: 'var(--amber)' }}>
                            {item.statusConflict}
                          </div>
                        ) : null}
                      </td>
                      <td className="mono">
                        <div style={{ color: item.expiryState === 'expired' ? 'var(--red)' : item.expiryState === 'expiring30' ? 'var(--amber)' : undefined }}>
                          {show(item.expiryDate)}
                        </div>
                        <div className="text-[10.5px] faint">{daysLabel(item.daysRemaining)}</div>
                      </td>
                      {columns.map((column) => (
                        <td key={column.id} className="max-w-[180px] truncate" title={showCustom(item.custom?.[column.key], column)}>
                          {showCustom(item.custom?.[column.key], column)}
                        </td>
                      ))}
                      <td>
                        <div className="flex justify-end gap-1">
                          <button
                            type="button"
                            className="icon-btn"
                            aria-label={`Download ${item.name}`}
                            title="Download Record"
                            onClick={() => {
                              setDownloadRecord(item)
                              setDownloadOpen(true)
                            }}
                          >
                            <Download size={14} />
                          </button>
                          {isAdmin ? (
                            <>
                              <button type="button" className="icon-btn" onClick={() => setEditing(item)} aria-label={`Edit ${item.name}`}><Pencil size={14} /></button>
                              <button type="button" className="icon-btn" style={{ color: 'var(--red)' }} onClick={() => remove(item)} aria-label={`Delete ${item.name}`}><Trash2 size={14} /></button>
                            </>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            </div>
          </>
        ) : null}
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
        <SoftwareForm
          initial={editing}
          statuses={statuses}
          columns={columns}
          notify={notify}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null)
            load()
          }}
        />
      ) : null}

      {uploading ? (
        <SamImportPanel
          notify={notify}
          onClose={() => setUploading(false)}
          onImported={() => {
            setUploading(false)
            load()
          }}
        />
      ) : null}
      <DownloadRecordsDialog
        open={downloadOpen}
        onClose={() => {
          setDownloadOpen(false)
          setDownloadRecord(null)
        }}
        onDownload={downloadData}
        records={downloadRecord ? [downloadRecord] : items}
        initialSelectedId={downloadRecord?.id}
        formats={SAM_DOWNLOAD_FORMATS}
        title={downloadRecord ? 'Download SAM Record' : 'Download SAM Records'}
        description={downloadRecord ? 'Choose a format for this software record.' : 'Select the software records and file format to download.'}
        viewportSafe
      />
      <DownloadColumnsDialog
        open={columnDownloadOpen}
        columns={downloadColumns}
        onClose={() => setColumnDownloadOpen(false)}
        onDownload={downloadSelectedColumns}
        title="Download SAM by Column"
        description="Select the SAM columns and file format to download."
        defaultSelectedKey="name"
        formats={SAM_DOWNLOAD_FORMATS}
        viewportSafe
      />

      {manageColumns ? (
        <ManageColumnsDialog
          columns={columns}
          module="software"
          notify={notify}
          onClose={() => setManageColumns(false)}
          onChanged={() => {
            load()
          }}
        />
      ) : null}
      {columnForm ? (
        <CustomColumnDialog
          module="software"
          notify={notify}
          onClose={() => setColumnForm(false)}
          onSaved={() => { setColumnForm(false); load() }}
        />
      ) : null}
    </div>
  )
}
