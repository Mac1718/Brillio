import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Columns3, Download, Eye, FileSpreadsheet, FileText, Pencil, Plus, Search, Trash2, Upload, X,
  ChevronLeft, ChevronRight,
} from 'lucide-react'
import BulkBar from '../components/BulkBar'
import DownloadRecordsDialog from '../components/DownloadRecordsDialog'
import DownloadColumnsDialog from '../components/DownloadColumnsDialog'
import { CustomColumnDialog, ManageColumnsDialog } from '../components/CustomColumnDialogs'
import { Card, CardHeader, DataList, PageHeader } from '../components/ui'
import HardwareEditor from '../components/HardwareEditor'
import HardwareImportPanel from '../components/HardwareImportPanel'
import { useConfirm } from '../components/ConfirmDialog'
import { api, toQueryString } from '../lib/api'
import { downloadHardwareColumns, downloadHardwareRecord, downloadHardwareRecords } from '../lib/downloads'
import { formatCurrency } from '../lib/format'
import { HARDWARE_FIELDS } from '../lib/hardwareFields'
import { useAuth } from '../auth/AuthContext'
import { usePersistentState } from '../lib/storage'

const DEFAULT_VISIBLE = HARDWARE_FIELDS.map((field) => field.key)
const PAGE_SIZES = [25, 50, 100, 200]

const HARDWARE_DOWNLOAD_FORMATS = [
  { value: 'xlsx', label: 'Excel', extension: '.xlsx', Icon: FileSpreadsheet },
  { value: 'pdf', label: 'PDF', extension: '.pdf', Icon: FileText },
]

/** Empty values display as a dash; the dash is never sent back to the API. */
const show = (value) => (value == null || String(value).trim() === '' ? <span className="faint">-</span> : value)

const showCustom = (value, column) => {
  if (value == null || String(value).trim() === '') return <span className="faint">-</span>
  if (column?.type === 'currency') return formatCurrency(value)
  if (column?.type === 'boolean') {
    const text = String(value).trim().toLowerCase()
    if (['1', 'true', 'yes'].includes(text)) return 'Yes'
    if (['0', 'false', 'no'].includes(text)) return 'No'
  }
  return String(value)
}

