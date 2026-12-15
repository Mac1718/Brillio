import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { AlertTriangle, CalendarRange, CheckCircle2, ClipboardList, Clock, MapPin, PiggyBank, Scale, TrendingUp, Wallet } from 'lucide-react'
import { Card, CardHeader, EmptyState, KpiCard, PageHeader, SectionTitle, Segmented } from '../components/ui'
import { api, toQueryString } from '../lib/api'
import { formatCurrency } from '../lib/format'
import { QUARTERS, QUARTER_RANGES } from '../lib/quarters'
import './analytics-page.css'

const CHART_COLORS = ['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)', 'var(--chart-4)', 'var(--chart-5)', 'var(--chart-7)']

const STATUS_COLORS = {
  Completed: 'var(--green)',
  Pending: 'var(--amber)',
  'In Progress': 'var(--blue)',
  Cancelled: 'var(--text-3)',
}

const chartTooltip = {
  contentStyle: {
    background: 'var(--panel)',
    border: '1px solid var(--border)',
    borderRadius: 10,
    fontSize: 11.5,
    color: 'var(--text)',
  },
  labelStyle: { color: 'var(--text-2)', fontSize: 11 },
}

const arrayOrEmpty = (value) => (Array.isArray(value) ? value : [])

// Analytics is also used while imports are being reconciled. Older responses,
// empty datasets, and interrupted requests can legitimately omit a breakdown;
// keep the page renderable while the next refresh supplies the full payload.
function normalizeAnalyticsPayload(payload) {
  const source = payload && typeof payload === 'object' ? payload : {}
  const financialSource = source.financial && typeof source.financial === 'object' ? source.financial : {}
  const financialTotals = financialSource.totals && typeof financialSource.totals === 'object' ? financialSource.totals : {}
  return {
    ...source,
    totals: source.totals && typeof source.totals === 'object' ? source.totals : {},
    availableYears: arrayOrEmpty(source.availableYears),
    quarters: arrayOrEmpty(source.quarters),
    byYear: arrayOrEmpty(source.byYear),
    byStatus: arrayOrEmpty(source.byStatus),
    byVendor: arrayOrEmpty(source.byVendor),
    byCity: arrayOrEmpty(source.byCity),
    byDepartment: arrayOrEmpty(source.byDepartment),
    monthly: arrayOrEmpty(source.monthly),
    financial: {
      ...financialSource,
      totals: financialTotals,
      quarters: arrayOrEmpty(financialSource.quarters),
      byDepartment: arrayOrEmpty(financialSource.byDepartment),
      byVendor: arrayOrEmpty(financialSource.byVendor),
      byProject: arrayOrEmpty(financialSource.byProject),
      byCategory: arrayOrEmpty(financialSource.byCategory),
    },
  }
}

