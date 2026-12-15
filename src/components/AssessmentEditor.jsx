import { useCallback, useEffect, useMemo, useState } from 'react'
import { X } from 'lucide-react'
import { api } from '../lib/api'
import { formatCurrency } from '../lib/format'
import { BUDGET_QUARTER_COLUMNS } from '../lib/budgetSheetColumns'
import LocationAutocomplete from './LocationAutocomplete'

/**
 * Budget edit form.
 *
 * The Budget register is the Asset Inventory Excel structure, so this form is
 * limited to those 21 standard fields. Asset, assignment, warranty, software
 * and user fields belong to other modules and are intentionally absent: the
 * PATCH endpoint keeps any field the request omits, so leaving them out can
 * never overwrite another module's data.
 */
const SELECTS = {
  costType: ['', 'CAPEX', 'OPEX'],
}

const SECTIONS = [
  {
    title: 'Project details',
    fields: [
      ['department', 'Department', 'text'],
      ['costType', 'Cost Type', 'select'],
      ['projectId', 'Project ID', 'text'],
      ['projectName', 'Project Name', 'text'],
      ['employeeGl', 'Employee ID / GL', 'text'],
      ['category', 'Category', 'text'],
      ['memo', 'Memo Header', 'text'],
      ['description', 'Description', 'text'],
      ['bau', 'BAU', 'text'],
      ['vendorName', 'Vendor Name', 'text'],
      ['location', 'Location', 'text'],
      ['remarks', 'Remarks', 'text'],
    ],
  },
  {
    title: 'Financials (₹)',
    fields: [
      ['totalBudgetFy', 'Total Budget FY', 'currency'],
      ['spendFy', 'Spend FY', 'currency'],
      ['savings', 'Savings', 'currency'],
      ['excess', 'Excess', 'currency'],
    ],
  },
  {
    title: 'Purchase references',
    fields: [
      ['po', 'PO', 'text'],
      ['poDate', 'PO Date', 'date'],
      ['pr', 'PR', 'text'],
      ['prDate', 'PR Date', 'date'],
    ],
  },
]

const ALL_KEYS = SECTIONS.flatMap((section) => section.fields.map(([key]) => key))
const DATE_KEYS = new Set(SECTIONS.flatMap((section) => section.fields.filter(([, , type]) => type === 'date').map(([key]) => key)))
const STANDARD_LABELS = new Set(SECTIONS.flatMap((section) => section.fields.map(([, label]) => label.toLowerCase())))

const emptyForm = () => Object.fromEntries(ALL_KEYS.map((key) => [key, '']))

/** The stored amount of one approved quarterly column, or ''. */
const quarterValue = (periods, column) => {
  const found = (periods || []).find(
    (period) =>
      period.kind === 'quarter' &&
      Number(period.year) === column.year &&
      String(period.quarter).toUpperCase() === column.quarter &&
      period.valueType === column.valueType,
  )
  return found?.amount == null ? '' : found.amount
}

/** Sets one approved quarter without touching any other year or quarter. */
const withQuarter = (periods, column, value) => {
  const key = `${column.year}|${column.quarter}|${column.valueType}`
  const same = (period) => `${Number(period.year)}|${String(period.quarter).toUpperCase()}|${period.valueType}` === key
  const rest = (periods || []).filter((period) => !same(period))
  if (value === '' || value == null) return rest
  return [
    ...rest,
    { kind: 'quarter', year: column.year, quarter: column.quarter, valueType: column.valueType, amount: value },
  ]
}

function formFrom(record) {
  const form = emptyForm()
  for (const key of ALL_KEYS) {
    const value = record[key]
    form[key] = value == null ? '' : DATE_KEYS.has(key) ? String(value).slice(0, 10) : String(value)
  }
  return form
}

/**
 * Full edit form for one Budget record. Loads the stored row (so an Excel
 * import is corrected in place, without re-uploading the workbook), validates
 * through the same PATCH endpoint the register uses and reloads the table.
 */
