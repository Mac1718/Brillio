import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowRightLeft, CircleDollarSign, IndianRupee, Pencil, Save, X, Wallet, TrendingUp } from 'lucide-react'
import { api } from '../lib/api'
import { formatCurrency } from '../lib/format'
import { useAuth } from '../auth/AuthContext'

const fyStart = (value) => Number(String(value || '').match(/FY\s*(\d{4})/)?.[1]) || null
const fyLabel = (year) => `FY ${year}-${String(year + 1).slice(-2)}`
const INR = (value) => formatCurrency(Number(value) || 0, 'INR')
const USD = (value) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }).format(Number(value) || 0)

function CircleMetric({ currency, label, value, allocated, available, percent, icon: Icon, tone, rateNote }) {
  const progress = Math.max(0, Math.min(100, Number(percent) || 0))
  return (
    <div className={`budget-currency-card ${tone}`}>
      <div className="budget-currency-ring" style={{ '--budget-progress': `${progress}%` }} aria-label={`${currency}: ${Math.round(progress)} percent allocated`}>
        <div className="budget-currency-core">
          <Icon size={17} aria-hidden="true" />
          <span className="budget-currency-code">{currency}</span>
        </div>
      </div>
      <div className="min-w-0">
        <div className="budget-currency-label">{label}</div>
        <div className="budget-currency-value">{value}</div>
        <div className="budget-currency-facts"><span>Allocated <b>{allocated}</b></span><span>Available <b>{available}</b></span></div>
        <div className="budget-currency-foot">{Math.round(progress)}% allocated{rateNote ? ` · ${rateNote}` : ''}</div>
      </div>
    </div>
  )
}

function TypeOverview({ type, summary, rate, fy }) {
  const annualBudget = Number(summary?.initialAmount) || 0
  const allocated = Number(summary?.totalExpenditure ?? summary?.totalAllocations) || 0
  const available = Number(summary?.availableBudget) || 0
  const utilization = Math.max(0, Math.min(100, Number(summary?.utilizationPercent) || 0))
  const label = type === 'CAPEX' ? 'CAPEX Financial Overview' : 'OPEX Financial Overview'
  return (
    <section className={`budget-type-overview budget-type-${type.toLowerCase()}`} aria-label={label}>
      <div className="budget-type-heading">
        <div><span className="budget-overview-kicker">{type} · independent position</span><h3>{label}</h3><p>{fy} · Annual budget, allocation and remaining balance</p></div>
        <span className="budget-type-badge">{type}</span>
      </div>
      <div className="budget-type-grid">
        <div className="budget-currency-grid">
          <CircleMetric currency="INR" label="Indian Rupees" value={INR(annualBudget)} allocated={INR(allocated)} available={INR(available)} percent={utilization} icon={IndianRupee} tone="inr" />
          <CircleMetric currency="USD" label="US Dollars" value={USD(annualBudget / (rate || 82))} allocated={USD(allocated / (rate || 82))} available={USD(available / (rate || 82))} percent={utilization} icon={CircleDollarSign} tone="usd" rateNote={`1 USD = ₹${rate}`} />
        </div>
        <div className="budget-type-kpis">
          <div className="card budget-kpi-card budget"><span>Annual budget</span><strong>{INR(annualBudget)}</strong><small>{fy}</small></div>
          <div className="card budget-kpi-card spend"><span>Total spend / allocated</span><strong>{INR(allocated)}</strong><small>{utilization.toFixed(1)}% utilized</small></div>
          <div className="card budget-kpi-card available"><span>Available budget</span><strong>{INR(available)}</strong><small>Remaining balance</small></div>
          <div className="card budget-kpi-card utilization"><span>Utilization</span><strong>{utilization.toFixed(1)}%</strong><small>Allocated against annual budget</small></div>
        </div>
      </div>
      <div className="budget-type-expenditure">
        <div><span>Expenditure</span><strong>{INR(allocated)}</strong><small>Selected financial year</small></div>
        <div><span>Allocated amount</span><strong>{INR(allocated)}</strong><small>Imported FY allocation</small></div>
        <div><span>Remaining amount</span><strong>{INR(available)}</strong><small>Annual budget less allocation</small></div>
      </div>
    </section>
  )
}

