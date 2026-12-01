import { useCallback, useEffect, useState } from 'react'
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Pencil, Search, X } from 'lucide-react'
import { Badge } from './ui'
import { api, toQueryString } from '../lib/api'
import { formatCurrency } from '../lib/format'

const ISO_DATE = /^\d{4}-\d{2}-\d{2}(T|$)/
const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/

/**
 * Cell rendering. A blank, null or whitespace-only cell is shown as "-" in the
 * UI only; nothing is converted to zero or written back to the database.
 */
function displayValue(value, kind, currency) {
  if (value == null) return null
  if (kind === 'period') {
    const amount = Number(value)
    return Number.isFinite(amount) ? formatCurrency(amount, currency) : String(value)
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value.toLocaleString('en-IN') : null
  const text = String(value).trim()
  if (!text) return null
  if (ISO_DATE.test(text)) return text.slice(0, 10)
  if (PLAIN_NUMBER.test(text)) {
    const amount = Number(text)
    if (Number.isFinite(amount)) return amount.toLocaleString('en-IN')
  }
  return text
}

/**
 * Budget → Records.
 *
 * Renders every column of the imported worksheet in the sheet's own order and
 * with its own headings, followed by custom columns and year-wise quarter /
 * FY forecast columns that the sheet does not already contain. The column set
 * comes from the API, which reads the header snapshot and raw cells stored with
 * each record, so nothing is dropped between Excel, the database and this table.
 */
export default function SourceRecordsTable({
  settings,
  fileName,
  onSelect,
  onEdit,
  selectedIds = new Set(),
  onToggleSelected,
  onToggleAllPage,
  onSearchTerm,
  reloadKey = 0,
}) {
  const currency = settings?.currency || 'INR'
  const [state, setState] = useState({ columns: [], items: [], total: 0 })
  const [search, setSearch] = useState('')
  const [term, setTerm] = useState('')
  const [sort, setSort] = useState({ key: '', dir: 'asc' })
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(50)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    const timer = setTimeout(() => setTerm(search.trim()), 250)
    return () => clearTimeout(timer)
  }, [search])

  useEffect(() => {
    setPage(1)
    onSearchTerm?.(term)
  }, [term, pageSize, sort, onSearchTerm])

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const query = toQueryString({
        search: term,
        page,
        pageSize,
        sort: sort.key || undefined,
        dir: sort.key ? sort.dir : undefined,
      })
      const data = await api.get(`/assessments/source${query}`)
      setState({ columns: data.columns || [], items: data.items || [], total: data.total || 0 })
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }, [term, page, pageSize, sort])

  useEffect(() => {
    load()
  }, [load, reloadKey])

  const pages = Math.max(1, Math.ceil(state.total / pageSize))
  const currentPage = Math.min(page, pages)
  const toggleSort = (key) =>
    setSort((prev) => (prev.key === key ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' }))
  const startIndex = (currentPage - 1) * pageSize
  const pageIds = state.items.map((item) => item.id)
  const allPageSelected = pageIds.length > 0 && pageIds.every((id) => selectedIds.has(id))

  return (
    <div className="card overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-4">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-[15px] font-semibold tracking-[-0.012em]">View Records</h3>
            <Badge>{state.total}</Badge>
          </div>
          <p className="mt-0.5 text-[11.5px] faint">
            Every column of {fileName ? `“${fileName}”` : 'the imported sheet'} in its original order, with custom and
            year-wise quarter columns added. Blank cells show “-”.
          </p>
        </div>
        <div className="relative min-w-[220px] flex-1 sm:max-w-[320px]">
          <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-3)' }} />
          <input
            className="input pl-9"
            placeholder="Search any column…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            aria-label="Search every column"
          />
          {search ? (
            <button
              type="button"
              className="icon-btn absolute right-1.5 top-1/2 -translate-y-1/2"
              onClick={() => setSearch('')}
              aria-label="Clear search"
            >
              <X size={12} />
            </button>
          ) : null}
        </div>
      </div>

      {error ? <div className="p-4 text-[12.5px]" style={{ color: 'var(--red)' }}>{error}</div> : null}

      {!error ? (
        <div className="source-table-wrap">
          <table className="data-table source-table">
            <thead>
              <tr>
                <th className="w-9">
                  <input
                    type="checkbox"
                    checked={allPageSelected}
                    onChange={() => onToggleAllPage?.(pageIds)}
                    aria-label="Select every record on this page"
                  />
                </th>
                <th className="source-index" title="#">#</th>
                {state.columns.map((column) => (
                  <th
                    key={column.key}
                    className="sortable"
                    title={column.label}
                    onClick={() => toggleSort(column.key)}
                  >
                    <span className="inline-flex items-center gap-1">
                      <span className="source-heading">{column.label}</span>
                      {sort.key === column.key ? sort.dir === 'asc' ? <ArrowUp size={11} /> : <ArrowDown size={11} /> : null}
                    </span>
                  </th>
                ))}
                <th className="text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {state.items.map((item, index) => (
                <tr key={item.id} className={onSelect ? 'clickable' : undefined} onClick={() => onSelect?.(item.id)}>
                  <td onClick={(event) => event.stopPropagation()}>
                    <input
                      type="checkbox"
                      checked={selectedIds.has(item.id)}
                      onChange={() => onToggleSelected?.(item.id)}
                      aria-label={`Select record ${startIndex + index + 1}`}
                    />
                  </td>
                  <td className="source-index mono faint">{startIndex + index + 1}</td>
                  {state.columns.map((column) => {
                    const shown = displayValue(item.values[column.key], column.kind, currency)
                    return (
                      <td key={column.key} title={shown ?? `${column.label}: empty`}>
                        <span className="source-value">{shown ?? <span className="faint">-</span>}</span>
                      </td>
                    )
                  })}
                  <td className="text-right" onClick={(event) => event.stopPropagation()}>
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => onEdit?.(item.id)}
                      title="Edit record"
                      aria-label={`Edit record ${startIndex + index + 1}`}
                    >
                      <Pencil size={13} />
                    </button>
                  </td>
                </tr>
              ))}
              {!loading && !state.items.length ? (
                <tr>
                  <td colSpan={state.columns.length + 3} className="py-10 text-center">
                    <p className="text-[13px] font-medium">{term ? 'No records match this search' : 'No budget records yet'}</p>
                    <p className="mt-1 text-[11.5px] faint">
                      {term ? 'Clear the search to see every record.' : 'Import a register in Excel Center to see every original column here.'}
                    </p>
                  </td>
                </tr>
              ) : null}
              {loading && !state.items.length ? (
                <tr>
                  <td colSpan={state.columns.length + 3} className="py-8 text-center text-[12px] faint">Loading records…</td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t px-5 py-3">
        <div className="flex items-center gap-2 text-[11.5px] faint">
          <span>Rows per page</span>
          <select className="select w-auto" value={pageSize} onChange={(event) => setPageSize(Number(event.target.value))}>
            {[25, 50, 100, 200].map((size) => <option key={size} value={size}>{size}</option>)}
          </select>
          <span className="hidden sm:inline">
            {state.total ? `${startIndex + 1}–${Math.min(startIndex + pageSize, state.total)} of ${state.total}` : '0 results'}
          </span>
          <span className="hidden md:inline">· {state.columns.length} columns</span>
        </div>
        <div className="flex items-center gap-1.5">
          <button type="button" className="btn btn-sm" disabled={currentPage === 1} onClick={() => setPage((value) => Math.max(1, value - 1))} aria-label="Previous page">
            <ChevronLeft size={14} />
          </button>
          <span className="mono px-1 text-[11.5px] faint">Page {currentPage} / {pages}</span>
          <button type="button" className="btn btn-sm" disabled={currentPage === pages} onClick={() => setPage((value) => Math.min(pages, value + 1))} aria-label="Next page">
            <ChevronRight size={14} />
          </button>
        </div>
      </div>
    </div>
  )
}