export default function AssessmentEditor({ recordId = null, record: provided = null, columns = [], notify, onClose, onSaved }) {
  const isCreate = !recordId && !provided
  const [record, setRecord] = useState(provided)
  const [form, setForm] = useState(() => (provided ? formFrom(provided) : emptyForm()))
  const [custom, setCustom] = useState(() => ({ ...(provided?.custom || {}) }))
  const [periods, setPeriods] = useState(() => [...(provided?.periods || [])])
  const [loading, setLoading] = useState(!provided && Boolean(recordId))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const customColumns = useMemo(
    () => columns.filter((column) => !STANDARD_LABELS.has(String(column.label || '').trim().toLowerCase())),
    [columns],
  )

  const load = useCallback(async () => {
    if (provided || !recordId) return
    setLoading(true)
    try {
      const data = await api.get(`/assessments/${recordId}`)
      setRecord(data.item)
      setForm(formFrom(data.item))
      setCustom({ ...(data.item.custom || {}) })
      setPeriods([...(data.item.periods || [])])
      setError('')
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }, [provided, recordId])

  useEffect(() => {
    load()
  }, [load])

  const set = (key) => (event) => setForm((prev) => ({ ...prev, [key]: event.target.value }))
  const setCustomValue = (key) => (event) => setCustom((prev) => ({ ...prev, [key]: event.target.value }))

  const submit = async (event) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      // Only the Budget keys are sent, so unrelated module columns keep their
      // stored values. A blank optional field is sent as null to clear it.
      const payload = { ...form, custom }
      for (const key of Object.keys(payload)) {
        if (key !== 'custom' && payload[key] === '') payload[key] = null
      }
      // Quarter values are sent as the complete year-wise list, so an edit to
      // one quarter can never discard another year's values.
      payload.periods = periods
      if (isCreate) {
        await api.post('/assessments', payload)
        notify?.('Budget record created')
      } else {
        await api.patch(`/assessments/${recordId}`, payload)
        notify?.('Record updated')
      }
      onSaved?.()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Edit budget record">
      <div className="modal modal-lg">
        <div className="modal-head">
          <div>
            <h2 className="card-title">{isCreate ? 'Add budget record' : 'Edit record'}</h2>
            <p className="card-subtitle">
              {isCreate
                ? 'A new record is written to the database and appears in the register, dashboard and future Excel exports.'
                : 'Budget fields only. Changes are saved to the database and appear in the register and future Excel exports.'}
            </p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><X size={16} /></button>
        </div>

        {loading ? (
          <div className="modal-body text-[12.5px] faint">Loading record…</div>
        ) : (
          <form onSubmit={submit} noValidate>
            <div className="modal-body">
              {error ? (
                <div className="mb-3 rounded-[8px] px-3 py-2 text-[12px]" style={{ background: 'var(--red-soft)', color: 'var(--red)' }} role="alert">
                  {error}
                </div>
              ) : null}

              {SECTIONS.map((section) => (
                <div key={section.title}>
                  <div className="form-section-title">{section.title}</div>
                  <div className="form-grid">
                    {section.fields.map(([key, label, type]) => (
                      <label key={key} className="field">
                        <span className="field-label">{label}</span>
                        {type === 'select' ? (
                          <select className="input" value={form[key]} onChange={set(key)}>
                            {SELECTS[key].map((option) => (
                              <option key={option || 'none'} value={option}>{option || '—'}</option>
                            ))}
                          </select>
                        ) : key === 'location' ? (
                          <LocationAutocomplete value={form[key]} onChange={(value) => setForm((prev) => ({ ...prev, location: value }))} placeholder="City, Country" idPrefix="budget-location" />
                        ) : (
                          <input className="input" type={type === 'date' ? 'date' : type === 'text' ? 'text' : 'number'} step={type === 'currency' ? '0.01' : undefined} value={form[key]} onChange={set(key)} />
                        )}
                        {type === 'currency' && form[key] !== '' ? (
                          <span className="field-hint">{formatCurrency(form[key])}</span>
                        ) : null}
                      </label>
                    ))}
                  </div>
                </div>
              ))}

              <div>
                <div className="form-section-title">Approved quarters (FY 2026)</div>
                <div className="form-grid">
                  {BUDGET_QUARTER_COLUMNS.map((column) => (
                    <label key={column.key} className="field">
                      <span className="field-label">{column.label}</span>
                      <input
                        className="input"
                        type="number"
                        step="0.01"
                        value={quarterValue(periods, column)}
                        onChange={(event) => setPeriods((current) => withQuarter(current, column, event.target.value))}
                      />
                      {quarterValue(periods, column) !== '' ? (
                        <span className="field-hint">{formatCurrency(quarterValue(periods, column))}</span>
                      ) : null}
                    </label>
                  ))}
                </div>
                <p className="field-hint">
                  Quarterly values stay separate from Total Budget FY. The annual allocation uses Total Budget FY only.
                </p>
              </div>

              {customColumns.length ? (
                <>
                  <div className="form-section-title">Custom fields</div>
                  <div className="form-grid">
                    {customColumns.map((column) => (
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
                        {column.required ? null : <span className="field-hint">Optional</span>}
                      </label>
                    ))}
                  </div>
                </>
              ) : null}
            </div>
            <div className="modal-actions">
              <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
              <button type="submit" className="btn btn-primary" disabled={busy || (!isCreate && !record)}>
                {busy ? 'Saving…' : isCreate ? 'Add record' : 'Save changes'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}