export default function BudgetFinancialHighlights({ refreshKey = 0, notify, costType = null }) {
  const { isAdmin } = useAuth()
  const [years, setYears] = useState([])
  const [fy, setFy] = useState('')
  const [summary, setSummary] = useState(null)
  const [typeSummaries, setTypeSummaries] = useState({ CAPEX: null, OPEX: null })
  const [spend, setSpend] = useState({ capex: 0, opex: 0 })
  const [financialTotals, setFinancialTotals] = useState({ budget: 0, spend: 0 })
  const [rate, setRate] = useState(82)
  const [rateUpdatedAt, setRateUpdatedAt] = useState(null)
  const [editingRate, setEditingRate] = useState(false)
  const [rateDraft, setRateDraft] = useState('82')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(async (selectedFy = '') => {
    try {
      setError('')
      const [yearData, rateData] = await Promise.all([
        api.get('/budget/years'),
        api.get('/budget/exchange-rate'),
      ])
      const availableYears = yearData.items || []
      const targetFy = selectedFy || availableYears.find((item) => item === fyLabel(new Date().getFullYear())) || availableYears.at(-1) || fyLabel(new Date().getFullYear())
      setYears(availableYears.includes(targetFy) ? availableYears : [...availableYears, targetFy].sort())
      setFy(targetFy)
      setRate(Number(rateData.rate) || 82)
      setRateDraft(String(Number(rateData.rate) || 82))
      setRateUpdatedAt(rateData.updatedAt || null)

      const year = fyStart(targetFy)
      const typeRequests = costType
        ? [api.get(`/budget/summary?financialYear=${encodeURIComponent(targetFy)}&costType=${costType}`)]
        : [
            api.get(`/budget/summary?financialYear=${encodeURIComponent(targetFy)}&costType=CAPEX`),
            api.get(`/budget/summary?financialYear=${encodeURIComponent(targetFy)}&costType=OPEX`),
          ]
      const [budgetData, ...typeData] = await Promise.all([
        api.get(`/budget/summary?financialYear=${encodeURIComponent(targetFy)}`),
        ...typeRequests,
        year ? api.get(`/financial/summary?year=${year}`) : Promise.resolve(null),
      ])
      setSummary(budgetData)
      const financialData = typeData.pop()
      const capexData = costType === 'CAPEX' ? typeData[0] : typeData[0]
      const opexData = costType === 'OPEX' ? typeData[0] : typeData[1]
      setTypeSummaries({ CAPEX: capexData || null, OPEX: opexData || null })
      const buckets = financialData?.byType || []
      setSpend({
        capex: Number(buckets.find((item) => item.name === 'CAPEX')?.spend) || 0,
        opex: Number(buckets.find((item) => item.name === 'OPEX')?.spend) || 0,
      })
      setFinancialTotals({
        budget: Number(financialData?.totals?.budget) || 0,
        spend: Number(financialData?.totals?.spend) || 0,
      })
    } catch (err) {
      setError(err.message)
    }
  }, [costType])

  useEffect(() => { load(fy) }, [load, fy, refreshKey])

  const totalSpend = spend.capex + spend.opex
  const available = Number(summary?.availableBudget) || 0
  const allocated = Number(summary?.totalExpenditure ?? summary?.totalAllocations) || 0
  const annualBudget = Number(summary?.initialAmount) || Number(financialTotals.budget) || 0
  const progress = annualBudget > 0 ? (allocated / annualBudget) * 100 : 0
  const percentages = useMemo(() => ({
    capex: totalSpend > 0 ? spend.capex / totalSpend * 100 : null,
    opex: totalSpend > 0 ? spend.opex / totalSpend * 100 : null,
  }), [spend, totalSpend])

  const saveRate = async () => {
    const value = Number(String(rateDraft).replace(/,/g, ''))
    if (!Number.isFinite(value) || value <= 0) {
      notify?.('Enter a valid exchange rate greater than zero')
      return
    }
    setBusy(true)
    try {
      const data = await api.put('/budget/exchange-rate', { rate: value })
      setRate(data.rate)
      setRateDraft(String(data.rate))
      setRateUpdatedAt(data.updatedAt)
      setEditingRate(false)
      notify?.(`USD exchange rate updated to ₹${data.rate}`)
    } catch (err) {
      notify?.(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="mb-4 space-y-3" aria-label="Budget financial overview">
      <div className="budget-highlight-head">
        <div>
          <div className="budget-overview-kicker">Budget intelligence <span className="budget-live-pill">Live</span></div>
          <h2 className="budget-overview-title">Financial overview</h2>
          <p className="budget-overview-subtitle">Annual position, utilization and expenditure mix · {fy || 'Financial year'}</p>
        </div>
        <label className="budget-fy-control">
          <span>Reporting period</span>
          Financial year
          <select className="select w-auto" value={fy} onChange={(event) => setFy(event.target.value)}>
            {years.map((item) => <option key={item} value={item}>{item}</option>)}
            {!years.length && fy ? <option value={fy}>{fy}</option> : null}
          </select>
        </label>
      </div>

      {error ? <div className="text-[12px]" style={{ color: 'var(--red)' }}>{error}</div> : null}

      <div className="budget-type-overviews">
        {(costType ? [costType] : ['CAPEX', 'OPEX']).map((type) => (
          <TypeOverview key={type} type={type} summary={typeSummaries[type]} rate={rate} fy={fy} />
        ))}
      </div>

      {!costType ? <div className="budget-overview-grid budget-combined-overview">
        <div className="budget-currency-grid">
          <CircleMetric currency="INR" label="Indian Rupees" value={INR(annualBudget)} allocated={INR(allocated)} available={INR(available)} percent={progress} icon={IndianRupee} tone="inr" />
          <CircleMetric currency="USD" label="US Dollars" value={USD(annualBudget / (rate || 82))} allocated={USD(allocated / (rate || 82))} available={USD(available / (rate || 82))} percent={progress} icon={CircleDollarSign} tone="usd" rateNote={`1 USD = ₹${rate}`} />
        </div>
        <div className="card budget-spend-card">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-[13px] font-semibold">CAPEX / OPEX expenditure</h3>
              <p className="mt-0.5 text-[11px] faint">Expenditure from the selected FY column</p>
            </div>
            <span className="rounded-full px-2 py-1 text-[10px] font-semibold" style={{ background: 'var(--surface-2)', color: 'var(--text-2)' }}>{fy}</span>
          </div>
          <div className="budget-spend-summary">
            <div className="budget-spend-row"><span><i className="budget-spend-dot capex" /> CAPEX</span><strong>{INR(spend.capex)}</strong><small>{percentages.capex == null ? '—' : `${percentages.capex.toFixed(1)}%`}</small></div>
            <div className="budget-spend-row"><span><i className="budget-spend-dot opex" /> OPEX</span><strong>{INR(spend.opex)}</strong><small>{percentages.opex == null ? '—' : `${percentages.opex.toFixed(1)}%`}</small></div>
            <div className="budget-spend-total"><span>Combined expenditure</span><strong>{INR(totalSpend)}</strong></div>
          </div>
          <div className="budget-spend-bar" aria-label={`CAPEX ${percentages.capex?.toFixed(1) || 0} percent, OPEX ${percentages.opex?.toFixed(1) || 0} percent`}>
            <span style={{ width: `${percentages.capex || 0}%` }} />
            <span style={{ width: `${percentages.opex || 0}%` }} />
          </div>
        </div>
      </div> : null}

      {!costType ? <div className="budget-kpi-grid">
        {[
          ['Total Budget', annualBudget, 'Annual control baseline', Wallet, 'budget'],
          ['Total Spend', allocated, `${progress.toFixed(1)}% of annual budget`, TrendingUp, 'spend'],
        ].map(([label, value, foot, Icon, kind]) => (
          <div key={label} className={`card budget-kpi-card ${kind}`}>
            <div className="budget-kpi-label"><span>{label}</span><Icon size={16} aria-hidden="true" /></div>
            <div className="budget-kpi-value">{INR(value)}</div>
            <div className="budget-kpi-foot">{foot} · {fy || '—'}</div>
          </div>
        ))}
      </div> : null}

      <div className="budget-rate-row">
        <div className="flex min-w-0 items-center gap-2">
          <span className="budget-rate-icon"><ArrowRightLeft size={15} /></span>
          <span className="budget-rate-label">Exchange rate</span>
          {editingRate ? (
            <input aria-label="INR per USD exchange rate" className="input w-28" type="number" min="0.01" step="0.01" value={rateDraft} onChange={(event) => setRateDraft(event.target.value)} />
          ) : <strong>1 USD = ₹{rate}</strong>}
          <span className="hidden sm:inline faint">USD values use annual INR ÷ rate.</span>
        </div>
        {isAdmin ? editingRate ? (
          <div className="flex gap-1.5">
            <button type="button" className="btn btn-sm btn-primary" onClick={saveRate} disabled={busy}><Save size={12} /> Save rate</button>
            <button type="button" className="btn btn-sm" onClick={() => { setEditingRate(false); setRateDraft(String(rate)) }} disabled={busy}><X size={12} /> Cancel</button>
          </div>
        ) : (
          <button type="button" className="btn btn-sm" onClick={() => setEditingRate(true)}><Pencil size={12} /> Edit rate</button>
        ) : null}
        {rateUpdatedAt ? <span className="budget-rate-updated">Updated {new Date(rateUpdatedAt).toLocaleDateString()}</span> : null}
      </div>
    </section>
  )
}
