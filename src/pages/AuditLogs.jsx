import { useCallback, useEffect, useState } from 'react'
import { History, RefreshCw } from 'lucide-react'
import { Badge, Card, CardHeader, EmptyState, PageHeader } from '../components/ui'
import { api, toQueryString } from '../lib/api'
import './admin-sections.css'

const ACTION_TONE = {
  create: 'green',
  update: 'blue',
  delete: 'red',
  'excel-create': 'green',
  'excel-update': 'blue',
  'column-create': 'violet',
  'column-update': 'violet',
  'column-delete': 'red',
}

const ACTION_LABEL = {
  create: 'Created',
  update: 'Edited',
  delete: 'Deleted',
  'excel-create': 'Imported',
  'excel-update': 'Imported change',
  'column-create': 'Column added',
  'column-update': 'Column edited',
  'column-delete': 'Column removed',
}

const MODULES = [
  { value: '', label: 'All modules' },
  { value: 'assessments', label: 'Financial records' },
  { value: 'custom-columns', label: 'Custom columns' },
]

const formatWhen = (value) => {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })
}

const showValue = (value) => {
  if (value === null || value === undefined || value === '') return '—'
  const text = String(value)
  return text.length > 40 ? `${text.slice(0, 40)}…` : text
}

const PAGE_SIZE = 50

export default function AuditLogs() {
  const [filters, setFilters] = useState({ module: '', action: '' })
  const [page, setPage] = useState(0)
  const [data, setData] = useState({ items: [], total: 0 })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      setData(await api.get(`/audit${toQueryString({ ...filters, limit: PAGE_SIZE, offset: page * PAGE_SIZE })}`))
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }, [filters, page])

  useEffect(() => { load() }, [load])

  const pages = Math.max(1, Math.ceil(data.total / PAGE_SIZE))

  return (
    <div className="budget-admin-section audit-section fade-in">
      <PageHeader
        title="Audit Logs"
        description="Who changed which field, the previous value and the new value — for manual edits, Excel imports, deletions and custom columns."
        actions={<button type="button" className="btn" onClick={load} disabled={loading}><RefreshCw size={14} className={loading ? 'spin' : ''} /> Refresh</button>}
      />

      <Card className="mb-4">
        <div className="filter-bar">
          <select className="input input-auto" value={filters.module} onChange={(event) => { setPage(0); setFilters((prev) => ({ ...prev, module: event.target.value })) }}>
            {MODULES.map((module) => <option key={module.value} value={module.value}>{module.label}</option>)}
          </select>
          <select className="input input-auto" value={filters.action} onChange={(event) => { setPage(0); setFilters((prev) => ({ ...prev, action: event.target.value })) }}>
            <option value="">All actions</option>
            <option value="create">Created</option>
            <option value="update">Edited</option>
            <option value="delete">Deleted</option>
            <option value="excel-create">Imported new</option>
            <option value="excel-update">Imported change</option>
            <option value="column-create">Column added</option>
            <option value="column-update">Column edited</option>
            <option value="column-delete">Column removed</option>
          </select>
        </div>
      </Card>

      {error ? <div className="card p-4 text-[12.5px]" style={{ color: 'var(--red)' }}>{error}</div> : null}

      {!error && !loading && !data.items.length ? (
        <Card>
          <EmptyState icon={History} title="No audit entries yet" description="Edits, imports and deletions appear here with the user, field and previous value." />
        </Card>
      ) : null}

      {data.items.length ? (
        <Card>
          <CardHeader title={`${data.total} entr${data.total === 1 ? 'y' : 'ies'}`} subtitle="Newest first. Changes are stored per field, with the values before and after." />
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr><th>When</th><th>User</th><th>Action</th><th>Record</th><th>Changes</th></tr>
              </thead>
              <tbody>
                {data.items.map((entry) => (
                  <tr key={entry.id}>
                    <td className="whitespace-nowrap text-[11.5px] mono">{formatWhen(entry.createdAt)}</td>
                    <td className="max-w-[160px] truncate text-[12px]">{entry.userName || <span className="faint">System</span>}</td>
                    <td><Badge tone={ACTION_TONE[entry.action] || 'neutral'}>{ACTION_LABEL[entry.action] || entry.action}</Badge></td>
                    <td className="max-w-[200px] truncate text-[12px]">{entry.label || entry.recordId || '—'}</td>
                    <td className="max-w-[420px]">
                      {entry.changes?.length ? entry.changes.slice(0, 5).map((change) => (
                        <div key={change.field} className="truncate text-[11.5px]">
                          <span className="faint">{change.label}:</span> {showValue(change.from)} → {showValue(change.to)}
                        </div>
                      )) : <span className="text-[11.5px] faint">{entry.action === 'delete' || entry.action?.startsWith('column') ? 'No field values recorded' : 'Record created'}</span>}
                      {entry.changes?.length > 5 ? <div className="text-[11px] faint">+{entry.changes.length - 5} more fields</div> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="table-footer">
            <span className="text-[11.5px] faint">Page {page + 1} of {pages}</span>
            <div className="flex gap-2">
              <button type="button" className="btn btn-sm" disabled={page === 0} onClick={() => setPage((value) => value - 1)}>Previous</button>
              <button type="button" className="btn btn-sm" disabled={page + 1 >= pages} onClick={() => setPage((value) => value + 1)}>Next</button>
            </div>
          </div>
        </Card>
      ) : null}
    </div>
  )
}
