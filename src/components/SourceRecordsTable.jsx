import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Download, Pencil, Search, X } from 'lucide-react'
import { Badge } from './ui'
import { api, toQueryString } from '../lib/api'
import { formatBudgetValue } from '../lib/format'
import { BUDGET_SHEET_COLUMNS, resolveBudgetSourceColumn } from '../lib/budgetSheetColumns'

/**
 * Budget → Records.
 *
 * Renders the standard Budget fields followed by the year-wise periods found
 * in imported records, resolving fields to their stored source values.
 */
export default function SourceRecordsTable({
  settings,
  fileName,
  onSelect,
  onEdit,
  onDownloadRecord,
  selectedIds = new Set(),
  onToggleSelected,
  onToggleAllPage,
  onSearchTerm,
  onColumnsChange,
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
  const topScrollRef = useRef(null)
  const tableScrollRef = useRef(null)
  const tableRef = useRef(null)
  const [tableWidth, setTableWidth] = useState(0)
  const displayColumns = useMemo(
    () => [
      ...BUDGET_SHEET_COLUMNS.map((column) => ({ ...column, source: resolveBudgetSourceColumn(state.columns, column) })),
      ...state.columns
        .filter((column) => column.kind === 'custom')
        .map((column) => ({
          ...column,
          type: column.type === 'currency' || column.type === 'boolean' ? column.type : 'text',
          width: 170,
          source: column,
        })),
      ...state.columns
        .filter((column) => column.kind === 'period')
        .map((column) => ({ ...column, type: 'currency', width: 145, source: column })),
    ],
    [state.columns],
  )

  useEffect(() => {
    const table = tableRef.current
    const scrollContainer = tableScrollRef.current
    if (!table || !scrollContainer) return undefined

    const measure = () => setTableWidth(table.scrollWidth)
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(table)
    observer?.observe(scrollContainer)
    window.addEventListener('resize', measure)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [displayColumns.length, state.items.length])

  const syncHorizontalScroll = (source, target) => {
    if (source && target && target.scrollLeft !== source.scrollLeft) {
      target.scrollLeft = source.scrollLeft
    }
  }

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
        projectId: term,
        page,
        pageSize,
        sort: sort.key || undefined,
        dir: sort.key ? sort.dir : undefined,
      })
      const data = await api.get(`/assessments/source${query}`)
      const columns = data.columns || []
      setState({ columns, items: data.items || [], total: data.total || 0 })
      onColumnsChange?.([
        ...BUDGET_SHEET_COLUMNS.map((column) => ({
          key: `budget|${column.key}`,
          label: column.label,
          kind: column.type,
        })),
        ...columns.filter((column) => column.kind === 'period'),
      ])
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }, [term, page, pageSize, sort, onColumnsChange])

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
            Budget columns for {fileName ? `“${fileName}”` : 'the imported sheet'} in the standard order. Missing values display as “-”.
          </p>
        </div>
        <div className="relative min-w-[220px] flex-1 sm:max-w-[320px]">
          <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-3)' }} />
          <input
            className="input source-search-input"
            placeholder="Search by Project ID…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            aria-label="Search by Project ID"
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
        <div
          ref={tableScrollRef}
          className="source-table-wrap"
          onScroll={() => syncHorizontalScroll(tableScrollRef.current, topScrollRef.current)}
        >
          <div
            ref={topScrollRef}
            className="source-table-top-scroll"
            role="region"
            aria-label="Scroll Budget columns horizontally"
            tabIndex={0}
            onScroll={() => syncHorizontalScroll(topScrollRef.current, tableScrollRef.current)}
          >
            <div style={{ width: tableWidth, height: 1 }} />
          </div>
          <table ref={tableRef} className="data-table source-table">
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
                {displayColumns.map((column) => (
                  <th
                    key={column.key}
                    className={column.source ? 'sortable' : undefined}
                    title={column.label}
                    style={{ width: column.width, minWidth: column.width, maxWidth: column.width }}
                    onClick={() => column.source && toggleSort(column.source.key)}
                  >
                    <span className="inline-flex items-center gap-1">
                      <span className="source-heading">{column.label}</span>
                      {sort.key === column.source?.key ? sort.dir === 'asc' ? <ArrowUp size={11} /> : <ArrowDown size={11} /> : null}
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
                  {displayColumns.map((column) => {
                    const value = column.source ? item.values[column.source.key] : null
                    const shown = formatBudgetValue(value, column.type, currency)
                    return (
                      <td
                        key={column.key}
                        title={shown === '-' ? `${column.label}: empty` : shown}
                        style={{ width: column.width, minWidth: column.width, maxWidth: column.width }}
                      >
                        <span className="source-value">{shown}</span>
                      </td>
                    )
                  })}
                  <td className="text-right" onClick={(event) => event.stopPropagation()}>
                    <span className="inline-flex items-center justify-end gap-1">
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => onEdit?.(item.id)}
                        title="Edit record"
                        aria-label={`Edit record ${startIndex + index + 1}`}
                      >
                        <Pencil size={13} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => onDownloadRecord?.(item)}
                        title="Download Record"
                        aria-label={`Download record ${startIndex + index + 1}`}
                      >
                        <Download size={13} />
                      </button>
                    </span>
                  </td>
                </tr>
              ))}
              {!loading && !state.items.length ? (
                <tr>
                  <td colSpan={displayColumns.length + 3} className="py-10 text-center">
                    <p className="text-[13px] font-medium">{term ? 'No records match this search' : 'No budget records yet'}</p>
                    <p className="mt-1 text-[11.5px] faint">
                      {term ? 'Clear the search to see every record.' : 'Import a register in Excel Center to populate the supported Budget Sheet columns.'}
                    </p>
                  </td>
                </tr>
              ) : null}
              {loading && !state.items.length ? (
                <tr>
                  <td colSpan={displayColumns.length + 3} className="py-8 text-center text-[12px] faint">Loading records…</td>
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
          <span className="hidden md:inline">· {displayColumns.length} columns</span>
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
