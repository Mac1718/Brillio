import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import { api } from '../lib/api'

const EMPTY = {
  assetId: '',
  serial: '',
  name: '',
  category: '',
  department: '',
  vendorName: '',
  projectId: '',
  projectName: '',
  memo: '',
  costType: 'CAPEX',
  poDate: '',
  totalBudgetFy: '',
  spendFy: '',
  savings: '',
  excess: '',
  po: '',
  pr: '',
  prDate: '',
  remarks: '',
  employeeGl: '',
  bau: '',
  assessmentStatus: 'Pending',
}

const TEXT_FIELDS = [
  ['assetId', 'Asset ID'],
  ['serial', 'Serial Number'],
  ['name', 'Asset Name'],
  ['category', 'Category'],
  ['department', 'Department'],
  ['vendorName', 'Vendor Name'],
  ['projectId', 'Project ID'],
  ['projectName', 'Project Name'],
  ['memo', 'Memo header/Description'],
  ['employeeGl', 'Employee ID/GL'],
]

const MONEY_FIELDS = [
  ['totalBudgetFy', 'Total Budget FY'],
  ['spendFy', 'Spend FY'],
  ['savings', 'Savings'],
  ['excess', 'Excess'],
]

const dateValue = (value) => (value ? String(value).slice(0, 10) : '')

/**
 * Create/edit form shared by Financial Records and the CAPEX/OPEX modules, so
 * a record is validated and saved through exactly one path. Custom columns are
 * rendered from their metadata and submitted under `custom`.
 */
export default function RecordForm({ open, mode = 'create', record, columns = [], onClose, onSaved, notify }) {
  const [form, setForm] = useState(EMPTY)
  const [custom, setCustom] = useState({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) return
    setError('')
    if (mode === 'edit' && record) {
      const next = { ...EMPTY }
      Object.keys(EMPTY).forEach((key) => {
        const value = record[key]
        next[key] = value == null ? '' : key === 'poDate' || key === 'prDate' ? dateValue(value) : String(value)
      })
      setForm(next)
      setCustom({ ...(record.custom || {}) })
    } else {
      setForm({ ...EMPTY })
      setCustom({})
    }
  }, [open, mode, record])

  if (!open) return null

  const set = (key) => (event) => setForm((prev) => ({ ...prev, [key]: event.target.value }))
  const setCustomValue = (key) => (event) => setCustom((prev) => ({ ...prev, [key]: event.target.value }))

  const submit = async (event) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const payload = { ...form, custom }
      Object.entries(payload).forEach(([key, value]) => {
        if (key !== 'custom' && value === '') payload[key] = null
      })
      if (mode === 'edit' && record) {
        const data = await api.patch(`/assessments/${record.id}`, payload)
        notify?.('Record updated')
        onSaved?.(data.item)
      } else {
        const data = await api.post('/assessments', payload)
        notify?.('Record created')
        onSaved?.(data.item)
      }
      onClose?.()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-label={mode === 'edit' ? 'Edit record' : 'Add record'}>
      <div className="modal modal-lg">
        <div className="modal-head">
          <div>
            <h2 className="card-title">{mode === 'edit' ? 'Edit financial record' : 'Add financial record'}</h2>
            <p className="card-subtitle">PO Date decides the financial year and quarter. Cost Type separates CAPEX from OPEX.</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><X size={16} /></button>
        </div>
        <form onSubmit={submit}>
          <div className="modal-body">
            {error ? <div className="mb-3 rounded-[8px] px-3 py-2 text-[12px]" style={{ background: 'var(--red-soft)', color: 'var(--red)' }}>{error}</div> : null}

            <div className="form-section-title">Identity</div>
            <div className="form-grid">
              {TEXT_FIELDS.map(([key, label]) => (
                <label key={key} className="field">
                  <span className="field-label">{label}</span>
                  <input className="input" value={form[key]} onChange={set(key)} maxLength={200} />
                </label>
              ))}
            </div>

            <div className="form-section-title">Financials</div>
            <div className="form-grid">
              <label className="field">
                <span className="field-label">Cost Type</span>
                <select className="input" value={form.costType} onChange={set('costType')}>
                  <option value="CAPEX">CAPEX</option>
                  <option value="OPEX">OPEX</option>
                  <option value="">Unclassified</option>
                </select>
              </label>
              <label className="field">
                <span className="field-label">PO Date</span>
                <input type="date" className="input" value={form.poDate} onChange={set('poDate')} required />
              </label>
              <label className="field">
                <span className="field-label">PO</span>
                <input className="input" value={form.po} onChange={set('po')} />
              </label>
              <label className="field">
                <span className="field-label">PR</span>
                <input className="input" value={form.pr} onChange={set('pr')} />
              </label>
              <label className="field">
                <span className="field-label">PR Date</span>
                <input type="date" className="input" value={form.prDate} onChange={set('prDate')} />
              </label>
              <label className="field">
                <span className="field-label">Assessment Status</span>
                <select className="input" value={form.assessmentStatus} onChange={set('assessmentStatus')}>
                  {['Pending', 'In Progress', 'Completed', 'Cancelled'].map((status) => <option key={status} value={status}>{status}</option>)}
                </select>
              </label>
              {MONEY_FIELDS.map(([key, label]) => (
                <label key={key} className="field">
                  <span className="field-label">{label}</span>
                  <input type="number" step="0.01" inputMode="decimal" className="input" value={form[key]} onChange={set(key)} />
                </label>
              ))}
              <label className="field">
                <span className="field-label">BAU</span>
                <input className="input" value={form.bau} onChange={set('bau')} />
              </label>
            </div>

            <label className="field mt-3">
              <span className="field-label">Remarks</span>
              <textarea className="textarea" rows={2} value={form.remarks} onChange={set('remarks')} />
            </label>

            {columns.length ? (
              <>
                <div className="form-section-title">Custom fields</div>
                <div className="form-grid">
                  {columns.map((column) => (
                    <label key={column.id} className="field">
                      <span className="field-label">
                        {column.label}{column.required ? <span style={{ color: 'var(--red)' }}> *</span> : null}
                      </span>
                      {column.type === 'dropdown' ? (
                        <select className="input" value={custom[column.key] ?? ''} onChange={setCustomValue(column.key)} required={column.required}>
                          <option value="">—</option>
                          {column.options.map((option) => <option key={option} value={option}>{option}</option>)}
                        </select>
                      ) : column.type === 'boolean' ? (
                        <select className="input" value={custom[column.key] ?? ''} onChange={setCustomValue(column.key)} required={column.required}>
                          <option value="">—</option>
                          <option value="1">Yes</option>
                          <option value="0">No</option>
                        </select>
                      ) : column.type === 'multiline' ? (
                        <textarea
                          className="textarea"
                          rows={3}
                          value={custom[column.key] ?? ''}
                          onChange={setCustomValue(column.key)}
                          required={column.required}
                        />
                      ) : (
                        <input
                          className="input"
                          type={column.type === 'date' ? 'date' : ['number', 'currency', 'percentage'].includes(column.type) ? 'number' : 'text'}
                          step={column.type === 'currency' ? '0.01' : undefined}
                          value={custom[column.key] ?? ''}
                          onChange={setCustomValue(column.key)}
                          required={column.required}
                        />
                      )}
                    </label>
                  ))}
                </div>
              </>
            ) : null}
          </div>
          <div className="modal-actions">
            <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
            <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : mode === 'edit' ? 'Save changes' : 'Create record'}</button>
          </div>
        </form>
      </div>
    </div>
  )
}
