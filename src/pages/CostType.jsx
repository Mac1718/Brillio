import { useCallback, useEffect, useMemo, useState } from 'react'
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { AlertTriangle, Download, Pencil, PiggyBank, Scale, Trash2, TrendingUp, Wallet } from 'lucide-react'
import { Badge, Card, CardHeader, EmptyState, KpiCard, PageHeader, SectionTitle } from '../components/ui'
import RecordForm from '../components/RecordForm'
import { useConfirm } from '../components/ConfirmDialog'
import { api, toQueryString } from '../lib/api'
import { downloadBlob } from '../lib/downloads'
import { formatCurrency } from '../lib/format'
import { useAuth } from '../auth/AuthContext'
import './cost-type.css'

const chartTooltip = {
  contentStyle: { background: 'var(--panel)', border: '1px solid var(--border)', borderRadius: 10, fontSize: 11.5, color: 'var(--text)' },
  labelStyle: { color: 'var(--text-2)', fontSize: 11 },
}

const PAGE_SIZE = 200

const textCell = (value) =>
  value == null || value === '' ? (
    <span className="faint">—</span>
  ) : (
    <span className="block max-w-[180px] truncate" title={String(value)}>{value}</span>
  )

const typeTone = (type) => (type === 'CAPEX' ? 'blue' : type === 'OPEX' ? 'violet' : 'amber')

/**
 * CAPEX / OPEX Management.
 *
 * Read-only views over the assessment records imported at Assessment Records.
 * Every figure below is a direct sum of the selected FY expenditure column
 * and stored budget, savings, excess and year-wise quarter values,
 * Department and Project. A card or chart whose column has no values in the selected year is
 * not rendered at all, and a blank cell is never treated as a zero amount.
 */
