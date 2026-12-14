import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ChevronDown, ChevronLeft, ChevronRight, Columns3, Download, Eye, FileText, Pencil, Plus, Search, Trash2, Upload, X,
} from 'lucide-react'
import { Card, CardHeader, DataList, PageHeader } from '../components/ui'
import HardwareEditor from '../components/HardwareEditor'
import HardwareImportPanel from '../components/HardwareImportPanel'
import { useConfirm } from '../components/ConfirmDialog'
import { api, toQueryString } from '../lib/api'
import { downloadBlob } from '../lib/downloads'
import { HARDWARE_FIELDS } from '../lib/hardwareFields'
import { useAuth } from '../auth/AuthContext'
import { usePersistentState } from '../lib/storage'

const FILTER_FIELDS = ['assetTag', 'assignedTo', 'serialNumber', 'department', 'location', 'vendor', 'installStatus', 'modelCategory']
const DEFAULT_VISIBLE = HARDWARE_FIELDS.map((field) => field.key)
const PAGE_SIZES = [25, 50, 100, 200]

const show = (value) => (value == null || String(value).trim() === '' ? <span className="faint">-</span> : value)

export default function Hardware({ notify, refreshKey = 0, onChanged }) {
  const { isAdmin } = useAuth()
  const confirm = useConfirm()
  const [data, setData] = useState({ items: [], total: 0, allTotal: 0, facets: {} })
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
  const [columnsOpen, setColumnsOpen] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
  const [editing, setEditing] = useState(null)
  const [details, setDetails] = useState(null)
  const [importing, setImporting] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const columnsRef = useRef(null)
  const exportRef = useRef(null)

  const visibleColumns = useMemo(
    () => HARDWARE_FIELDS.filter((field) => visible.includes(field.key)),
    [visible],
  )

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const query = toQueryString({ search, sort, dir, page, pageSize, ...filters })
      const result = await api.get(`/hardware${query}`)
      setData(result)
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

  const runExport = async (format, scope) => {
    setExportOpen(false)
    try {
      const ids = scope === 'selection' ? [...selected].join(',') : ''
      if (scope === 'selection' && !ids) {
        notify?.('Select at least one record first')
        return
      }
      const result = await downloadBlob(
        `/hardware/export${toQueryString({ format, scope, ids, search, sort, dir, ...filters })}`,
        { fallback: format === 'pdf' ? 'Hardware_Report.pdf' : 'Hardware_Records.xlsx' },
      )
      notify?.(`Downloaded ${result.filename}${result.count ? ` · ${result.count} record(s)` : ''}`)
    } catch (err) {
      notify?.(err.message)
    }
  }

  const downloadRecord = async (item) => {
    try {
      const result = await downloadBlob(`/hardware/${item.id}/pdf`, { fallback: 'Hardware.pdf' })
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
  const filtersActive = Object.keys(filters).length > 0

  const changeSort = (key) => {
    if (sort === key) setDir(dir === 'asc' ? 'desc' : 'asc')
    else {
      setSort(key)
      setDir('asc')
    }
    setPage(1)
  }

  return (
    <div className="fade-in">
      <PageHeader
        title="Hardware Components"
        description="The Hardware register. Import a Hardware workbook, edit records, filter the register, and export Excel or PDF. Hardware data is stored separately from Budget and SAM."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {isAdmin ? (
              <button type="button" className="btn" onClick={() => setImporting(true)}>
                <Upload size={14} /> Import Excel
              </button>
            ) : null}
            <div className="relative" ref={exportRef}>
              <button type="button" className="btn" onClick={() => setExportOpen((open) => !open)} aria-expanded={exportOpen}>
                <Download size={14} /> Export <ChevronDown size={13} />
              </button>
              {exportOpen ? (
                <div className="card absolute right-0 z-20 mt-1 w-[230px] p-1.5" role="menu">
                  <button type="button" className="nav-item w-full" onClick={() => runExport('xlsx', 'filtered')}>Excel · current filters</button>
                  <button type="button" className="nav-item w-full" onClick={() => runExport('xlsx', 'all')}>Excel · all Hardware records</button>
                  <button type="button" className="nav-item w-full" onClick={() => runExport('xlsx', 'selection')}>Excel · selected ({selected.size})</button>
                  <button type="button" className="nav-item w-full" onClick={() => runExport('pdf', 'filtered')}>PDF · current filters</button>
                  <button type="button" className="nav-item w-full" onClick={() => runExport('pdf', 'all')}>PDF · all Hardware records</button>
                </div>
              ) : null}
            </div>
            {isAdmin ? (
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
          subtitle={`${data.allTotal || 0} Hardware record${(data.allTotal || 0) === 1 ? '' : 's'} in the register${filtersActive || search ? ` · ${data.total || 0} match the current filters` : ''}.`}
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
                <button type="button" className="btn btn-sm" onClick={() => setColumnsOpen((open) => !open)}>
                  <Columns3 size={13} /> Columns
                </button>
                {columnsOpen ? (
                  <div className="card absolute right-0 z-20 mt-1 max-h-[360px] w-[250px] overflow-auto p-2">
                    <div className="mb-2 flex items-center justify-between px-1">
                      <span className="text-[11px] font-semibold uppercase tracking-[0.05em] faint">Visible columns</span>
                      <button type="button" className="text-[11px]" style={{ color: 'var(--accent)' }} onClick={() => setVisible(DEFAULT_VISIBLE)}>All</button>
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
                    <button type="button" className="inline-flex items-center gap-1" onClick={() => changeSort(field.key)} title={`Sort by ${field.label}`}>
                      {field.label}
                      {sort === field.key ? <span className="faint">{dir === 'asc' ? '▲' : '▼'}</span> : null}
                    </button>
                  </th>
                ))}
                <th className="text-right">Actions</th>
              </tr>
              <tr>
                <th />
                {visibleColumns.map((field) => (
                  <th key={`filter-${field.key}`}>
                    {FILTER_FIELDS.includes(field.key) ? (
                      <input
                        className="input h-[26px] min-w-[90px] px-2 text-[11px]"
                        placeholder="Filter"
                        value={filters[`col_${field.key}`] || ''}
                        onChange={(event) => setFilter(field.key, event.target.value)}
                        aria-label={`Filter by ${field.label}`}
                      />
                    ) : <span className="faint"> </span>}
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
                    const numeric = field.key === 'warrantyExpiration'
                    return (
                      <td key={field.key} className={`${numeric ? 'mono ' : ''}max-w-[240px] truncate`} title={value || undefined}>
                        {show(value)}
                      </td>
                    )
                  })}
                  <td className="text-right">
                    <div className="flex justify-end gap-1">
                      <button type="button" className="icon-btn" onClick={() => setDetails(item)} title="View record" aria-label={`View ${item.assetTag || item.serialNumber || 'record'}`}>
                        <Eye size={13} />
                      </button>
                      <button type="button" className="icon-btn" onClick={() => downloadRecord(item)} title="Download PDF" aria-label={`Download PDF for ${item.assetTag || 'record'}`}>
                        <FileText size={13} />
                      </button>
                      {isAdmin ? (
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
                  <td colSpan={visibleColumns.length + 2} className="py-10 text-center">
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

      {editing ? (
        <HardwareEditor
          record={editing.id ? editing : null}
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
              <DataList rows={HARDWARE_FIELDS.map((field) => ({ label: field.label, value: details[field.key] ?? '' }))} />
            </div>
            <div className="modal-actions">
              <button type="button" className="btn" onClick={() => setDetails(null)}>Close</button>
              <button type="button" className="btn" onClick={() => downloadRecord(details)}><FileText size={14} /> PDF</button>
              {isAdmin ? (
                <button type="button" className="btn btn-primary" onClick={() => { setDetails(null); setEditing(details) }}><Pencil size={14} /> Edit</button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
