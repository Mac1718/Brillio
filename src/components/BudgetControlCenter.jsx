import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowRight, Banknote, Check, Lock, ShieldCheck, Sparkles, TrendingUp, Wallet, X,
} from 'lucide-react'
import { api } from '../lib/api'
import { formatCurrency } from '../lib/format'
import { useAuth } from '../auth/AuthContext'
import './budget-center.css'

const FY_LABEL = (y) => `FY ${y}-${String(y + 1).slice(-2)}`
const money = (value) => formatCurrency(Number(value) || 0, 'INR')
const plainAmount = (value) => {
  const n = Number(value)
  if (!Number.isFinite(n)) return '0'
  return new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(n)
}

function useReducedMotion() {
  const [reduced, setReduced] = useState(false)
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    const update = () => setReduced(mq.matches)
    update()
    mq.addEventListener?.('change', update)
    return () => mq.removeEventListener?.('change', update)
  }, [])
  return reduced
}

function useCountUp(value, duration = 950) {
  const target = Number(value) || 0
  const [display, setDisplay] = useState(target)
  const fromRef = useRef(target)
  const reduced = useReducedMotion()

  useEffect(() => {
    const from = fromRef.current
    if (reduced || from === target) {
      fromRef.current = target
      setDisplay(target)
      return undefined
    }
    let raf
    const start = performance.now()
    const tick = (now) => {
      const progress = Math.min(1, (now - start) / duration)
      const eased = 1 - Math.pow(1 - progress, 3)
      setDisplay(from + (target - from) * eased)
      if (progress < 1) raf = requestAnimationFrame(tick)
      else fromRef.current = target
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [target, duration, reduced])

  return display
}

const PARTICLES = [
  { left: '6%', top: '68%', delay: '0s', dur: '13s', dx: '28px' },
  { left: '14%', top: '40%', delay: '-3s', dur: '16s', dx: '-18px', tone: 'blue' },
  { left: '22%', top: '82%', delay: '-7s', dur: '12s', dx: '34px' },
  { left: '31%', top: '26%', delay: '-2s', dur: '15s', dx: '16px', tone: 'gold' },
  { left: '42%', top: '72%', delay: '-9s', dur: '17s', dx: '-26px' },
  { left: '52%', top: '18%', delay: '-5s', dur: '14s', dx: '22px', tone: 'blue' },
  { left: '61%', top: '88%', delay: '-1s', dur: '13s', dx: '-30px' },
  { left: '68%', top: '48%', delay: '-11s', dur: '18s', dx: '18px', tone: 'gold' },
  { left: '76%', top: '70%', delay: '-4s', dur: '12s', dx: '-16px' },
  { left: '84%', top: '34%', delay: '-8s', dur: '16s', dx: '26px', tone: 'blue' },
  { left: '90%', top: '78%', delay: '-6s', dur: '15s', dx: '-22px' },
  { left: '47%', top: '52%', delay: '-10s', dur: '19s', dx: '30px', tone: 'gold' },
]

function Ring({ summary }) {
  const initial = Number(summary?.initialAmount) || 0
  const allocated = Math.max(0, Number(summary?.totalExpenditure ?? summary?.totalAllocations) || 0)
  const available = Math.max(0, Number(summary?.availableBudget) || 0)
  const total = Math.max(initial, allocated + available, 1)
  const allocFraction = Math.min(1, allocated / total)
  const availFraction = Math.min(1 - allocFraction, available / total)
  const utilization = summary?.utilizationPercent
  const r = 86
  const c = 2 * Math.PI * r
  const allocLen = allocFraction * c
  const availLen = availFraction * c
  const pctDisplay = useCountUp(utilization ?? 0)

  return (
    <div className="abc-ring-wrap">
      <div className="abc-ring-halo" aria-hidden="true" />
      <svg className="abc-ring" viewBox="0 0 200 200" role="img" aria-label={`${utilization ?? 0}% of the annual budget is allocated`}>
        <defs>
          <linearGradient id="abcGradBlue" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#7aa2ff" />
            <stop offset="55%" stopColor="#2f6bff" />
            <stop offset="100%" stopColor="#1b3fbf" />
          </linearGradient>
          <linearGradient id="abcGradGreen" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#8af7b6" />
            <stop offset="55%" stopColor="#1fc876" />
            <stop offset="100%" stopColor="#0d9a56" />
          </linearGradient>
        </defs>

        <circle cx="100" cy="100" r={96} fill="none" strokeWidth="1" className="abc-ring-track-fine" />
        <circle cx="100" cy="100" r={r} fill="none" strokeWidth="13" className="abc-ring-track" />

        <circle
          cx="100" cy="100" r={r} fill="none" strokeWidth="13"
          className="abc-ring-seg alloc"
          strokeDasharray={`${allocLen} ${c - allocLen}`}
          strokeDashoffset="0"
        />
        <circle
          cx="100" cy="100" r={r} fill="none" strokeWidth="13"
          className="abc-ring-seg avail"
          strokeDasharray={`${availLen} ${c - availLen}`}
          strokeDashoffset={-allocLen}
        />

        <circle r="3.6" cx="100" cy={100 - r} className="abc-ring-flow" />
        <circle r="2.4" cx="100" cy={100 + r} className="abc-ring-flow green" />

        <circle cx="100" cy="100" r={70} fill="none" strokeWidth="1" className="abc-ring-track-fine" />
      </svg>

      <div className="abc-ring-center">
        <span className="abc-ring-label">Utilization</span>
        <span className="abc-ring-pct">{Math.round(pctDisplay)}<span style={{ fontSize: '0.5em', opacity: 0.6 }}>%</span></span>
        <span className="abc-ring-note">of the annual budget allocated</span>
        <span className="abc-ring-avail">Available {money(available)}</span>
      </div>

      <div className="abc-legend" style={{ position: 'absolute', bottom: '-4px', left: 0, right: 0 }}>
        <span className="abc-legend-item"><i className="abc-legend-dot" style={{ background: '#2f6bff' }} /> Allocated</span>
        <span className="abc-legend-item"><i className="abc-legend-dot" style={{ background: '#1fc876' }} /> Available</span>
      </div>
    </div>
  )
}

function Metric({ label, value, icon: Icon, color, soft, foot }) {
  const display = useCountUp(value)
  return (
    <div className="abc-metric" style={{ '--m-color': color, '--m-soft': soft }}>
      <div className="abc-metric-top">
        <span className="abc-metric-label">{label}</span>
        <span className="abc-metric-icon"><Icon size={14} strokeWidth={1.9} /></span>
      </div>
      <div className="abc-metric-value">{money(display)}</div>
      {foot ? <div className="abc-metric-foot">{foot}</div> : null}
    </div>
  )
}

function PercentMetric({ label, value, icon: Icon, color, soft, foot }) {
  const display = useCountUp(value)
  return (
    <div className="abc-metric" style={{ '--m-color': color, '--m-soft': soft }}>
      <div className="abc-metric-top">
        <span className="abc-metric-label">{label}</span>
        <span className="abc-metric-icon"><Icon size={14} strokeWidth={1.9} /></span>
      </div>
      <div className="abc-metric-value">{Math.round(display)}%</div>
      {foot ? <div className="abc-metric-foot">{foot}</div> : null}
    </div>
  )
}

export default function BudgetControlCenter({ notify, onChanged, refreshKey = 0 }) {
  const { user, isAdmin } = useAuth()
  const [years, setYears] = useState([])
  const [fy, setFy] = useState('')
  const [summary, setSummary] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [emailStatus, setEmailStatus] = useState(null)

  const [configureOpen, setConfigureOpen] = useState(false)
  const [operation, setOperation] = useState('configure')
  const [form, setForm] = useState({ amount: '', reason: '', reference: '', description: '' })
  const [authEmail, setAuthEmail] = useState(user?.email || '')
  const [authPassword, setAuthPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [success, setSuccess] = useState(false)
  const summaryRequestRef = useRef(0)

  const loadYears = useCallback(async () => {
    try {
      const data = await api.get('/budget/years')
      const items = data.items || []
      setYears(items)
      setFy((current) => {
        if (current) return current
        const desired = FY_LABEL(new Date().getFullYear())
        return items.includes(desired) ? desired : items[items.length - 1] || ''
      })
    } catch (err) {
      setError(err.message)
    }
  }, [])

  const loadSummary = useCallback(async (targetFy) => {
    const year = targetFy || fy
    if (!year) return
    const requestId = ++summaryRequestRef.current
    setLoading(true)
    setError('')
    try {
      const data = await api.get(`/budget/summary?financialYear=${encodeURIComponent(year)}`)
      if (requestId === summaryRequestRef.current) setSummary(data)
    } catch (err) {
      if (requestId === summaryRequestRef.current) setError(err.message)
    } finally {
      if (requestId === summaryRequestRef.current) setLoading(false)
    }
  }, [fy])

  useEffect(() => { loadYears() }, [loadYears])
  useEffect(() => { if (fy) loadSummary(fy) }, [fy, loadSummary, refreshKey])
  useEffect(() => {
    if (!configureOpen) return undefined
    document.body.classList.add('body-modal-open')
    return () => document.body.classList.remove('body-modal-open')
  }, [configureOpen])
  useEffect(() => {
    api.get('/budget/email-status')
      .then((data) => setEmailStatus(data))
      .catch(() => setEmailStatus(null))
  }, [])

  const openConfigure = () => {
    setOperation('configure')
    setConfigureOpen(true)
    setSuccess(false)
    setBusy(false)
    setForm({
      amount: summary?.configured ? String(summary.initialAmount) : '',
      reason: '',
      reference: '',
      description: '',
    })
    setAuthEmail(user?.email || '')
    setAuthPassword('')
  }

  const openFunds = (kind) => {
    setOperation(kind)
    setConfigureOpen(true)
    setSuccess(false)
    setBusy(false)
    setForm({ amount: '', reason: '', reference: '', description: '' })
    setAuthEmail(user?.email || '')
    setAuthPassword('')
  }

  const closeModal = () => {
    if (busy) return
    setConfigureOpen(false)
    setSuccess(false)
    setAuthPassword('')
  }

  const amountNumber = Number(String(form.amount).replace(/,/g, '')) || 0
  const preview = useMemo(() => {
    const available = Number(summary?.availableBudget) || 0
    const projected = operation === 'configure'
      ? amountNumber + (Number(summary?.additions) || 0) - (Number(summary?.deductions) || 0) - (Number(summary?.totalAllocations) || 0)
      : available + (operation === 'addition' ? amountNumber : -amountNumber)
    return { from: available, to: projected }
  }, [amountNumber, operation, summary])

  const submit = async () => {
    if (!authEmail || !authPassword) {
      notify?.('Enter your email and password')
      return
    }
    if (!form.amount) {
      notify?.('Enter the annual budget amount')
      return
    }
    setBusy(true)
    try {
      const endpoint = operation === 'configure'
        ? '/budget/configure'
        : operation === 'addition' ? '/budget/funds/add' : '/budget/funds/deduct'
      const data = await api.post(endpoint, {
        financialYear: fy,
        ...(operation === 'configure' ? { initialAmount: amountNumber } : { amount: amountNumber }),
        reason: form.reason,
        reference: form.reference,
        description: form.description,
        email: authEmail,
        password: authPassword,
      })
      setSummary(data.summary)
      setSuccess(true)
      setBusy(false)
      setAuthPassword('')
      onChanged?.()
      loadSummary(fy)
      setTimeout(() => { setConfigureOpen(false); setSuccess(false) }, 1400)
    } catch (err) {
      setBusy(false)
      notify?.(err.message)
    }
  }

  const initial = Number(summary?.initialAmount) || 0
  const allocated = Number(summary?.totalExpenditure ?? summary?.totalAllocations) || 0
  const available = Number(summary?.availableBudget) || 0
  const utilization = summary?.utilizationPercent ?? 0
  const inFlowBase = Math.max(initial, allocated + available, 1)
  const initialDisplay = useCountUp(initial)

  return (
    <section className="abc-shell fade-in" aria-label="Executive Annual Budget Control Center">
      <div className="abc-grid" aria-hidden="true" />
      <div className="abc-aurora" aria-hidden="true" />
      <div className="abc-particles" aria-hidden="true">
        {PARTICLES.map((p, i) => (
          <span
            key={i}
            className={`abc-particle ${p.tone || ''}`}
            style={{ left: p.left, top: p.top, animationDelay: p.delay, animationDuration: p.dur, '--dx': p.dx }}
          />
        ))}
      </div>

      <div className="abc-content">
        <div className="abc-head">
          <div>
            <span className="abc-eyebrow"><i className="abc-live-dot" /> Live financial position</span>
            <h2 className="abc-title">Executive Annual Budget Control Center</h2>
          </div>
          <div className="abc-toolbar">
            <label className="sr-only" htmlFor="abc-fy">Financial year</label>
            <select id="abc-fy" className="abc-fy-select" value={fy} onChange={(e) => setFy(e.target.value)}>
              {years.length ? years.map((y) => <option key={y} value={y}>{y}</option>) : <option value={fy}>{fy || 'FY'}</option>}
            </select>
            <button type="button" className="abc-chip" onClick={() => loadSummary(fy)} disabled={loading} title="Refresh figures">
              <TrendingUp size={13} className={loading ? 'abc-spin-slow' : ''} /> Refresh
            </button>
            {isAdmin ? (
              <>
                <button type="button" className="abc-btn abc-btn-ghost" onClick={() => openFunds('addition')}>Add Funds</button>
                <button type="button" className="abc-btn abc-btn-ghost" onClick={() => openFunds('deduction')}>Deduct Funds</button>
                <button type="button" className="abc-btn abc-btn-gold" onClick={openConfigure}>
                  <Lock size={13} /> {summary?.configured ? 'Edit Annual Budget' : 'Configure Budget'}
                </button>
              </>
            ) : null}
          </div>
        </div>

        {error ? <div className="mt-3 text-[12px]" style={{ color: 'var(--red)' }}>{error}</div> : null}

        <div className="abc-hero">
          <div className="abc-hero-copy">
            <div className="abc-hero-label">Total Annual Budget · {fy}</div>
            <div className="abc-hero-amount" title="Initial annual budget for this financial year">
              {money(initialDisplay).replace('₹', '₹ ')}
            </div>
            <div className="abc-hero-sub">
              <span className="abc-util-pill"><TrendingUp size={12} /> {utilization}% utilized</span>
              <span>Available <strong style={{ color: 'var(--text)' }}>{money(available)}</strong></span>
              <span className="faint">Expenditure {money(allocated)}</span>
            </div>
          </div>

          <div>
            <Ring summary={summary} />
          </div>
        </div>

        <div className="abc-metrics abc-metrics-four">
          <Metric label="Total Annual Budget" value={initial} icon={Wallet} color="#c9a227" soft="rgba(201,162,39,0.16)" foot={`Baseline for ${fy}`} />
          <Metric label="Available Budget" value={available} icon={Banknote} color="#14b866" soft="rgba(20,184,102,0.14)" foot="Remaining after allocations" />
          <Metric label="Total Expenditure" value={allocated} icon={TrendingUp} color="#2f6bff" soft="rgba(47,107,255,0.14)" foot={`${utilization}% of baseline`} />
          <PercentMetric label="Utilization" value={utilization} icon={Sparkles} color="#7c5cff" soft="rgba(124,92,255,0.14)" foot="Share of the baseline allocated" />
        </div>
        <div className="abc-hero-sub" aria-label="Annual budget adjustments">
          <span>Additional funds <strong style={{ color: 'var(--text)' }}>{money(summary?.additions)}</strong></span>
          <span>Manual deductions <strong style={{ color: 'var(--text)' }}>{money(summary?.deductions)}</strong></span>
          <span>FY expenditure <strong style={{ color: 'var(--text)' }}>{money(allocated)}</strong></span>
        </div>

        <div className="abc-compare">
          <div className="abc-compare-head">
            <span className="abc-compare-title">Allocation versus available · {fy}</span>
            <div className="abc-compare-legend">
              <span className="abc-legend-item"><i className="abc-legend-dot" style={{ background: '#2f6bff' }} /> Allocated</span>
              <span className="abc-legend-item"><i className="abc-legend-dot" style={{ background: '#1fc876' }} /> Available</span>
            </div>
          </div>
          <div className="abc-stack" role="img" aria-label={`Allocated ${money(allocated)}, available ${money(available)}`}>
            <span style={{ width: `${Math.min(100, (allocated / inFlowBase) * 100)}%`, background: 'linear-gradient(90deg, #2f6bff, #7aa2ff)' }} />
            <span style={{ width: `${Math.min(100, (available / inFlowBase) * 100)}%`, background: 'linear-gradient(90deg, #1fc876, #8af7b6)' }} />
          </div>
        </div>
      </div>

      {configureOpen ? createPortal((
        <div className="abc-overlay" role="dialog" aria-modal="true" aria-label={operation === 'configure' ? 'Configure annual budget' : operation === 'addition' ? 'Add funds' : 'Deduct funds'} onClick={(e) => { if (e.target === e.currentTarget) closeModal() }}>
          <div className="abc-modal abc-modal-narrow">
            {success ? (
              <div className="abc-success">
                <span className="abc-success-ring"><Check size={30} strokeWidth={3} /></span>
                <div className="abc-success-title">{operation === 'configure' ? 'Annual budget updated' : operation === 'addition' ? 'Funds added' : 'Funds deducted'}</div>
                <div className="abc-success-sub">The financial position and audit trail are updated.</div>
              </div>
            ) : (
              <>
                <div className="abc-modal-hero">
                  <span className="abc-modal-emblem"><Lock size={18} strokeWidth={2} /></span>
                  <div className="abc-modal-hero-text">
                    <div className="abc-modal-kicker">Protected financial control</div>
                    <div className="abc-modal-title">{operation === 'configure' ? (summary?.configured ? 'Edit Annual Budget' : 'Configure Annual Budget') : operation === 'addition' ? 'Add Funds' : 'Deduct Funds'}</div>
                    <div className="abc-modal-sub">{operation === 'configure' ? `Set the baseline allocation for ${fy}.` : `Record a ${operation === 'addition' ? 'fund addition' : 'fund deduction'} for ${fy}.`}</div>
                  </div>
                  <button type="button" className="abc-close" onClick={closeModal} aria-label="Close"><X size={15} /></button>
                </div>

                <div className="abc-modal-body">
                  <div className="abc-amount-block">
                    <label htmlFor="abc-amount">{operation === 'configure' ? 'Initial annual budget' : 'Amount'}</label>
                    <div className="abc-amount-field">
                      <span className="abc-amount-symbol">₹</span>
                      <input
                        id="abc-amount"
                        className="abc-amount-input"
                        inputMode="decimal"
                        placeholder="0"
                        value={form.amount ? plainAmount(form.amount) : ''}
                        disabled={busy}
                        onChange={(e) => {
                          const cleaned = e.target.value.replace(/[^\d.]/g, '').replace(/(\..*)\./g, '$1')
                          setForm((f) => ({ ...f, amount: cleaned }))
                        }}
                      />
                    </div>
                  </div>

                  <div className="abc-preview" aria-live="polite">
                    <div className="abc-preview-cell">
                      <div className="abc-preview-label">Current available</div>
                      <div className="abc-preview-value">{money(preview.from)}</div>
                    </div>
                    <ArrowRight size={16} className="abc-preview-arrow" />
                    <div className="abc-preview-cell">
                      <div className="abc-preview-label">Available after this change</div>
                      <div className="abc-preview-value" style={{ color: preview.to < 0 ? 'var(--abc-coral)' : '#c9a227' }}>{money(preview.to)}</div>
                    </div>
                  </div>

                  <div className="abc-form-grid">
                    <div className="abc-field">
                      <label htmlFor="abc-reason">Reason</label>
                      <input id="abc-reason" className="abc-input" value={form.reason} disabled={busy} placeholder="Annual plan approved" onChange={(e) => setForm((f) => ({ ...f, reason: e.target.value }))} />
                    </div>
                    <div className="abc-field">
                      <label htmlFor="abc-ref">Reference (optional)</label>
                      <input id="abc-ref" className="abc-input" value={form.reference} disabled={busy} onChange={(e) => setForm((f) => ({ ...f, reference: e.target.value }))} />
                    </div>
                  </div>
                  <div className="abc-field">
                    <label htmlFor="abc-desc">Description</label>
                    <input id="abc-desc" className="abc-input" value={form.description} disabled={busy} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} />
                  </div>

                  <div className="abc-security abc-security-tight">
                    <div className="abc-security-head">
                      <span className="abc-security-icon"><ShieldCheck size={15} strokeWidth={1.9} /></span>
                      <div>
                        <div className="abc-security-title">Confirm your password</div>
                        <div className="abc-security-note">Only administrators can change the annual budget.</div>
                        <div className="abc-security-note" style={{ marginTop: 3, color: emailStatus && !emailStatus.configured ? 'var(--abc-coral)' : 'var(--abc-emerald)' }}>
                          {emailStatus == null
                            ? 'Checking manager email notifications…'
                            : emailStatus.configured
                              ? `Email notifications are on for ${emailStatus.managerCount} manager${emailStatus.managerCount === 1 ? '' : 's'}.`
                              : 'Email notifications are off. Add SMTP settings to .env so managers get an email.'}
                        </div>
                      </div>
                    </div>
                    <div className="abc-form-grid">
                      <div className="abc-field" style={{ marginBottom: 0 }}>
                        <label htmlFor="abc-auth-email">Username / email</label>
                        <input id="abc-auth-email" className="abc-input" value={authEmail} disabled={busy} autoComplete="username" onChange={(e) => setAuthEmail(e.target.value)} />
                      </div>
                      <div className="abc-field" style={{ marginBottom: 0 }}>
                        <label htmlFor="abc-auth-password">Password</label>
                        <input id="abc-auth-password" type="password" className="abc-input" value={authPassword} disabled={busy} autoComplete="current-password" onChange={(e) => setAuthPassword(e.target.value)} />
                      </div>
                    </div>
                  </div>
                </div>

                <div className="abc-modal-foot abc-modal-foot-pad">
                  <button type="button" className="abc-btn abc-btn-ghost" onClick={closeModal} disabled={busy}>Cancel</button>
                  <button type="button" className="abc-btn abc-btn-gold abc-submit" data-busy={busy} onClick={submit}>
                    {busy ? <span className="abc-spinner" aria-hidden="true" /> : null}
                    {busy ? 'Verifying…' : operation === 'configure' ? 'Save budget' : operation === 'addition' ? 'Add funds' : 'Deduct funds'}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      ), document.body) : null}
    </section>
  )
}