export default function Hardware({ notify, refreshKey = 0, onChanged }) {
  const { canWriteHardware } = useAuth()
  const confirm = useConfirm()
  const [data, setData] = useState({ items: [], total: 0, allTotal: 0, facets: {}, customColumns: [] })
  const [customColumns, setCustomColumns] = useState([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [filters, setFilters] = useState({})
  const [sort, setSort] = useState('updatedAt')
  const [dir, setDir] = useState('desc')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(50)
  const [selected, setSelected] = useState(() => new Set())
  const [visible, setVisible] = usePersistentState('itam.hardware.columns.v1', DEFAULT_VISIBLE)
  const [hiddenCustom, setHiddenCustom] = usePersistentState('itam.hardware.customColumns.v1', [])
  const [columnsOpen, setColumnsOpen] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
  const [editing, setEditing] = useState(null)
  const [details, setDetails] = useState(null)
  const [importing, setImporting] = useState(false)
  const [columnForm, setColumnForm] = useState(false)
  const [manageColumns, setManageColumns] = useState(false)
  const [downloadOpen, setDownloadOpen] = useState(false)
  const [downloadRecord, setDownloadRecord] = useState(null)
  const [columnDownloadOpen, setColumnDownloadOpen] = useState(false)
  const [bulk, setBulk] = useState({ busy: false, label: '' })
  const [reloadKey, setReloadKey] = useState(0)
  const columnsRef = useRef(null)
  const exportRef = useRef(null)

  const visibleColumns = useMemo(
    () => HARDWARE_FIELDS.filter((field) => visible.includes(field.key)),
    [visible],
  )
  const visibleCustom = useMemo(
    () => customColumns.filter((column) => !hiddenCustom.includes(column.key)),
    [customColumns, hiddenCustom],
  )

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const query = toQueryString({ search, sort, dir, page, pageSize, ...filters })
      const result = await api.get(`/hardware${query}`)
      setData(result)
      setCustomColumns(result.customColumns || [])
      setError('')
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }, [search, sort, dir, page, pageSize, filters])

  useEffect(() => {
    const timer = window.setTimeout(load, search ? 250 : 0)
    return () => window.clearTimeout(timer)
  }, [load, refreshKey, reloadKey, search])

  useEffect(() => {
    const onPointerDown = (event) => {
      if (columnsRef.current && !columnsRef.current.contains(event.target)) setColumnsOpen(false)
      if (exportRef.current && !exportRef.current.contains(event.target)) setExportOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [])

  const refresh = () => {
    setReloadKey((value) => value + 1)
    onChanged?.()
  }

  const setFilter = (key, value) => {
    setPage(1)
    setFilters((prev) => {
      const next = { ...prev }
      if (!value) delete next[`col_${key}`]
      else next[`col_${key}`] = value
      return next
    })
  }

  // Every active filter is part of a download, so a filtered export contains
  // exactly the rows the table shows.
  const downloadFilters = useMemo(() => ({ search, sort, dir, ...filters }), [search, sort, dir, filters])

  const handleDownload = async (format, ids) => {
    const result = await downloadHardwareRecords(format, downloadFilters, null, { ids: ids || [] })
    notify?.(`${result.count || 0} Hardware record${result.count === 1 ? '' : 's'} downloaded as ${result.filename}`)
  }

  const runExport = async (format, scope) => {
    setExportOpen(false)
    const ids = scope === 'selection' ? [...selected] : []
    if (scope === 'selection' && !ids.length) {
      notify?.('Select at least one Hardware record first')
      return
    }
    try {
      const result = await downloadHardwareRecords(format, downloadFilters, null, { ids, scope: ids.length ? 'selection' : scope })
      notify?.(`${result.count || 0} Hardware record${result.count === 1 ? '' : 's'} downloaded as ${result.filename}`)
    } catch (err) {
      notify?.(err.message)
    }
  }

  const handleDownloadColumns = async (columnKeys, format) => {
    try {
      const result = await downloadHardwareColumns(columnKeys, format, downloadFilters)
      notify?.(`${result.count || 0} Hardware record${result.count === 1 ? '' : 's'} downloaded for ${columnKeys.length} column${columnKeys.length === 1 ? '' : 's'} as ${result.filename}`)
    } catch (err) {
      notify?.(err.message)
    }
  }

  const downloadOne = async (item, format = 'pdf') => {
    try {
      const result = await downloadHardwareRecord(item.id, format)
      notify?.(`Downloaded ${result.filename}`)
    } catch (err) {
      notify?.(err.message)
    }
  }

  const remove = async (item) => {
    const ok = await confirm({
      title: 'Move this Hardware record to the Recycle Bin?',
      recordName: item.assetTag || item.serialNumber || 'Hardware record',
      recordMeta: [item.modelDisplayName || item.model, item.assignedTo].filter(Boolean).join(' · '),
      description:
        'The record disappears from the Hardware register. It stays in the Recycle Bin for 72 hours and can be restored with its original values. Budget and SAM are not affected.',
    })
    if (!ok) return
    try {
      await api.delete(`/hardware/${item.id}`)
      notify?.('Hardware record moved to the Recycle Bin')
      setSelected((prev) => {
        const next = new Set(prev)
        next.delete(item.id)
        return next
      })
      refresh()
    } catch (err) {
      notify?.(err.message)
    }
  }

  const removeSelected = async () => {
    const ids = [...selected]
    if (!ids.length || bulk.busy) return
    const ok = await confirm({
      title: 'Move these Hardware records to the Recycle Bin?',
      recordName: `${ids.length} selected Hardware record${ids.length === 1 ? '' : 's'}`,
      description:
        'The selected records disappear from the Hardware register. They stay in the Recycle Bin for 72 hours and can be restored together. Budget and SAM are not affected.',
      confirmLabel: `Move ${ids.length} to Recycle Bin`,
    })
    if (!ok) return
    setBulk({ busy: true, label: 'Moving to the Recycle Bin…' })
    try {
      const result = await api.post('/hardware/bulk-delete', { ids })
      notify?.(`${result.deleted} Hardware record${result.deleted === 1 ? '' : 's'} moved to the Recycle Bin`)
      setSelected(new Set())
      refresh()
    } catch (err) {
      notify?.(err.message)
    } finally {
      setBulk({ busy: false, label: '' })
    }
  }

  const toggleSelected = (id) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const pageItems = data.items || []
  const allSelected = pageItems.length > 0 && pageItems.every((item) => selected.has(item.id))
  const totalPages = Math.max(1, Math.ceil((data.total || 0) / pageSize))
  const filtersActive = Object.keys(filters).length > 0 || Boolean(search)
  const activeSortColumn = customColumns.find((column) => sort === `custom|${column.key}`)

  const changeSort = (key) => {
    if (sort === key) setDir(dir === 'asc' ? 'desc' : 'asc')
    else {
      setSort(key)
      setDir('asc')
    }
    setPage(1)
  }

  const columnDownloadList = useMemo(
    () => [
      ...HARDWARE_FIELDS.map((field) => ({ key: field.key, label: field.label })),
      ...customColumns.map((column) => ({ key: column.key, label: column.label })),
    ],
    [customColumns],
  )

  const detailRows = [
    ...HARDWARE_FIELDS.map((field) => ({ label: field.label, value: details?.[field.key] ?? '' })),
    ...customColumns.map((column) => ({
      label: column.label,
      value: details?.custom?.[column.key] == null ? '' : String(details.custom[column.key]),
    })),
  ]

  return (
    <div className="fade-in">
      <PageHeader
        title="Hardware Components"
        description="The Hardware register. Import a Hardware workbook, add or edit records and custom columns, filter the register, and export Excel or PDF. Hardware data is stored separately from Budget and SAM."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {canWriteHardware ? (
              <>
                <button type="button" className="btn" onClick={() => setColumnForm(true)}>
                  <Plus size={14} /> Add Column
                </button>
                <button type="button" className="btn" onClick={() => setManageColumns(true)}>
                  <Columns3 size={14} /> Manage Columns
                </button>
                <button type="button" className="btn" onClick={() => setImporting(true)}>
                  <Upload size={14} /> Import Excel
                </button>
              </>
            ) : null}
            <div className="relative" ref={exportRef}>
              <button
                type="button"
                className="btn"
                onClick={() => setExportOpen((open) => !open)}
                aria-expanded={exportOpen}
                disabled={loading || !data.allTotal}
              >
                <Download size={14} /> Export
              </button>
              {exportOpen ? (
                <div className="card absolute right-0 z-20 mt-1 w-[250px] p-1.5" role="menu">
                  <button type="button" className="nav-item w-full" onClick={() => runExport('xlsx', 'all')}>Excel · all Hardware records</button>
                  <button type="button" className="nav-item w-full" onClick={() => runExport('xlsx', 'filtered')}>Excel · current filters</button>
                  <button type="button" className="nav-item w-full" onClick={() => runExport('xlsx', 'selection')}>Excel · selected ({selected.size})</button>
                  <button type="button" className="nav-item w-full" onClick={() => runExport('pdf', 'all')}>PDF · all Hardware records</button>
                  <button type="button" className="nav-item w-full" onClick={() => runExport('pdf', 'filtered')}>PDF · current filters</button>
                  <button type="button" className="nav-item w-full" onClick={() => runExport('pdf', 'selection')}>PDF · selected ({selected.size})</button>
                </div>
              ) : null}
            </div>
            <button type="button" className="btn" onClick={() => { setDownloadRecord(null); setDownloadOpen(true) }} disabled={loading || !pageItems.length}>
              <Download size={14} /> Download
            </button>
            <button type="button" className="btn" onClick={() => setColumnDownloadOpen(true)} disabled={loading || !data.total}>
              <Columns3 size={14} /> Download by Column
            </button>
            {canWriteHardware ? (
              <button type="button" className="btn btn-primary" onClick={() => setEditing({})}>
                <Plus size={14} /> Add Hardware
              </button>
            ) : null}
          </div>
        }
      />

      {error ? (
        <div className="card mb-4 flex items-center justify-between gap-3 p-3 text-[12px]" role="alert" style={{ color: 'var(--red)' }}>
          <span>{error}</span>
          <button type="button" className="btn btn-sm" onClick={refresh}>Retry</button>
        </div>
      ) : null}

      <Card>
        <CardHeader
          title="Register"
          subtitle={`${data.allTotal || 0} Hardware record${(data.allTotal || 0) === 1 ? '' : 's'} in the register${filtersActive ? ` · ${data.total || 0} match the current filters` : ''}.`}
          action={
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-[220px]">
                <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-3)' }} />
                <input
                  className="input pl-9"
                  placeholder="Search the Hardware register…"
                  value={search}
                  onChange={(event) => { setSearch(event.target.value); setPage(1) }}
                  aria-label="Search the Hardware register"
                />
              </div>
              <div className="relative" ref={columnsRef}>
                <button type="button" className="btn btn-sm" onClick={() => setColumnsOpen((open) => !open)} aria-expanded={columnsOpen}>
                  <Columns3 size={13} /> Columns
                </button>
                {columnsOpen ? (
                  <div className="card absolute right-0 z-20 mt-1 max-h-[360px] w-[260px] overflow-auto p-2">
                    <div className="mb-2 flex items-center justify-between px-1">
                      <span className="text-[11px] font-semibold uppercase tracking-[0.05em] faint">Visible columns</span>
                      <button
                        type="button"
                        className="text-[11px]"
                        style={{ color: 'var(--accent)' }}
                        onClick={() => { setVisible(DEFAULT_VISIBLE); setHiddenCustom([]) }}
                      >
                        All
                      </button>
                    </div>
                    {HARDWARE_FIELDS.map((field) => (
                      <label key={field.key} className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-[12px]">
                        <input
                          type="checkbox"
                          checked={visible.includes(field.key)}
                          onChange={(event) => {
                            setVisible(event.target.checked
                              ? DEFAULT_VISIBLE.filter((key) => key === field.key || visible.includes(key))
                              : visible.filter((key) => key !== field.key))
                          }}
                        />
                        {field.label}
                      </label>
                    ))}
                    {customColumns.length ? (
                      <div className="mt-2 border-t pt-2">
                        <div className="mb-1 px-1 text-[11px] font-semibold uppercase tracking-[0.05em] faint">Custom columns</div>
                        {customColumns.map((column) => (
                          <label key={column.id} className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-[12px]">
                            <input
                              type="checkbox"
                              checked={!hiddenCustom.includes(column.key)}
                              onChange={(event) => {
                                setHiddenCustom(event.target.checked
                                  ? hiddenCustom.filter((key) => key !== column.key)
                                  : [...hiddenCustom, column.key])
                              }}
                            />
                            <span className="truncate">{column.label}</span>
                          </label>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </div>
          }
        />

        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th className="w-[36px]">
                  <input
                    type="checkbox"
                    aria-label="Select every record on this page"
                    checked={allSelected}
                    onChange={(event) => {
                      setSelected((prev) => {
                        const next = new Set(prev)
                        pageItems.forEach((item) => (event.target.checked ? next.add(item.id) : next.delete(item.id)))
                        return next
                      })
                    }}
                  />
                </th>
                {visibleColumns.map((field) => (
                  <th key={field.key}>
                    <span className="inline-flex items-center gap-1">
                      <button type="button" className="inline-flex items-center gap-1" onClick={() => changeSort(field.key)} title={`Sort by ${field.label}`}>
                        {field.label}
                        {sort === field.key ? <span className="faint">{dir === 'asc' ? '▲' : '▼'}</span> : null}
                      </button>
                      <button
                        type="button"
                        className="icon-btn h-5 w-5"
                        title={`Download the ${field.label} column`}
                        aria-label={`Download the ${field.label} column`}
                        onClick={() => handleDownloadColumns([field.key], 'xlsx')}
                      >
                        <Download size={11} />
                      </button>
                    </span>
                  </th>
                ))}
                {visibleCustom.map((column) => (
                  <th key={column.id}>
                    <span className="inline-flex items-center gap-1">
                      <button type="button" className="inline-flex items-center gap-1" onClick={() => changeSort(`custom|${column.key}`)} title={`Sort by ${column.label}`}>
                        {column.label}
                        {sort === `custom|${column.key}` ? <span className="faint">{dir === 'asc' ? '▲' : '▼'}</span> : null}
                      </button>
                      <button
                        type="button"
                        className="icon-btn h-5 w-5"
                        title={`Download the ${column.label} column`}
                        aria-label={`Download the ${column.label} column`}
                        onClick={() => handleDownloadColumns([column.key], 'xlsx')}
                      >
                        <Download size={11} />
                      </button>
                    </span>
                  </th>
                ))}
                <th className="text-right">Actions</th>
              </tr>
              <tr>
                <th />
                {visibleColumns.map((field) => (
                  <th key={`filter-${field.key}`}>
                    <input
                      className="input h-[26px] min-w-[90px] px-2 text-[11px]"
                      placeholder="Filter"
                      value={filters[`col_${field.key}`] || ''}
                      onChange={(event) => setFilter(field.key, event.target.value)}
                      aria-label={`Filter by ${field.label}`}
                    />
                  </th>
                ))}
                {visibleCustom.map((column) => (
                  <th key={`filter-${column.id}`}>
                    <input
                      className="input h-[26px] min-w-[90px] px-2 text-[11px]"
                      placeholder="Filter"
                      value={filters[`col_${column.key}`] || ''}
                      onChange={(event) => setFilter(column.key, event.target.value)}
                      aria-label={`Filter by ${column.label}`}
                    />
                  </th>
                ))}
                <th />
              </tr>
            </thead>
            <tbody>
              {pageItems.map((item) => (
                <tr key={item.id}>
                  <td>
                    <input
                      type="checkbox"
                      checked={selected.has(item.id)}
                      onChange={() => toggleSelected(item.id)}
                      aria-label={`Select ${item.assetTag || item.serialNumber || 'record'}`}
                    />
                  </td>
                  {visibleColumns.map((field) => {
                    const value = item[field.key]
                    const mono = field.key === 'warrantyExpiration' || field.key === 'serialNumber'
                    return (
                      <td key={field.key} className={`${mono ? 'mono ' : ''}max-w-[240px] truncate`} title={value || undefined}>
                        {show(value)}
                      </td>
                    )
                  })}
                  {visibleCustom.map((column) => (
                    <td key={column.id} className="max-w-[200px] truncate" title={item.custom?.[column.key] == null ? undefined : String(item.custom[column.key])}>
                      {showCustom(item.custom?.[column.key], column)}
                    </td>
                  ))}
                  <td className="text-right">
                    <div className="flex justify-end gap-1">
                      <button type="button" className="icon-btn" onClick={() => setDetails(item)} title="View record" aria-label={`View ${item.assetTag || item.serialNumber || 'record'}`}>
                        <Eye size={13} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => { setDownloadRecord(item); setDownloadOpen(true) }}
                        title="Download record"
                        aria-label={`Download ${item.assetTag || 'record'}`}
                      >
                        <Download size={13} />
                      </button>
                      {canWriteHardware ? (
                        <>
                          <button type="button" className="icon-btn" onClick={() => setEditing(item)} title="Edit record" aria-label={`Edit ${item.assetTag || 'record'}`}>
                            <Pencil size={13} />
                          </button>
                          <button type="button" className="icon-btn" onClick={() => remove(item)} title="Delete record" aria-label={`Delete ${item.assetTag || 'record'}`}>
                            <Trash2 size={13} />
                          </button>
                        </>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
              {!pageItems.length && !loading ? (
                <tr>
                  <td colSpan={visibleColumns.length + visibleCustom.length + 2} className="py-10 text-center">
                    <p className="text-[13px] font-medium">{data.allTotal ? 'No Hardware records match these filters' : 'No Hardware records yet'}</p>
                    <p className="mt-1 text-[11.5px] faint">
                      {data.allTotal ? 'Clear the search or filters to see every record.' : 'Import a Hardware Excel file or add a component manually.'}
                    </p>
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t px-5 py-3 text-[11.5px]">
          <div className="flex items-center gap-2">
            <span className="faint">{loading ? 'Loading…' : `${data.total || 0} result${(data.total || 0) === 1 ? '' : 's'}`}</span>
            <span className="faint">·</span>
            <span className="faint">{selected.size} selected</span>
            {activeSortColumn ? <span className="faint">· sorted by {activeSortColumn.label}</span> : null}
            {filtersActive ? (
              <button type="button" className="btn btn-sm" onClick={() => { setFilters({}); setSearch(''); setPage(1) }}>
                Clear filters
              </button>
            ) : null}
          </div>
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-2 faint">
              Rows per page
              <select className="select h-[30px] py-0" value={pageSize} onChange={(event) => { setPageSize(Number(event.target.value)); setPage(1) }}>
                {PAGE_SIZES.map((size) => <option key={size} value={size}>{size}</option>)}
              </select>
            </label>
            <div className="flex items-center gap-1">
              <button type="button" className="icon-btn" onClick={() => setPage((value) => Math.max(1, value - 1))} disabled={page <= 1} aria-label="Previous page">
                <ChevronLeft size={14} />
              </button>
              <span className="faint">Page {page} / {totalPages}</span>
              <button type="button" className="icon-btn" onClick={() => setPage((value) => Math.min(totalPages, value + 1))} disabled={page >= totalPages} aria-label="Next page">
                <ChevronRight size={14} />
              </button>
            </div>
          </div>
        </div>
      </Card>

      <BulkBar
        count={selected.size}
        busy={bulk.busy}
        label={bulk.label}
        canDelete={canWriteHardware}
        onDownload={async () => {
          try {
            const result = await downloadHardwareRecords('pdf', downloadFilters, null, { ids: [...selected] })
            notify?.(`${result.count || selected.size} Hardware record${selected.size === 1 ? '' : 's'} downloaded as ${result.filename}`)
          } catch (err) {
            notify?.(err.message)
          }
        }}
        onDelete={removeSelected}
        onClear={() => setSelected(new Set())}
      />

      {editing ? (
        <HardwareEditor
          record={editing.id ? editing : null}
          columns={customColumns}
          notify={notify}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); refresh() }}
        />
      ) : null}

      {importing ? (
        <HardwareImportPanel
          notify={notify}
          onClose={() => setImporting(false)}
          onImported={() => { setImporting(false); refresh() }}
        />
      ) : null}

      {details ? (
        <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Hardware record details">
          <div className="modal modal-lg">
            <div className="modal-head">
              <div>
                <h2 className="card-title">{details.assetTag || details.serialNumber || 'Hardware record'}</h2>
                <p className="card-subtitle">{[details.modelDisplayName || details.model, details.serialNumber ? `Serial ${details.serialNumber}` : ''].filter(Boolean).join(' · ') || 'Hardware component'}</p>
              </div>
              <button type="button" className="icon-btn" onClick={() => setDetails(null)} aria-label="Close"><X size={16} /></button>
            </div>
            <div className="modal-body max-h-[70vh] overflow-y-auto">
              <DataList rows={detailRows} />
            </div>
            <div className="modal-actions">
              <button type="button" className="btn" onClick={() => setDetails(null)}>Close</button>
              <button type="button" className="btn" onClick={() => downloadOne(details, 'xlsx')}><FileSpreadsheet size={14} /> Excel</button>
              <button type="button" className="btn" onClick={() => downloadOne(details, 'pdf')}><FileText size={14} /> PDF</button>
              {canWriteHardware ? (
                <button type="button" className="btn btn-primary" onClick={() => { setDetails(null); setEditing(details) }}><Pencil size={14} /> Edit</button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      <DownloadRecordsDialog
        open={downloadOpen}
        onClose={() => { setDownloadOpen(false); setDownloadRecord(null) }}
        onDownload={handleDownload}
        records={downloadRecord ? [downloadRecord] : pageItems}
        initialSelectedId={downloadRecord?.id}
        formats={HARDWARE_DOWNLOAD_FORMATS}
        title={downloadRecord ? 'Download Hardware Record' : 'Download Hardware Records'}
        description={downloadRecord ? 'Choose a format for this Hardware record.' : 'Select the Hardware records and file format to download.'}
        recordTitle={(record) => record.assetTag || record.serialNumber || 'Hardware record'}
        recordMeta={(record) => [record.modelDisplayName || record.model, record.category, record.location].filter(Boolean).join(' · ')}
        recordSearch={(record) => [record.assetTag, record.serialNumber, record.assignedTo, record.department, record.location, record.vendor]}
        viewportSafe
      />

      <DownloadColumnsDialog
        open={columnDownloadOpen}
        columns={columnDownloadList}
        onClose={() => setColumnDownloadOpen(false)}
        onDownload={handleDownloadColumns}
        title="Download Hardware by Column"
        description="Select the Hardware columns and file format to download."
        defaultSelectedKey="assetTag"
        formats={HARDWARE_DOWNLOAD_FORMATS}
        viewportSafe
      />

      {columnForm ? (
        <CustomColumnDialog
          module="hardware"
          notify={notify}
          onClose={() => setColumnForm(false)}
          onSaved={() => { setColumnForm(false); refresh() }}
        />
      ) : null}
      {manageColumns ? (
        <ManageColumnsDialog
          columns={customColumns}
          module="hardware"
          notify={notify}
          onClose={() => setManageColumns(false)}
          onChanged={refresh}
        />
      ) : null}
    </div>
  )
}
