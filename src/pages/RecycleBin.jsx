import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArchiveRestore, Clock3, RefreshCw, Search, ShieldAlert, Trash2, X } from 'lucide-react'
import { Badge, Card, CardHeader, EmptyState, PageHeader } from '../components/ui'
import { useConfirm } from '../components/ConfirmDialog'
import './admin-sections.css'
import { api, toQueryString } from '../lib/api'

const MODULE_OPTIONS = [
  { value: 'all', label: 'All record types' },
  { value: 'assessments', label: 'Assessment records' },
  { value: 'vendors', label: 'Vendors' },
  { value: 'software', label: 'Software licences' },
  { value: 'hardware', label: 'Hardware components' },
]

const MODULE_TONE = { assessments: 'brand', vendors: 'violet', software: 'blue', hardware: 'amber' }

function formatDateTime(value) {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function formatRemaining(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return 'Expiring now'
  const minutes = Math.floor(ms / 60000)
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor((minutes % 1440) / 60)
  const rest = minutes % 60
  if (days > 0) return `${days}d ${hours}h left`
  if (hours > 0) return `${hours}h ${rest}m left`
  return `${Math.max(rest, 1)}m left`
}

const RETAIN_MS = 72 * 60 * 60 * 1000

export default function RecycleBin({ notify, refreshKey = 0, onChanged }) {
  const confirm = useConfirm()
  const [filters, setFilters] = useState({ search: '', module: 'all', from: '', to: '' })
  const [data, setData] = useState({ items: [], total: 0, counts: { all: 0 }, retentionHours: 72 })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [selected, setSelected] = useState(() => new Set())
  const [busy, setBusy] = useState(false)
  const [now, setNow] = useState(() => Date.now())

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const result = await api.get(`/recycle-bin${toQueryString(filters)}`)
      setData(result)
      setError('')
      setSelected((current) => {
        if (!current.size) return current
        const present = new Set(result.items.map((item) => item.id))
        const next = new Set([...current].filter((id) => present.has(id)))
        return next.size === current.size ? current : next
      })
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

  // Keep the countdown honest without asking the server on every tick.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000)
    return () => clearInterval(timer)
  }, [])

  const items = useMemo(
    () => data.items.map((item) => ({ ...item, remainingMs: new Date(item.expiresAt).getTime() - now })),
    [data.items, now],
  )

  const update = (key) => (event) => setFilters((prev) => ({ ...prev, [key]: event.target.value }))
  const hasFilters = Boolean(filters.search || filters.module !== 'all' || filters.from || filters.to)

  const toggle = (id) =>
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const allSelected = items.length > 0 && items.every((item) => selected.has(item.id))
  const toggleAll = () =>
    setSelected(() => (allSelected ? new Set() : new Set(items.map((item) => item.id))))

  const restore = async (ids) => {
    if (!ids.length || busy) return
    const approved = await confirm({
      title: ids.length > 1 ? `Restore ${ids.length} records?` : 'Restore this record?',
      recordName: ids.length === 1 ? items.find((item) => item.id === ids[0])?.label : '',
      description:
        'The record returns to its original module with its original details, identifier and links. Nothing is duplicated.',
      confirmLabel: ids.length > 1 ? `Restore ${ids.length} records` : 'Restore record',
    })
    if (!approved) return
    setBusy(true)
    try {
      const result = await api.post('/recycle-bin/bulk-restore', { ids })
      if (result.restored) {
        notify?.(`${result.restored} record${result.restored === 1 ? '' : 's'} restored`)
        onChanged?.()
      }
      if (result.failed?.length) {
        notify?.(`${result.failed.length} record(s) could not be restored · ${result.failed[0].reason}`)
      }
      setSelected(new Set())
      load()
    } catch (err) {
      notify?.(err.message)
    } finally {
      setBusy(false)
    }
  }

  const purge = async (item) => {
    if (busy) return
    const approved = await confirm({
      title: 'Permanently delete this record?',
      recordName: item.label,
      recordMeta: item.subtitle,
      description: 'This action will permanently delete this record. It cannot be recovered.',
      confirmLabel: 'Permanently Delete',
      tone: 'danger',
    })
    if (!approved) return
    setBusy(true)
    try {
      await api.delete(`/recycle-bin/${item.id}`)
      notify?.(`${item.label} permanently deleted`)
      setSelected((current) => {
        const next = new Set(current)
        next.delete(item.id)
        return next
      })
      load()
    } catch (err) {
      notify?.(err.message)
    } finally {
      setBusy(false)
    }
  }

  const counts = data.counts || { all: 0 }
  const chips = [
    { value: 'all', label: 'All records', count: counts.all || 0 },
    { value: 'assessments', label: 'Assessments', count: counts.assessments || 0 },
    { value: 'vendors', label: 'Vendors', count: counts.vendors || 0 },
    { value: 'software', label: 'Software', count: counts.software || 0 },
    { value: 'hardware', label: 'Hardware', count: counts.hardware || 0 },
  ]

  return (
    <div className="budget-admin-section recycle-section fade-in">
      <PageHeader
        title="Recycle Bin"
        description={`Deleted records stay here for ${data.retentionHours || 72} hours. Restore them at any time during that window; after it ends they are removed automatically.`}
        actions={
          <button type="button" className="btn" onClick={load} disabled={loading}>
            <RefreshCw size={14} className={loading ? 'spin' : ''} />
            Refresh
          </button>
        }
      />

      <Card>
        <CardHeader
          title="Deleted records"
          subtitle="Search, filter and recover records before their recovery window closes."
          action={
            <span className="inline-flex items-center gap-1.5 text-[11.5px]" style={{ color: 'var(--text-3)' }}>
              <Clock3 size={13} />
              72-hour retention
            </span>
          }
        />

        <div className="recycle-toolbar">
          <label className="recycle-search">
            <Search size={14} />
            <input
              type="search"
              value={filters.search}
              onChange={update('search')}
              placeholder="Search deleted records, users or cities"
              aria-label="Search deleted records"
            />
            {filters.search ? (
              <button
                type="button"
                onClick={() => setFilters((prev) => ({ ...prev, search: '' }))}
                aria-label="Clear search"
              >
                <X size={12} />
              </button>
            ) : null}
          </label>

          <select className="input recycle-select" value={filters.module} onChange={update('module')} aria-label="Filter by record type">
            {MODULE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>

          <label className="recycle-date">
            <span>Deleted from</span>
            <input className="input" type="date" value={filters.from} onChange={update('from')} max={filters.to || undefined} />
          </label>
          <label className="recycle-date">
            <span>to</span>
            <input className="input" type="date" value={filters.to} onChange={update('to')} min={filters.from || undefined} />
          </label>

          {hasFilters ? (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setFilters({ search: '', module: 'all', from: '', to: '' })}
            >
              Clear filters
            </button>
          ) : null}
        </div>

        <div className="recycle-chips">
          {chips.map((chip) => (
            <button
              key={chip.value}
              type="button"
              className={`chip ${filters.module === chip.value ? 'on' : ''}`}
              onClick={() => setFilters((prev) => ({ ...prev, module: chip.value }))}
            >
              {chip.label} · {chip.count}
            </button>
          ))}
        </div>

        {selected.size ? (
          <div className="recycle-bulkbar">
            <span>
              {selected.size} selected
            </span>
            <div className="flex items-center gap-2">
              <button type="button" className="btn btn-sm btn-primary" onClick={() => restore([...selected])} disabled={busy}>
                <ArchiveRestore size={13} />
                Restore selected
              </button>
              <button type="button" className="btn btn-sm" onClick={() => setSelected(new Set())}>
                Clear selection
              </button>
            </div>
          </div>
        ) : null}

        {error ? (
          <div className="px-4 pb-3 text-[12px]" style={{ color: 'var(--red)' }} role="alert">
            {error}
          </div>
        ) : null}

        {!loading && !items.length ? (
          <EmptyState
            icon={ShieldAlert}
            title={hasFilters ? 'No deleted records match these filters' : 'The Recycle Bin is empty'}
            description={
              hasFilters
                ? 'Widen the filters or clear the search to see every deleted record.'
                : 'Deleted assessment, vendor, software and Hardware records appear here and can be restored for 72 hours.'
            }
          />
        ) : null}

        {items.length ? (
          <div className="table-scroll">
            <table className="data-table recycle-table">
              <thead>
                <tr>
                  <th className="w-9">
                    <input
                      type="checkbox"
                      checked={allSelected}
                      onChange={toggleAll}
                      aria-label="Select every deleted record on this page"
                    />
                  </th>
                  <th>Record</th>
                  <th>Type</th>
                  <th className="recycle-col-by">Deleted by</th>
                  <th className="recycle-col-date">Deleted</th>
                  <th>Recovery window</th>
                  <th className="text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => {
                  const remaining = Number.isFinite(item.remainingMs) ? item.remainingMs : 0
                  const percent = Math.max(0, Math.min(100, Math.round((remaining / RETAIN_MS) * 100)))
                  const urgent = remaining < 24 * 60 * 60 * 1000
                  return (
                    <tr key={item.id}>
                      <td>
                        <input
                          type="checkbox"
                          checked={selected.has(item.id)}
                          onChange={() => toggle(item.id)}
                          aria-label={`Select ${item.label}`}
                        />
                      </td>
                      <td>
                        <div className="recycle-name">{item.label}</div>
                        {item.subtitle ? <div className="recycle-sub">{item.subtitle}</div> : null}
                      </td>
                      <td>
                        <Badge tone={MODULE_TONE[item.module] || 'neutral'}>{item.recordType}</Badge>
                      </td>
                      <td className="recycle-by recycle-col-by">{item.deletedBy}</td>
                      <td className="recycle-date-cell recycle-col-date">{formatDateTime(item.deletedAt)}</td>
                      <td>
                        <div className={`recycle-remaining ${urgent ? 'is-urgent' : ''}`}>
                          <span>{formatRemaining(remaining)}</span>
                          <span className="recycle-track" aria-hidden="true">
                            <span className="recycle-track-fill" style={{ width: `${percent}%` }} />
                          </span>
                        </div>
                      </td>
                      <td>
                        <div className="flex justify-end gap-1">
                          <button
                            type="button"
                            className="icon-btn"
                            onClick={() => restore([item.id])}
                            disabled={busy}
                            title="Restore record"
                            aria-label={`Restore ${item.label}`}
                          >
                            <ArchiveRestore size={14} />
                          </button>
                          <button
                            type="button"
                            className="icon-btn icon-btn-danger"
                            onClick={() => purge(item)}
                            disabled={busy}
                            title="Delete permanently"
                            aria-label={`Permanently delete ${item.label}`}
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : null}

        <div className="recycle-foot">
          <span>
            {data.total ?? items.length} record{(data.total ?? items.length) === 1 ? '' : 's'} in the Recycle Bin
          </span>
          <span className="inline-flex items-center gap-1.5">
            <ShieldAlert size={12} />
            Permanent deletion needs an administrator and a second confirmation
          </span>
        </div>
      </Card>
    </div>
  )
}
