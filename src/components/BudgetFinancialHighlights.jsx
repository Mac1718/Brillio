import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowRightLeft, CircleDollarSign, IndianRupee, Pencil, Save, X } from 'lucide-react'
import { api } from '../lib/api'
import { formatCurrency } from '../lib/format'
import { useAuth } from '../auth/AuthContext'

const fyStart = (value) => Number(String(value || '').match(/FY\s*(\d{4})/)?.[1]) || null
const fyLabel = (year) => `FY ${year}-${String(year + 1).slice(-2)}`
const INR = (value) => formatCurrency(Number(value) || 0, 'INR')
const USD = (value) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }).format(Number(value) || 0)

function CircleMetric({ currency, label, value, percent, icon: Icon, tone }) {
  const progress = Math.max(0, Math.min(100, Number(percent) || 0))
  return (
    <div className={`budget-currency-card ${tone}`}>
      <div className="budget-currency-ring" style={{ '--budget-progress': `${progress}%` }}>
        <div className="budget-currency-core">
          <Icon size={17} aria-hidden="true" />
          <span className="budget-currency-code">{currency}</span>
        </div>
      </div>
      <div className="min-w-0">
        <div className="budget-currency-label">{label}</div>
        <div className="budget-currency-value">{value}</div>
        <div className="budget-currency-foot">Available budget · {Math.round(progress)}% allocated</div>
      </div>
    </div>
  )
}

export default function BudgetFinancialHighlights({ refreshKey = 0, notify }) {
  const { isAdmin } = useAuth()
  const [years, setYears] = useState([])
  const [fy, setFy] = useState('')
  const [summary, setSummary] = useState(null)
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
      const [budgetData, financialData] = await Promise.all([
        api.get(`/budget/summary?financialYear=${encodeURIComponent(targetFy)}`),
        year ? api.get(`/financial/summary?year=${year}`) : Promise.resolve(null),
      ])
      setSummary(budgetData)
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
  }, [])

  useEffect(() => { load(fy) }, [load, fy, refreshKey])

  const totalSpend = spend.capex + spend.opex
  const available = Number(summary?.availableBudget) || 0
  const progress = summary?.initialAmount > 0 ? (Number(summary.totalExpenditure ?? summary.totalAllocations) / Number(summary.initialAmount)) * 100 : 0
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
          <h2 className="text-[14px] font-semibold">Financial overview</h2>
          <p className="text-[11.5px] faint">Control Center available balance and saved Budget expenditure · {fy || 'Financial year'}</p>
        </div>
        <label className="flex items-center gap-2 text-[11px] faint">
          Financial year
          <select className="select w-auto" value={fy} onChange={(event) => setFy(event.target.value)}>
            {years.map((item) => <option key={item} value={item}>{item}</option>)}
            {!years.length && fy ? <option value={fy}>{fy}</option> : null}
          </select>
        </label>
      </div>

      {error ? <div className="text-[12px]" style={{ color: 'var(--red)' }}>{error}</div> : null}

      <div className="grid gap-3 lg:grid-cols-[minmax(0,1.2fr)_minmax(340px,0.8fr)]">
        <div className="budget-currency-grid">
          <CircleMetric currency="INR" label="Indian Rupees" value={INR(available)} percent={progress} icon={IndianRupee} tone="inr" />
          <CircleMetric currency="USD" label="US Dollars" value={USD(available / (rate || 82))} percent={progress} icon={CircleDollarSign} tone="usd" />
        </div>
        <div className="card budget-spend-card">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-[13px] font-semibold">CAPEX / OPEX expenditure</h3>
              <p className="mt-0.5 text-[11px] faint">Expenditure from the selected FY column</p>
            </div>
            <span className="rounded-full px-2 py-1 text-[10px] font-semibold" style={{ background: 'var(--surface-2)', color: 'var(--text-2)' }}>{fy}</span>
          </div>
          <div className="mt-3 space-y-2">
            <div className="budget-spend-row"><span><i className="budget-spend-dot capex" /> CAPEX</span><strong>{INR(spend.capex)}</strong><small>{percentages.capex == null ? '—' : `${percentages.capex.toFixed(1)}%`}</small></div>
            <div className="budget-spend-row"><span><i className="budget-spend-dot opex" /> OPEX</span><strong>{INR(spend.opex)}</strong><small>{percentages.opex == null ? '—' : `${percentages.opex.toFixed(1)}%`}</small></div>
            <div className="budget-spend-total"><span>Combined expenditure</span><strong>{INR(totalSpend)}</strong></div>
          </div>
          <div className="budget-spend-bar" aria-label={`CAPEX ${percentages.capex?.toFixed(1) || 0} percent, OPEX ${percentages.opex?.toFixed(1) || 0} percent`}>
            <span style={{ width: `${percentages.capex || 0}%` }} />
            <span style={{ width: `${percentages.opex || 0}%` }} />
          </div>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        {[
          ['Total Budget', financialTotals.budget],
          ['Total Spend', financialTotals.spend],
        ].map(([label, value]) => (
          <div key={label} className="card px-4 py-3">
            <div className="text-[11.5px] font-medium uppercase tracking-[0.05em] faint">{label}</div>
            <div className="mono mt-1 text-[19px] font-semibold tracking-[-0.02em]">{INR(value)}</div>
            <div className="text-[11px] faint">Selected financial year · {fy || '—'}</div>
          </div>
        ))}
      </div>

      <div className="budget-rate-row">
        <div className="flex min-w-0 items-center gap-2">
          <ArrowRightLeft size={14} />
          <span>Exchange rate</span>
          {editingRate ? (
            <input aria-label="INR per USD exchange rate" className="input w-28" type="number" min="0.01" step="0.01" value={rateDraft} onChange={(event) => setRateDraft(event.target.value)} />
          ) : <strong>1 USD = ₹{rate}</strong>}
          <span className="hidden sm:inline faint">USD value uses available INR ÷ rate.</span>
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
