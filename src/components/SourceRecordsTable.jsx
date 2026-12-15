import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Download, Filter, Pencil, Search, X } from 'lucide-react'
import { Badge } from './ui'
import { api, toQueryString } from '../lib/api'
import { formatBudgetValue } from '../lib/format'
import { BUDGET_SHEET_COLUMNS, mapsToBudgetField, resolveBudgetSourceColumn } from '../lib/budgetSheetColumns'
import { parsePeriodHeader } from '../lib/periods'
import useMirroredHorizontalScroll from '../lib/useMirroredHorizontalScroll'

/** Decodes a `period|kind|year|quarter|valueType` column key. */
function periodFromKey(key) {
  const [kind, year, quarter, valueType] = String(key).split('|').slice(1)
  return { kind, year: Number(year), quarter, valueType }
}

const numericTypes = new Set(['number', 'currency', 'percentage'])
const inputTypeFor = (type) => (type === 'date' ? 'date' : numericTypes.has(type) ? 'number' : 'text')

/**
 * One Budget cell. A cell bound to a stored field, a custom column or a
 * year-wise period can be edited in place: double-click, type, Enter.
 */
function SourceCell({ value, column, currency, canEdit, onSave }) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const shown = formatBudgetValue(value, column.type, currency)

  const commit = async () => {
    if (!editing) return
    setEditing(false)
    if (String(draft) === String(value ?? '')) return
    await onSave(draft)
  }

  if (editing) {
    return (
      <input
        autoFocus
        className="input inline-edit"
        type={inputTypeFor(column.type)}
        step={numericTypes.has(column.type) ? '0.01' : undefined}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') { event.preventDefault(); commit() }
          else if (event.key === 'Escape') setEditing(false)
        }}
      />
    )
  }

  return (
    <span
      className={`source-value${canEdit ? ' source-editable' : ''}`}
      title={canEdit ? `${column.label}: double-click to edit` : `${column.label}${shown === '-' ? ' (empty)' : ''}`}
      onDoubleClick={() => {
        if (!canEdit) return
        setDraft(value == null ? '' : String(value))
        setEditing(true)
      }}
    >
      {shown}
    </span>
  )
}