export default function CostType({ type, notify, settings, refreshKey = 0, onChanged, navigate }) {
  const { isAdmin } = useAuth()
  const confirm = useConfirm()
  const currency = settings?.currency || 'INR'
  const isCapex = type === 'CAPEX'
  const label = isCapex ? 'CAPEX' : 'OPEX'

  const [year, setYear] = useState('')
  const [summary, setSummary] = useState(null)
  const [annualSummary, setAnnualSummary] = useState(null)
  const [records, setRecords] = useState([])
  const [columns, setColumns] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [form, setForm] = useState({ open: false, mode: 'edit', record: null })
  const [busy, setBusy] = useState(false)
  const [search, setSearch] = useState('')
  const [pageSize, setPageSize] = useState(25)
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState(() => new Set())

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const [data, list, fields] = await Promise.all([
        api.get(`/financial/summary${toQueryString({ type, year })}`),
        api.get(`/assessments${toQueryString({ costType: type, year, pageSize: PAGE_SIZE })}`),
        api.get('/custom-fields?module=assessments'),
      ])
      setSummary(data)
      setRecords(list.items)
      setColumns(fields.items || [])
      const targetYear = year || data.filters?.year
      let budget = null
      if (targetYear) {
        const fy = `FY ${targetYear}-${String(Number(targetYear) + 1).slice(-2)}`
        budget = await api.get(`/budget/summary${toQueryString({ financialYear: fy, costType: type })}`).catch(() => null)
      }
      setAnnualSummary(budget)
      if (!year && data.filters?.year) setYear(String(data.filters.year))
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }, [type, year])

  useEffect(() => { load() }, [load, refreshKey])
  useEffect(() => { setPage(1); setSelected(new Set()) }, [type, year, search, pageSize])

  const filteredRecords = useMemo(() => {
    const query = search.trim().toLowerCase()
    if (!query) return records
    return records.filter((record) => Object.entries(record).some(([key, value]) => !['periods', 'custom'].includes(key) && value != null && String(value).toLowerCase().includes(query)))
  }, [records, search])
  const pageCount = Math.max(1, Math.ceil(filteredRecords.length / pageSize))
  const visibleRecords = filteredRecords.slice((page - 1) * pageSize, page * pageSize)
  const allVisibleSelected = visibleRecords.length > 0 && visibleRecords.every((record) => selected.has(record.id))
  const toggleAllVisible = () => setSelected((current) => {
    const next = new Set(current)
    if (allVisibleSelected) visibleRecords.forEach((record) => next.delete(record.id))
    else visibleRecords.forEach((record) => next.add(record.id))
    return next
  })

  const totals = summary?.summary
  const coverage = summary?.coverage || {}
  const periodLabel = year ? `FY ${year}` : 'All years'

  // Actual and forecast quarters are charted as separate series; they are
  // never added together into one expenditure figure.
  const quarterly = useMemo(
    () => (summary?.quarterlyCost || []).map((row) => ({ name: row.name, Actual: row.cost, Forecast: row.forecast })),
    [summary],
  )
  const quarterColumns = useMemo(
    () => (summary?.periodColumns || []).filter((column) => column.kind === 'quarter'),
    [summary],
  )
  const forecastColumns = useMemo(
    () => (summary?.periodColumns || []).filter((column) => column.kind === 'fy'),
    [summary],
  )
  const hasForecast = (summary?.quarterlyCost || []).some((row) => row.forecast != null)
  const byDepartment = useMemo(
    () => (summary?.byDepartment || []).filter((row) => row.spendRecords > 0).slice(0, 8),
    [summary],
  )
  const byProject = useMemo(
    () => (summary?.byProject || []).filter((row) => row.spendRecords > 0).slice(0, 8),
    [summary],
  )

  // Annual budget, spend and remaining always come from the persisted annual
  // budget summary for this Cost Type. An unconfigured annual budget is 0, so
  // remaining is 0 minus FY spend instead of an unrelated Total Budget FY sum.
  const hasAnnualBudget = Boolean(annualSummary)
  const spendValue = hasAnnualBudget
    ? Number(annualSummary?.totalExpenditure ?? annualSummary?.totalAllocations) || 0
    : Number(totals?.spend) || 0
  const budgetValue = hasAnnualBudget ? Number(annualSummary?.initialAmount) || 0 : Number(totals?.budget) || 0
  const remainingValue = hasAnnualBudget
    ? Number(annualSummary?.availableBudget) || 0
    : budgetValue - spendValue
  const utilizationValue = budgetValue > 0 ? Math.min(100, Math.max(0, (spendValue / budgetValue) * 100)) : 0

  const cards = useMemo(() => {
    const list = [
      {
        key: 'budget',
        label: `${label} annual budget`,
        value: budgetValue,
        tone: 'brand',
        icon: Wallet,
        basis: hasAnnualBudget ? `Annual budget · ${periodLabel}` : 'Total Budget FY',
        show: hasAnnualBudget || (coverage.budget || 0) > 0,
      },
      {
        key: 'spend',
        label: `${label} spend`,
        value: spendValue,
        tone: 'blue',
        icon: TrendingUp,
        basis: hasAnnualBudget ? `Total actual spend · ${periodLabel}` : `FY ${String(year || '').slice(-2)} column`,
        show: (coverage.spend || 0) > 0 || spendValue > 0,
      },
      { key: 'savings', label: `${label} savings`, value: totals?.savings, tone: 'green', icon: PiggyBank, basis: 'Savings', show: (coverage.savings || 0) > 0 },
      { key: 'excess', label: `${label} excess`, value: totals?.excess, tone: 'amber', icon: Scale, basis: 'Excess', show: (coverage.excess || 0) > 0 },
    ]
    return totals ? list.filter((card) => card.show) : []
  }, [totals, coverage, label, year, budgetValue, spendValue, hasAnnualBudget, periodLabel])

  const hasQuarterly = (coverage.cost || 0) > 0
  const hasDepartment = byDepartment.length > 0
  const hasProject = byProject.length > 0

  const exportExcel = async () => {
    setBusy(true)
    try {
      const result = await downloadBlob(
        `/excel/export${toQueryString({ scope: 'filtered', costType: type, year })}`,
        { fallback: `brillo-${label}.xlsx` },
      )
      notify?.(`${label} workbook downloaded (${result.count} records)`)
    } catch (err) {
      notify?.(err.message)
    } finally {
      setBusy(false)
    }
  }

  const remove = async (record) => {
    const ok = await confirm({
      title: 'Delete this record?',
      recordName: record.assetId || record.name || record.projectName || 'this record',
      description: 'The record moves to the Recycle Bin for 72 hours. CAPEX and OPEX figures update immediately.',
      confirmLabel: 'Delete record',
      tone: 'danger',
    })
    if (!ok) return
    try {
      await api.delete(`/assessments/${record.id}`)
      notify?.('Moved to Recycle Bin')
      load()
      onChanged?.()
    } catch (err) {
      notify?.(err.message)
    }
  }

  return (
    <div className={`cost-management-page ${isCapex ? 'cost-management-capex' : 'cost-management-opex'} fade-in`}>
      <PageHeader
        title={`${label} Management`}
        description={`${isCapex ? 'Capital' : 'Operating'} expenditure, segregated from the files imported at Assessment Records. Every figure is a sum of an Excel column on those records; nothing is uploaded or estimated here.`}
        actions={
          <>
            <button type="button" className="btn" onClick={exportExcel} disabled={busy}><Download size={14} /> Excel</button>
            {isAdmin ? <button type="button" className="btn btn-primary" onClick={() => setForm({ open: true, mode: 'create', record: null })}>Add {label} record</button> : null}
          </>
        }
      />

      <section className="cost-management-hero" aria-label={`${label} management summary`}>
        <div className="cost-management-hero-copy">
          <span className="cost-management-kicker"><i /> {isCapex ? 'Capital investment desk' : 'Operating expense desk'}</span>
          <h1>{label} <em>management</em></h1>
          <p>Monitor recorded {isCapex ? 'capital investment' : 'operating expenditure'} by period, project and department.</p>
        </div>
        <div className="cost-management-hero-period"><span>Reporting period</span><strong>{periodLabel}</strong><small>{loading ? 'Syncing records…' : `${totals?.records || 0} records in scope`}</small></div>
      </section>

      {totals?.records ? (
        <div className="cost-management-summary" aria-label={`${label} financial summary`}>
          <div className="cost-summary-item budget"><span>{hasAnnualBudget ? 'Annual budget' : 'Total budget'}</span><strong>{formatCurrency(budgetValue, currency, true)}</strong><small>{hasAnnualBudget ? periodLabel : `${coverage.budget || 0} recorded values`}</small></div>
          <div className="cost-summary-item spend"><span>Total actual spend</span><strong>{formatCurrency(spendValue, currency, true)}</strong><small>{hasAnnualBudget ? `${periodLabel} · FY spend` : `${coverage.spend || 0} records with spend`}</small></div>
          <div className="cost-summary-item remaining"><span>Remaining budget</span><strong>{formatCurrency(remainingValue, currency, true)}</strong><small>{utilizationValue.toFixed(1)}% of budget spent</small></div>
          <div className="cost-summary-item records"><span>Records in scope</span><strong>{totals.records}</strong><small>{periodLabel}</small></div>
        </div>
      ) : null}

      <Card className="cost-management-toolbar mb-4">
        <div className="flex flex-wrap items-center justify-between gap-3 p-3">
          <div className="flex items-center gap-2 text-[12px] muted">
            <span>Financial year</span>
            <select className="input input-auto" value={year} onChange={(event) => setYear(event.target.value)} disabled={!summary?.availableYears?.length}>
              {(summary?.availableYears || []).map((value) => <option key={value} value={value}>{value}</option>)}
              {!summary?.availableYears?.length ? <option value="">No years yet</option> : null}
            </select>
            <span className="faint">from PO Date</span>
          </div>
          <div className="flex items-center gap-2">
            <Badge tone={isCapex ? 'blue' : 'violet'}>{label}</Badge>
            <span className="text-[11.5px] faint">
              {loading ? 'Loading…' : `${totals?.records || 0} record${totals?.records === 1 ? '' : 's'} in ${periodLabel}`}
            </span>
          </div>
        </div>
      </Card>

      {error ? <div className="card p-4 text-[12.5px]" style={{ color: 'var(--red)' }}>{error}</div> : null}

      {!error && (summary?.unclassifiedCostType || 0) > 0 ? (
        <div className="mb-4 flex items-start gap-2 rounded-[10px] px-3 py-2.5 text-[12px]" style={{ background: 'var(--amber-soft)', color: 'var(--amber)' }}>
          <AlertTriangle size={14} className="mt-0.5 flex-none" />
          <div>
            <span className="font-semibold">{summary.unclassifiedCostType} record{summary.unclassifiedCostType === 1 ? '' : 's'} in this period have no valid Cost Type.</span>{' '}
            They are excluded from CAPEX and OPEX rather than being assigned a category. Set Cost Type to CAPEX or OPEX in Financial Records.
          </div>
        </div>
      ) : null}

      {!error && !loading && !totals?.records ? (
        <Card>
          <EmptyState
            icon={Wallet}
            title={`No ${label} records in ${periodLabel}`}
            description={`This view only shows records imported at Assessment Records whose Cost Type reads ${label}. Import a register there, or set Cost Type to ${label} on existing records. Nothing is estimated or generated.`}
            action={
              navigate ? (
                <>
                  <button type="button" className="btn btn-primary" onClick={() => navigate('excel')}>Import from Excel</button>
                  <button type="button" className="btn" onClick={() => navigate('assessments')}>Open Assessment Records</button>
                </>
              ) : null
            }
          />
        </Card>
      ) : null}

      {totals?.records ? (
        <>
          {cards.length ? (
            <div className={`cost-management-kpis grid gap-3 sm:grid-cols-2 ${cards.length >= 4 ? 'xl:grid-cols-4' : cards.length === 3 ? 'xl:grid-cols-3' : ''}`}>
              {cards.map((card) => (
                <KpiCard
                  key={card.key}
                  label={card.label}
                  value={formatCurrency(card.value, currency, true)}
                  tone={card.tone}
                  icon={card.icon}
                  foot={card.key === 'budget' && hasAnnualBudget
                    ? card.basis
                    : card.key === 'spend' && hasAnnualBudget
                      ? card.basis
                      : `Sum of ${card.basis} · ${coverage[card.key]} record${coverage[card.key] === 1 ? '' : 's'}`}
                />
              ))}
            </div>
          ) : null}

          {hasQuarterly || hasDepartment || hasProject ? (
            <div className={`mt-4 grid gap-4 ${hasQuarterly && (hasDepartment || hasProject) ? 'xl:grid-cols-2' : ''}`}>
              {hasQuarterly ? (
                <Card>
                  <CardHeader title={`Quarterly ${label} expenditure`} subtitle={`Year-wise quarters as recorded in the register · ${periodLabel}`} />
                  <div className="h-[260px] p-3">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={quarterly} barGap={3}>
                        <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
                        <XAxis dataKey="name" tick={{ fontSize: 11, fill: 'var(--text-3)' }} axisLine={false} tickLine={false} />
                        <YAxis tick={{ fontSize: 11, fill: 'var(--text-3)' }} axisLine={false} tickLine={false} tickFormatter={(value) => formatCurrency(value, currency, true)} />
                        <Tooltip {...chartTooltip} formatter={(value) => formatCurrency(value, currency)} />
                        <Bar dataKey="Actual" name="Actual" fill={isCapex ? 'var(--chart-1)' : 'var(--chart-4)'} radius={[4, 4, 0, 0]} />
                        {hasForecast ? <Bar dataKey="Forecast" name="Forecast" fill="var(--chart-3)" radius={[4, 4, 0, 0]} /> : null}
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </Card>
              ) : null}

              {hasDepartment ? (
                <Card>
                  <CardHeader title={`Department-wise ${label} expenditure`} subtitle={`FY ${String(year || '').slice(-2)} by Department · ${periodLabel}`} />
                  <div className="h-[260px] p-3">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={byDepartment} layout="vertical" margin={{ left: 8, right: 16 }}>
                        <CartesianGrid stroke="var(--chart-grid)" horizontal={false} />
                        <XAxis type="number" tick={{ fontSize: 10.5, fill: 'var(--text-3)' }} axisLine={false} tickLine={false} tickFormatter={(value) => formatCurrency(value, currency, true)} />
                        <YAxis type="category" dataKey="name" width={120} tick={{ fontSize: 10.5, fill: 'var(--text-3)' }} axisLine={false} tickLine={false} />
                        <Tooltip {...chartTooltip} formatter={(value) => formatCurrency(value, currency)} />
                        <Bar dataKey="spend" name={`FY ${String(year || '').slice(-2)}`} radius={[0, 4, 4, 0]}>
                          {byDepartment.map((row, index) => <Cell key={row.name} fill={`var(--chart-${(index % 6) + 1})`} />)}
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </Card>
              ) : null}

              {hasProject ? (
                <Card className={hasQuarterly && hasDepartment ? 'xl:col-span-2' : ''}>
                  <CardHeader title={`Project-wise ${label} expenditure`} subtitle={`FY ${String(year || '').slice(-2)} by Project Name / Project ID · ${periodLabel}`} />
                  <div className="h-[260px] p-3">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={byProject} layout="vertical" margin={{ left: 8, right: 16 }}>
                        <CartesianGrid stroke="var(--chart-grid)" horizontal={false} />
                        <XAxis type="number" tick={{ fontSize: 10.5, fill: 'var(--text-3)' }} axisLine={false} tickLine={false} tickFormatter={(value) => formatCurrency(value, currency, true)} />
                        <YAxis type="category" dataKey="name" width={160} tick={{ fontSize: 10.5, fill: 'var(--text-3)' }} axisLine={false} tickLine={false} />
                        <Tooltip {...chartTooltip} formatter={(value) => formatCurrency(value, currency)} />
                        <Bar dataKey="spend" name={`FY ${String(year || '').slice(-2)}`} fill={isCapex ? 'var(--chart-3)' : 'var(--chart-5)'} radius={[0, 4, 4, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </Card>
              ) : null}
            </div>
          ) : null}

          <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
          <SectionTitle hint={`${filteredRecords.length} of ${records.length} records · ${selected.size} selected`}>
            {label} transactions · {periodLabel}
          </SectionTitle>
          <div className="flex flex-wrap items-center gap-2">
            <input className="input" value={search} onChange={(event) => setSearch(event.target.value)} placeholder={`Search ${label} records...`} aria-label={`Search ${label} records`} />
            <label className="text-[11px] muted" htmlFor={`${label}-page-size`}>Rows</label>
            <select id={`${label}-page-size`} className="input input-auto" value={pageSize} onChange={(event) => setPageSize(Number(event.target.value))}>{[25, 50, 100].map((size) => <option key={size} value={size}>{size}</option>)}</select>
          </div>
          </div>

          <Card className="cost-register-card">
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th><input type="checkbox" aria-label={`Select all visible ${label} records`} checked={allVisibleSelected} onChange={toggleAllVisible} /></th>
                    <th>#</th>
                    <th>Record</th>
                    <th>Department</th>
                    <th>Cost Type</th>
                    <th>Project ID</th>
                    <th>Project Name</th>
                    <th>Category</th>
                    <th>Memo</th>
                    <th>BAU</th>
                    <th>Vendor Name</th>
                    <th>Remarks</th>
                    <th>Employee ID/GL</th>
                    {quarterColumns.map((column) => (
                      <th key={column.key} className="whitespace-nowrap text-right" title={column.longLabel}>{column.label}</th>
                    ))}
                    <th className="text-right">Total Budget FY</th>
                    <th className="text-right">Savings</th>
                    <th className="text-right">Excess</th>
                    <th>PO</th>
                    <th>PO Date</th>
                    <th>PR</th>
                    <th>PR Date</th>
                    {forecastColumns.map((column) => (
                      <th key={column.key} className="whitespace-nowrap text-right" title={column.longLabel}>{column.label}</th>
                    ))}
                    {columns.map((column) => <th key={column.id}>{column.label}</th>)}
                    <th className="text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleRecords.map((record, index) => (
                    <tr key={record.id}>
                      <td><input type="checkbox" aria-label={`Select ${record.assetId || record.projectName || 'record'}`} checked={selected.has(record.id)} onChange={() => setSelected((current) => { const next = new Set(current); if (next.has(record.id)) next.delete(record.id); else next.add(record.id); return next })} /></td>
                      <td className="mono text-[11.5px]">{(page - 1) * pageSize + index + 1}</td>
                      <td className="max-w-[200px]">
                        <div className="truncate text-[12.5px] font-medium">{record.assetId || record.serial || record.projectName || record.memo || '—'}</div>
                        <div className="truncate text-[11px] faint">{record.name || ''}</div>
                      </td>
                      <td>{textCell(record.department)}</td>
                      <td><Badge tone={typeTone(record.costTypeNormalized)}>{record.costTypeNormalized}</Badge></td>
                      <td>{textCell(record.projectId)}</td>
                      <td>{textCell(record.projectName)}</td>
                      <td>{textCell(record.category)}</td>
                      <td>{textCell(record.memo)}</td>
                      <td>{textCell(record.bau)}</td>
                      <td>{textCell(record.vendorName)}</td>
                      <td>{textCell(record.remarks)}</td>
                      <td>{textCell(record.employeeGl)}</td>
                      {quarterColumns.map((column) => {
                        const amount = (record.periods || []).find(
                          (period) => period.kind === 'quarter'
                            && period.year === column.year
                            && period.quarter === column.quarter
                            && period.valueType === column.valueType,
                        )?.amount
                        return (
                          <td key={column.key} className="mono whitespace-nowrap text-right text-[11.5px]">
                            {amount == null ? <span className="faint">—</span> : formatCurrency(amount, currency)}
                          </td>
                        )
                      })}
                      {['totalBudgetFy', 'savings', 'excess'].map((key) => (
                        <td key={key} className="mono whitespace-nowrap text-right text-[11.5px]">{formatCurrency(record[key], currency)}</td>
                      ))}
                      <td>{textCell(record.po)}</td>
                      <td className="mono whitespace-nowrap text-[11.5px]">{record.poDate || <span className="faint">—</span>}</td>
                      <td>{textCell(record.pr)}</td>
                      <td className="mono whitespace-nowrap text-[11.5px]">{record.prDate || <span className="faint">—</span>}</td>
                      {forecastColumns.map((column) => {
                        const amount = (record.periods || []).find(
                          (period) => period.kind === 'fy' && period.year === column.year,
                        )?.amount
                        return (
                          <td key={column.key} className="mono whitespace-nowrap text-right text-[11.5px]">
                            {amount == null ? <span className="faint">—</span> : formatCurrency(amount, currency)}
                          </td>
                        )
                      })}
                      {columns.map((column) => (
                        <td key={column.id}>{textCell(record.custom?.[column.key])}</td>
                      ))}
                      <td>
                        <div className="flex items-center justify-end gap-1">
                          <button type="button" className="icon-btn" title="Edit record" onClick={() => setForm({ open: true, mode: 'edit', record })}><Pencil size={13} /></button>
                          {isAdmin ? <button type="button" className="icon-btn icon-btn-danger" title="Delete record" onClick={() => remove(record)}><Trash2 size={13} /></button> : null}
                        </div>
                      </td>
                    </tr>
                  ))}
                  {!visibleRecords.length ? <tr><td colSpan={24 + quarterColumns.length + forecastColumns.length + columns.length + 1} className="py-6 text-center text-[12px] faint">{search ? 'No records match the current search' : 'No transactions in this period'}</td></tr> : null}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t px-3 py-2 text-[11.5px] muted">
              <span>Showing {filteredRecords.length ? (page - 1) * pageSize + 1 : 0}-{Math.min(page * pageSize, filteredRecords.length)} of {filteredRecords.length}</span>
              <div className="flex items-center gap-2"><button type="button" className="btn btn-sm" disabled={page <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))}>Previous</button><span>Page {page} of {pageCount}</span><button type="button" className="btn btn-sm" disabled={page >= pageCount} onClick={() => setPage((value) => Math.min(pageCount, value + 1))}>Next</button></div>
            </div>
          </Card>
        </>
      ) : null}

      <RecordForm
        open={form.open}
        mode={form.mode}
        record={form.record}
        columns={columns}
        notify={notify}
        onClose={() => setForm({ open: false, mode: 'edit', record: null })}
        onSaved={() => { load(); onChanged?.() }}
      />
    </div>
  )
}