export default function Analytics({ refreshKey = 0, settings }) {
  const [filters, setFilters] = useState({ year: '', quarter: '', status: '', vendorId: '', city: '', department: '', projectId: '', category: '', costType: '' })
  const [data, setData] = useState(null)
  const [annualBudget, setAnnualBudget] = useState(null)
  const [meta, setMeta] = useState({ vendors: [], cities: [], years: [], departments: [], projects: [], categories: [], costTypes: [] })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    api
      .get('/assessments/filters')
      .then(setMeta)
      .catch(() => setMeta({ vendors: [], cities: [], years: [], departments: [], projects: [], categories: [], costTypes: [] }))
  }, [refreshKey])

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const response = await api.get(`/analytics${toQueryString(filters)}`)
      setData(normalizeAnalyticsPayload(response))
      const budgetYear = filters.year || response.activeYear
      const requestedType = String(filters.costType || '').toUpperCase()
      const costType = ['CAPEX', 'OPEX'].includes(requestedType) ? requestedType : null
      if (budgetYear && !filters.quarter && (!requestedType || costType)) {
        const fy = `FY ${budgetYear}-${String(Number(budgetYear) + 1).slice(-2)}`
        const budget = await api.get(`/budget/summary${toQueryString({ financialYear: fy, ...(costType ? { costType } : {}) })}`).catch(() => null)
        setAnnualBudget(budget)
      } else {
        setAnnualBudget(null)
      }
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }, [filters])

  useEffect(() => {
    load()
  }, [load, refreshKey])

  const years = data?.availableYears?.length ? data.availableYears : meta.years

  const update = (key) => (event) => setFilters((prev) => ({ ...prev, [key]: event.target.value }))

  const totals = data?.totals
  const quarterChart = useMemo(
    () => arrayOrEmpty(data?.quarters).filter(Boolean).map((row) => ({ name: row.quarter, Total: row.total || 0, Completed: row.completed || 0, Pending: row.pending || 0 })),
    [data],
  )
  const yearChart = useMemo(
    () => arrayOrEmpty(data?.byYear).filter(Boolean).map((row) => ({ name: String(row.year), Total: row.total || 0, Completed: row.completed || 0 })),
    [data],
  )
  const statusChart = useMemo(
    () => arrayOrEmpty(data?.byStatus).filter(Boolean).map((row) => ({ name: row.name, value: row.value || 0 })),
    [data],
  )
  // Only chart what the uploaded records actually contain: a status or
  // completion series that is entirely zero carries no information.
  const hasCompleted = (totals?.completed || 0) > 0
  const hasStatusBreakdown = statusChart.length > 1

  const financial = data?.financial
  const currency = settings?.currency || 'INR'
  // A loaded annual budget summary is authoritative even when nothing was
  // configured yet: annual budget is 0 and remaining is 0 minus actual spend.
  const hasAnnualBudget = Boolean(annualBudget)
  const annualBudgetValue = hasAnnualBudget ? Number(annualBudget?.initialAmount) || 0 : Number(financial?.totals?.budget) || 0
  const annualSpendValue = hasAnnualBudget
    ? Number(annualBudget?.totalExpenditure ?? annualBudget?.totalAllocations) || 0
    : Number(financial?.totals?.spend) || 0
  const annualRemainingValue = hasAnnualBudget
    ? Number(annualBudget?.availableBudget) || 0
    : annualBudgetValue - annualSpendValue
  const hasBudgetFigure = financial?.hasFinancialData || hasAnnualBudget
  const spendShare = annualBudgetValue
    ? Math.round((annualSpendValue / annualBudgetValue) * 100)
    : null
  const financialGroups = [
    { title: 'Department-wise Financials', rows: financial?.byDepartment || [] },
    { title: 'Vendor-wise Financials', rows: financial?.byVendor || [] },
    { title: 'Project-wise Financials', rows: financial?.byProject || [] },
    { title: 'Category-wise Financials', rows: financial?.byCategory || [] },
  ]

  const hasRecords = (data?.totalRecords || 0) > 0
  const hasFiltered = (totals?.total || 0) > 0

  return (
    <div className="analytics-page fade-in">
      <PageHeader
        title="Quarterly & Yearly Analytics"
        description="Assessment counts use each record's PO Date. Quarterly costs use the year and quarter in their imported column headers."
        actions={
          <button type="button" className="btn" onClick={load} disabled={loading}>
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        }
      />

      <section className="analytics-hero" aria-label="Analytics snapshot">
        <div>
          <span className="analytics-kicker">Financial intelligence <i /></span>
          <h1>Quarterly &amp; Yearly <em>Analytics</em></h1>
          <p>Trace budget, expenditure and operating activity across the selected reporting period.</p>
        </div>
        <div className="analytics-hero-period"><span>Active view</span><strong>{filters.quarter || 'Whole year'}</strong><small>{filters.year || data?.activeYear || 'All financial years'}</small></div>
      </section>

      <div className="analytics-snapshot" aria-label="Analytics financial snapshot">
        <div><span>Assessments</span><strong>{totals?.total || 0}</strong><small>{hasFiltered ? 'Matching current filters' : 'Awaiting records'}</small></div>
        <div className="budget"><span>Annual budget</span><strong>{hasBudgetFigure ? formatCurrency(annualBudgetValue, currency, true) : '—'}</strong><small>{hasAnnualBudget ? (annualBudget?.configured ? 'Configured annual budget' : 'Annual budget not configured') : financial?.hasFinancialData ? 'Recorded budget values' : 'No budget data'}</small></div>
        <div className="spend"><span>Actual spend</span><strong>{hasBudgetFigure ? formatCurrency(annualSpendValue, currency, true) : '—'}</strong><small>{spendShare == null ? 'No spend data' : `${spendShare}% of budget`}</small></div>
        <div className="variance"><span>Remaining budget</span><strong>{hasBudgetFigure ? formatCurrency(annualRemainingValue, currency, true) : '—'}</strong><small>{hasAnnualBudget ? 'Annual budget less actual spend' : financial?.hasFinancialData ? 'Budget less expenditure' : 'No variance data'}</small></div>
      </div>

      <Card className="analytics-filter-card mb-4">
        {/* Whole Year / Q1–Q4: the period filter everything below is calculated from. */}
        <div className="border-b p-3" style={{ borderColor: 'var(--border)' }}>
          <Segmented
            options={[{ value: '', label: 'Whole Year' }, ...QUARTERS.map((quarter) => ({ value: quarter, label: quarter }))]}
            value={filters.quarter}
            onChange={(value) => setFilters((prev) => ({ ...prev, quarter: value }))}
          />
        </div>
        <div className="filter-bar">
          <select className="input input-auto" value={filters.year} onChange={update('year')}>
            <option value="">All years</option>
            {years.map((year) => <option key={year} value={year}>{year}</option>)}
          </select>
          <select className="input input-auto" value={filters.quarter} onChange={update('quarter')}>
            <option value="">All quarters</option>
            {QUARTERS.map((quarter) => <option key={quarter} value={quarter}>{quarter} · {QUARTER_RANGES[quarter]}</option>)}
          </select>
          <select className="input input-auto" value={filters.status} onChange={update('status')}>
            <option value="">All statuses</option>
            {['Pending', 'In Progress', 'Completed', 'Cancelled'].map((status) => <option key={status} value={status}>{status}</option>)}
          </select>
          <select className="input input-auto" value={filters.vendorId} onChange={update('vendorId')}>
            <option value="">All vendors</option>
            {meta.vendors.map((vendor) => <option key={vendor.id} value={vendor.id}>{vendor.name}</option>)}
          </select>
          <select className="input input-auto" value={filters.city} onChange={update('city')}>
            <option value="">All cities</option>
            {meta.cities.map((city) => <option key={city} value={city}>{city}</option>)}
          </select>
          <select className="input input-auto" value={filters.department} onChange={update('department')}>
            <option value="">All departments</option>
            {(meta.departments || []).map((department) => <option key={department} value={department}>{department}</option>)}
          </select>
          <select className="input input-auto" value={filters.projectId} onChange={update('projectId')}>
            <option value="">All projects</option>
            {(meta.projects || []).map((project) => <option key={project.id} value={project.id}>{project.name || project.id}</option>)}
          </select>
          <select className="input input-auto" value={filters.category} onChange={update('category')}>
            <option value="">All categories</option>
            {(meta.categories || []).map((category) => <option key={category} value={category}>{category}</option>)}
          </select>
          <select className="input input-auto" value={filters.costType} onChange={update('costType')}>
            <option value="">All cost types</option>
            {(meta.costTypes || []).map((costType) => <option key={costType} value={costType}>{costType}</option>)}
          </select>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setFilters({ year: '', quarter: '', status: '', vendorId: '', city: '', department: '', projectId: '', category: '', costType: '' })}
          >
            Reset
          </button>
        </div>
      </Card>

      {error ? <div className="card p-5 text-[12.5px]" style={{ color: 'var(--red)' }}>{error}</div> : null}

      {!error && (data?.unclassifiedCount || 0) > 0 ? (
        <div
          className="mb-4 flex items-start gap-2 rounded-[10px] px-3 py-2.5 text-[12px]"
          style={{ background: 'var(--amber-soft)', color: 'var(--amber)' }}
        >
          <AlertTriangle size={14} className="mt-0.5 flex-none" />
          <div>
            <span className="font-semibold">{data.unclassifiedCount} record{data.unclassifiedCount === 1 ? '' : 's'} without a valid PO Date</span>{' '}
            are excluded from the quarterly and yearly figures because a period cannot be derived for them. Add or correct the PO Date in
            Assessment Records to include them.
          </div>
        </div>
      ) : null}

      {!error && !hasRecords && !loading ? (
        <Card>
          <EmptyState
            icon={CalendarRange}
            title="No assessments to analyse yet"
            description="Import an Excel register that includes a PO Date column, or add records manually. Analytics appear as soon as records exist."
          />
        </Card>
      ) : null}

      {hasRecords && !hasFiltered && !loading ? (
        <Card>
          <EmptyState
            icon={ClipboardList}
            title="No records match these filters"
            description={
              (data?.unclassifiedCount || 0) > 0
                ? 'Records without a readable PO Date cannot be placed in a quarter. Correct their PO Date in Assessment Records, or widen the filters.'
                : 'Widen the year, quarter, vendor, city or status filters to see assessments.'
            }
          />
        </Card>
      ) : null}

      {hasFiltered ? (
        <>
          <div className="analytics-kpis mb-4 grid gap-3 sm:grid-cols-3">
            <KpiCard label="Total Assessments" value={totals.total} tone="brand" icon={ClipboardList} foot={`${data.activeYear || 'All years'}${filters.quarter ? ` · ${filters.quarter}` : ''}`} />
            <KpiCard label="Completed" value={totals.completed} tone="green" icon={CheckCircle2} foot={totals.completionRate != null ? `${totals.completionRate}% completion` : '—'} />
            <KpiCard label="Pending" value={totals.pending} tone="amber" icon={Clock} foot={`${totals.inProgress} in progress`} />
          </div>

          <div className="analytics-chart-grid">
            <Card className="analytics-chart-card">
              <CardHeader title="Quarter Comparison" subtitle="Assessments per quarter for the selected filters" />
              <div className="h-[260px] p-3">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={quarterChart} barGap={4}>
                    <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
                    <XAxis dataKey="name" tick={{ fontSize: 11, fill: 'var(--text-3)' }} axisLine={false} tickLine={false} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: 'var(--text-3)' }} axisLine={false} tickLine={false} />
                    <Tooltip {...chartTooltip} />
                    <Legend wrapperStyle={{ fontSize: 11 }} />
                    <Bar dataKey="Total" name="Total" fill="var(--chart-1)" radius={[4, 4, 0, 0]} />
                    {hasStatusBreakdown ? <Bar dataKey="Pending" name="Pending" fill="var(--chart-8)" radius={[4, 4, 0, 0]} /> : null}
                    {hasCompleted ? <Bar dataKey="Completed" name="Completed" fill="var(--chart-4)" radius={[4, 4, 0, 0]} /> : null}
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Card>

            <Card className="analytics-chart-card">
              <CardHeader title="Year-over-Year" subtitle="Totals per PO Date financial year (year filter ignored here)" />
              <div className="h-[260px] p-3">
                {yearChart.length ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={yearChart}>
                      <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
                      <XAxis dataKey="name" tick={{ fontSize: 11, fill: 'var(--text-3)' }} axisLine={false} tickLine={false} />
                      <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: 'var(--text-3)' }} axisLine={false} tickLine={false} />
                      <Tooltip {...chartTooltip} />
                      <Legend wrapperStyle={{ fontSize: 11 }} />
                      <Bar dataKey="Total" fill="var(--chart-2)" radius={[4, 4, 0, 0]} />
                      {hasCompleted ? <Bar dataKey="Completed" fill="var(--chart-4)" radius={[4, 4, 0, 0]} /> : null}
                    </BarChart>
                  </ResponsiveContainer>
                ) : <div className="grid h-full place-items-center text-[12px] faint">No dated records</div>}
              </div>
            </Card>

            <Card className="analytics-chart-card">
              <CardHeader title="Assessments by PO Date Month" subtitle={`Monthly volume in ${data.activeYear ?? 'the selected year'}`} />
              <div className="h-[250px] p-3">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={data?.monthly || []}>
                    <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
                    <XAxis dataKey="name" tick={{ fontSize: 11, fill: 'var(--text-3)' }} axisLine={false} tickLine={false} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: 'var(--text-3)' }} axisLine={false} tickLine={false} />
                    <Tooltip {...chartTooltip} />
                    <Legend wrapperStyle={{ fontSize: 11 }} />
                    <Line type="monotone" dataKey="total" name="Assessed" stroke="var(--chart-1)" strokeWidth={2} dot={{ r: 2.5 }} />
                    {hasCompleted ? <Line type="monotone" dataKey="completed" name="Completed" stroke="var(--chart-4)" strokeWidth={2} dot={{ r: 2.5 }} /> : null}
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </Card>

            {hasStatusBreakdown ? (
            <Card className="analytics-chart-card">
              <CardHeader title="Status Distribution" subtitle="Across the current filters" />
              <div className="h-[250px] p-3">
                {statusChart.length ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie data={statusChart} dataKey="value" nameKey="name" innerRadius={52} outerRadius={86} paddingAngle={2}>
                        {statusChart.map((entry) => (
                          <Cell key={entry.name} fill={STATUS_COLORS[entry.name] || 'var(--chart-5)'} />
                        ))}
                      </Pie>
                      <Tooltip {...chartTooltip} />
                      <Legend wrapperStyle={{ fontSize: 11 }} />
                    </PieChart>
                  </ResponsiveContainer>
                ) : <div className="grid h-full place-items-center text-[12px] faint">No records</div>}
              </div>
            </Card>
            ) : null}
          </div>

          <div className="mt-4 grid gap-4 xl:grid-cols-3">
            {[
              { title: 'Vendor-wise Assessments', subtitle: 'By vendor on each record', rows: data.byVendor, icon: TrendingUp },
              { title: 'City-wise Assessments', subtitle: 'Vendor city on each record', rows: data.byCity, icon: MapPin },
              { title: 'Department-wise', subtitle: 'Department on each record', rows: data.byDepartment, icon: ClipboardList },
            ].map((panel) => (
              <Card key={panel.title}>
                <CardHeader title={panel.title} subtitle={panel.subtitle} />
                <div className="p-4 pt-2">
                  {panel.rows.length ? (
                    panel.rows.map((row, index) => {
                      const max = panel.rows[0].value || 1
                      return (
                        <div key={row.name} className="py-1.5">
                          <div className="flex items-center justify-between text-[12px]">
                            <span className="truncate">{row.name}</span>
                            <span className="mono text-[11.5px] faint">{row.value}</span>
                          </div>
                          <div className="mt-1 h-1.5 overflow-hidden rounded-full" style={{ background: 'var(--panel-2)' }}>
                            <div
                              className="h-full rounded-full"
                              style={{ width: `${(row.value / max) * 100}%`, background: CHART_COLORS[index % CHART_COLORS.length] }}
                            />
                          </div>
                        </div>
                      )
                    })
                  ) : <div className="py-6 text-center text-[12px] faint">No data</div>}
                </div>
              </Card>
            ))}
          </div>

          {financial?.hasFinancialData ? (
            <>
              <SectionTitle hint="Expenditure comes from the selected financial-year column; budget, savings and excess use their recorded fields">
                Financials · {filters.year || 'all years'}
              </SectionTitle>

              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                <KpiCard
                  label="Total Budget FY"
                  value={formatCurrency(financial.totals.budget, currency, true)}
                  tone="brand"
                  icon={Wallet}
                  foot={`Actual ${formatCurrency(financial.totals.costTotal, currency, true)} · Forecast ${formatCurrency(financial.totals.forecastTotal, currency, true)}`}
                />
                <KpiCard
                  label={`FY ${String(filters.year || data.activeYear || '').slice(-2)} actual spend`}
                  value={formatCurrency(annualSpendValue, currency, true)}
                  tone="green"
                  icon={TrendingUp}
                  foot={spendShare != null ? `${spendShare}% of budget` : 'No budget recorded'}
                />
                <KpiCard
                  label="Savings"
                  value={formatCurrency(financial.totals.savings, currency, true)}
                  tone="green"
                  icon={PiggyBank}
                  foot="As recorded in the register"
                />
                <KpiCard
                  label="Excess"
                  value={formatCurrency(financial.totals.excess, currency, true)}
                  tone="amber"
                  icon={Scale}
                  foot="As recorded in the register"
                />
              </div>

              <div className="mt-4 grid gap-4 xl:grid-cols-2">
                <Card>
                  <CardHeader title="Quarterly Cost Comparison" subtitle={`Actual and forecast costs for ${filters.year || 'the latest available period year'}`} />
                  <div className="h-[250px] p-3">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={financial.quarters}>
                        <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
                        <XAxis dataKey="name" tick={{ fontSize: 11, fill: 'var(--text-3)' }} axisLine={false} tickLine={false} />
                        <YAxis tick={{ fontSize: 11, fill: 'var(--text-3)' }} axisLine={false} tickLine={false} tickFormatter={(value) => formatCurrency(value, currency, true)} />
                        <Tooltip {...chartTooltip} formatter={(value) => formatCurrency(value, currency)} />
                        <Bar dataKey="cost" name="Actual" fill="var(--chart-1)" radius={[4, 4, 0, 0]} />
                        <Bar dataKey="forecast" name="Forecast" fill="var(--chart-4)" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </Card>

                <Card>
                  <CardHeader title="Budget vs Actual Spend" subtitle="Top departments by recorded budget" />
                  <div className="h-[250px] p-3">
                    {financial.byDepartment.length ? (
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={financial.byDepartment.slice(0, 6)} barGap={3}>
                          <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
                          <XAxis dataKey="name" tick={{ fontSize: 10.5, fill: 'var(--text-3)' }} axisLine={false} tickLine={false} interval={0} />
                          <YAxis tick={{ fontSize: 11, fill: 'var(--text-3)' }} axisLine={false} tickLine={false} tickFormatter={(value) => formatCurrency(value, currency, true)} />
                          <Tooltip {...chartTooltip} formatter={(value) => formatCurrency(value, currency)} />
                          <Legend wrapperStyle={{ fontSize: 11 }} />
                          <Bar dataKey="budget" name="Budget" fill="var(--chart-2)" radius={[4, 4, 0, 0]} />
                          <Bar dataKey="spend" name="Spend" fill="var(--chart-4)" radius={[4, 4, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    ) : <div className="grid h-full place-items-center text-[12px] faint">No department values</div>}
                  </div>
                </Card>
              </div>

              <div className="mt-4 grid gap-4 xl:grid-cols-2">
                {financialGroups.map((panel) => (
                  <Card key={panel.title}>
                    <CardHeader title={panel.title} />
                    <div className="table-scroll">
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th>Name</th>
                            <th className="text-right">Budget</th>
                            <th className="text-right">Spend</th>
                            <th className="text-right">Actual cost</th>
                            <th className="text-right">Savings</th>
                            <th className="text-right">Excess</th>
                          </tr>
                        </thead>
                        <tbody>
                          {panel.rows.length ? panel.rows.map((row) => (
                            <tr key={row.name}>
                              <td className="max-w-[200px] truncate">{row.name}</td>
                              <td className="mono text-right">{formatCurrency(row.budget, currency)}</td>
                              <td className="mono text-right">{formatCurrency(row.spend, currency)}</td>
                              <td className="mono text-right">{formatCurrency(row.cost, currency)}</td>
                              <td className="mono text-right">{formatCurrency(row.savings, currency)}</td>
                              <td className="mono text-right">{formatCurrency(row.excess, currency)}</td>
                            </tr>
                          )) : (
                            <tr><td colSpan={6} className="py-5 text-center text-[12px] faint">No values</td></tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  </Card>
                ))}
              </div>
            </>
          ) : (
            <Card className="mt-4">
              <CardHeader title="Financial Analytics" subtitle="Year-wise quarterly costs, budget and spend by department, vendor, project and category" />
              <div className="p-4 text-[12px] muted">
                No financial values are recorded for the selected filters yet. Add the selected FY column, year-wise quarterly columns, Total Budget FY, Savings or Excess
                through manual entry or an Excel import and the quarterly comparisons appear here.
              </div>
            </Card>
          )}
        </>
      ) : null}
    </div>
  )
}