/**
 * Budget → Records.
 *
 * Renders the standard Budget fields followed by the user's custom columns and
 * the year-wise periods found in imported records. A new row is created inline
 * in this same table, so it appears in the sheet immediately.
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
  onFiltersChange,
  onColumnsChange,
  reloadKey = 0,
  canEdit = false,
  creating = false,
  onCreated,
  onChanged,
  onCancelCreate,
}) {
  const currency = settings?.currency || 'INR'
  const [state, setState] = useState({ columns: [], items: [], total: 0, facets: {} })
  const [search, setSearch] = useState('')
  const [term, setTerm] = useState('')
  const [columnFilters, setColumnFilters] = useState({})
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [sort, setSort] = useState({ key: '', dir: 'asc' })
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(50)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [draft, setDraft] = useState({})
  const [draftError, setDraftError] = useState('')
  const [savingDraft, setSavingDraft] = useState(false)
  const topScrollRef = useRef(null)
  const tableScrollRef = useRef(null)
  const tableRef = useRef(null)
  const [tableWidth, setTableWidth] = useState(0)

  // The top bar and the table share one horizontal position without writing to
  // each other on every scroll event.
  useMirroredHorizontalScroll(tableScrollRef, topScrollRef)

  // The 24 approved Budget columns first, then the columns the user created,
  // then any other year-wise period — the same order in every surface.
  const displayColumns = useMemo(() => {
    const resolved = BUDGET_SHEET_COLUMNS.map((column) => {
      if (column.quarter) {
        // An approved quarter is its own year-wise period column, so editing
        // it writes that one quarter of that one financial year.
        const periodColumn = state.columns.find((entry) =>
          entry.kind === 'period' &&
          entry.key === `period|quarter|${column.year}|${column.quarter}|${column.valueType}`,
        )
        return { ...column, source: periodColumn, kind: periodColumn ? 'period' : undefined }
      }
      return { ...column, source: resolveBudgetSourceColumn(state.columns, column) }
    })
    const usedSourceKeys = new Set(resolved.map((column) => column.source?.key).filter(Boolean))
    // Every other column the uploaded sheet really carries, in workbook order.
    // A quarter heading is shown once, as its year-wise period column below.
    const uploaded = state.columns
      .filter((column) => column.kind === 'sheet' && !usedSourceKeys.has(column.key) && !parsePeriodHeader(column.label) && !mapsToBudgetField(column.label))
      .map((column) => ({ ...column, width: 170, source: column }))
    return [
      ...resolved,
      ...uploaded,
      ...state.columns
        .filter((column) => column.kind === 'custom')
        .map((column) => ({
          ...column,
          // The API keys a custom column as `custom|cf_key`; the values API
          // expects the bare `cf_key`.
          customKey: String(column.key).replace(/^custom\|/, ''),
          type: column.type === 'currency' || column.type === 'boolean' || column.type === 'date' ? column.type : 'text',
          width: 170,
          source: column,
        })),
      ...state.columns
        .filter((column) => column.kind === 'period' && !usedSourceKeys.has(column.key))
        .map((column) => ({ ...column, type: 'currency', width: 145, source: column })),
    ]
  }, [state.columns])

  const serializedFilters = useMemo(() => JSON.stringify(columnFilters), [columnFilters])
  const hasColumnFilters = Object.keys(columnFilters).some((key) => String(columnFilters[key]?.value || '').trim() || String(columnFilters[key]?.valueTo || '').trim())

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
  }, [displayColumns.length, state.items.length, creating])


  useEffect(() => {
    const timer = setTimeout(() => setTerm(search.trim()), 250)
    return () => clearTimeout(timer)
  }, [search])

  useEffect(() => {
    setPage(1)
    onSearchTerm?.(term)
  }, [term, pageSize, sort, onSearchTerm])

  useEffect(() => {
    setPage(1)
    onFiltersChange?.(columnFilters)
  }, [serializedFilters, onFiltersChange])

  useEffect(() => {
    if (!creating) return
    setPage(1)
    setDraft({})
    setDraftError('')
  }, [creating])

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const query = toQueryString({
        projectId: term,
        columnFilters: hasColumnFilters ? serializedFilters : undefined,
        page,
        pageSize,
        sort: sort.key || undefined,
        dir: sort.key ? sort.dir : undefined,
      })
      const data = await api.get(`/assessments/source${query}`)
      const columns = data.columns || []
      setState({ columns, items: data.items || [], total: data.total || 0, facets: data.facets || {} })
      const uploadedSourceKeys = new Set(
        BUDGET_SHEET_COLUMNS.map((column) => resolveBudgetSourceColumn(columns, column)?.key).filter(Boolean),
      )
      onColumnsChange?.([
        ...BUDGET_SHEET_COLUMNS.map((column) => ({
          key: `budget|${column.key}`,
          label: column.label,
          kind: column.type,
        })),
        // Uploaded columns outside the standard set are downloadable too.
        ...columns
          .filter((column) => column.kind === 'sheet' && !uploadedSourceKeys.has(column.key) && !parsePeriodHeader(column.label) && !mapsToBudgetField(column.label))
          .map((column) => ({ key: column.key, label: column.label, kind: 'text' })),
        // Custom columns are downloadable too, so a column the user adds is
        // never missing from the per-column export dialog.
        ...columns.filter((column) => column.kind === 'custom').map((column) => ({
          key: column.key,
          label: column.label,
          kind: column.type,
        })),
        // The four approved quarters are already in the standard list above.
        ...columns.filter((column) => column.kind === 'period' && !BUDGET_SHEET_COLUMNS.some(
          (approved) => approved.quarter && `period|quarter|${approved.year}|${approved.quarter}|${approved.valueType}` === column.key,
        )),
      ])
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }, [term, page, pageSize, sort, serializedFilters, hasColumnFilters, onColumnsChange])

  useEffect(() => {
    load()
  }, [load, reloadKey])

  /** Writes one edited cell through the same endpoint the edit form uses. */
  const saveCell = async (item, column, value) => {
    const trimmed = value === '' ? null : value
    try {
      if (column.recordKey) {
        await api.patch(`/assessments/${item.id}`, { [column.recordKey]: trimmed })
      } else if (column.kind === 'custom') {
        await api.patch(`/assessments/${item.id}`, { custom: { [column.customKey]: value } })
      } else if (column.kind === 'period') {
        await api.patch(`/assessments/${item.id}`, { period: { ...periodFromKey(column.key), amount: trimmed } })
      } else {
        return
      }
      setError('')
      await load()
      onChanged?.()
    } catch (err) {
      setError(err.message)
    }
  }

  /** Builds the stored record from the inline draft row and saves it. */
  const saveDraft = async () => {
    const payload = {}
    const custom = {}
    const periods = []
    for (const column of displayColumns) {
      const raw = draft[column.key]
      if (column.recordKey) {
        payload[column.recordKey] = raw === undefined || raw === '' ? null : raw
      } else if (column.kind === 'custom') {
        if (raw !== undefined && String(raw).trim() !== '') custom[column.customKey] = raw
      } else if (column.kind === 'period' && raw !== undefined && String(raw).trim() !== '') {
        periods.push({ ...periodFromKey(column.key), amount: raw })
      }
    }

    if (Object.keys(custom).length) payload.custom = custom
    if (periods.length) payload.periods = periods

    setSavingDraft(true)
    setDraftError('')
    try {
      await api.post('/assessments', payload)
      setDraft({})
      await load()
      onCreated?.()
    } catch (err) {
      setDraftError(err.message)
    } finally {
      setSavingDraft(false)
    }
  }

  const pages = Math.max(1, Math.ceil(state.total / pageSize))
  const currentPage = Math.min(page, pages)
  const toggleSort = (key) =>
    setSort((prev) => (prev.key === key ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' }))
  const startIndex = (currentPage - 1) * pageSize
  const pageIds = state.items.map((item) => item.id)
  const allPageSelected = pageIds.length > 0 && pageIds.every((id) => selectedIds.has(id))
  const activeFilterCount = Object.values(columnFilters).filter((filter) => String(filter?.value || '').trim() || String(filter?.valueTo || '').trim()).length
  const filterColumns = [...new Map(displayColumns.filter((column) => column.source?.key).map((column) => [column.source.key, column])).values()]
  const updateFilter = (key, next) => setColumnFilters((current) => {
    const value = { ...(current[key] || {}), ...next }
    if (!String(value.value || '').trim() && !String(value.valueTo || '').trim()) {
      const rest = { ...current }
      delete rest[key]
      return rest
    }
    return { ...current, [key]: value }
  })

  const filterControl = (column) => {
    const key = column.source?.key
    if (!key) return null
    const value = columnFilters[key] || { operator: 'contains', value: '', valueTo: '' }
    const label = column.label
    const dateType = column.type === 'date' || /\bdate\b/i.test(label)
    const numeric = numericTypes.has(column.type)
    const faceted = /^(department|cost type|vendor name|vendor|supplier)$/i.test(label)
    const options = state.facets[key] || []
    return (
      <label className="budget-column-filter" key={key}>
        <span title={label}>{label}</span>
        {dateType ? (
          <span className="budget-range-filter">
            <input className="input" type="date" aria-label={`${label} from`} value={value.value || ''} onChange={(event) => updateFilter(key, { operator: 'dateBetween', value: event.target.value })} />
            <input className="input" type="date" aria-label={`${label} to`} value={value.valueTo || ''} onChange={(event) => updateFilter(key, { operator: 'dateBetween', valueTo: event.target.value })} />
          </span>
        ) : numeric ? (
          <span className="budget-number-filter">
            <select className="select" aria-label={`${label} comparison`} value={value.operator || 'eq'} onChange={(event) => updateFilter(key, { operator: event.target.value })}>
              <option value="eq">Equals</option><option value="gt">Greater than</option><option value="lt">Less than</option><option value="between">Range</option>
            </select>
            <input className="input" type="number" step="any" aria-label={`${label} value`} placeholder={value.operator === 'between' ? 'Min' : 'Value'} value={value.value || ''} onChange={(event) => updateFilter(key, { value: event.target.value })} />
            {value.operator === 'between' ? <input className="input" type="number" step="any" aria-label={`${label} maximum`} placeholder="Max" value={value.valueTo || ''} onChange={(event) => updateFilter(key, { valueTo: event.target.value })} /> : null}
          </span>
        ) : faceted ? (
          <select className="select" aria-label={`Filter ${label}`} value={value.value || ''} onChange={(event) => updateFilter(key, { operator: 'select', value: event.target.value })}>
            <option value="">All values</option>{options.map((option) => <option key={option} value={option}>{option}</option>)}
          </select>
        ) : (
          <input className="input" type="search" aria-label={`Search ${label}`} placeholder={`Search ${label}`} value={value.value || ''} onChange={(event) => updateFilter(key, { operator: 'contains', value: event.target.value })} />
        )}
      </label>
    )
  }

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
        <div className="budget-filter-toolbar flex min-w-[220px] flex-1 flex-wrap items-center justify-end gap-2 sm:max-w-[520px]">
          <div className="relative min-w-[200px] flex-1">
            <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-3)' }} />
            <input
              className="input source-search-input"
              placeholder="Search by Project ID…"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              aria-label="Search by Project ID"
            />
            {search ? <button type="button" className="icon-btn absolute right-1.5 top-1/2 -translate-y-1/2" onClick={() => setSearch('')} aria-label="Clear search"><X size={12} /></button> : null}
          </div>
          <button type="button" className={`btn btn-sm budget-filter-toggle ${filtersOpen || activeFilterCount ? 'btn-primary' : ''}`} onClick={() => setFiltersOpen((open) => !open)} aria-expanded={filtersOpen}>
            <Filter size={13} /> Column filters{activeFilterCount ? ` · ${activeFilterCount}` : ''}
          </button>
        </div>
      </div>

      {filtersOpen ? (
        <div className="budget-column-filter-panel" aria-label="Budget column filters">
          <div className="budget-column-filter-head">
            <span>Filter by column</span>
            {activeFilterCount ? <button type="button" className="btn btn-sm" onClick={() => setColumnFilters({})}>Clear all</button> : null}
          </div>
          <div className="budget-column-filter-grid">{filterColumns.map(filterControl)}</div>
        </div>
      ) : null}

      {error ? <div className="p-4 text-[12.5px]" style={{ color: 'var(--red)' }}>{error}</div> : null}

      {!error ? (
        <div
          ref={tableScrollRef}
          className="source-table-wrap"
        >
          <div
            ref={topScrollRef}
            className="source-table-top-scroll"
            role="region"
            aria-label="Scroll Budget columns horizontally"
            tabIndex={0}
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
              {creating ? (
                <tr className="source-draft-row">
                  <td><span className="faint" aria-hidden="true">•</span></td>
                  <td className="source-index mono faint">new</td>
                  {displayColumns.map((column) => {
                    const editable = Boolean(column.recordKey) || column.kind === 'custom' || column.kind === 'period'
                    return (
                      <td key={column.key} style={{ width: column.width, minWidth: column.width, maxWidth: column.width }}>
                        {editable ? (
                          <input
                            className="input inline-edit"
                            type={inputTypeFor(column.type)}
                            step={numericTypes.has(column.type) ? '0.01' : undefined}
                            value={draft[column.key] ?? ''}
                            placeholder={column.recordKey === 'poDate' ? 'Required' : ''}
                            aria-label={`New row ${column.label}`}
                            onChange={(event) => setDraft((prev) => ({ ...prev, [column.key]: event.target.value }))}
                          />
                        ) : (
                          <span className="source-value faint" title="Imported column: it exists only in the uploaded sheet">—</span>
                        )}
                      </td>
                    )
                  })}
                  <td className="text-right">
                    <span className="inline-flex items-center justify-end gap-1">
                      <button type="button" className="btn btn-sm btn-primary" onClick={saveDraft} disabled={savingDraft}>
                        {savingDraft ? 'Saving…' : 'Save row'}
                      </button>
                      <button type="button" className="btn btn-sm" onClick={onCancelCreate} disabled={savingDraft}>
                        Cancel
                      </button>
                    </span>
                  </td>
                </tr>
              ) : null}
              {creating && draftError ? (
                <tr>
                  <td colSpan={displayColumns.length + 3} className="px-4 py-2 text-[11.5px]" style={{ color: 'var(--red)' }} role="alert">
                    {draftError}
                  </td>
                </tr>
              ) : null}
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
                    const editable = Boolean(column.recordKey) || column.kind === 'custom' || column.kind === 'period'
                    return (
                      <td
                        key={column.key}
                        style={{ width: column.width, minWidth: column.width, maxWidth: column.width }}
                        onClick={(event) => event.stopPropagation()}
                      >
                        <SourceCell
                          value={value}
                          column={column}
                          currency={currency}
                          canEdit={canEdit && editable}
                          onSave={(next) => saveCell(item, column, next)}
                        />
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
              {!loading && !state.items.length && !creating ? (
                <tr>
                  <td colSpan={displayColumns.length + 3} className="py-10 text-center">
                    <p className="text-[13px] font-medium">{term ? 'No records match this search' : 'No budget records yet'}</p>
                    <p className="mt-1 text-[11.5px] faint">
                      {term ? 'Clear the search to see every record.' : 'Add a row here or import a register in Excel Center to populate the supported Budget Sheet columns.'}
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
