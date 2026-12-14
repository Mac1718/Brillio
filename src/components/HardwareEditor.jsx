import { useState } from 'react'
import { X } from 'lucide-react'
import { api } from '../lib/api'
import { HARDWARE_FIELDS } from '../lib/hardwareFields'

const SECTIONS = [
  {
    title: 'Identification',
    keys: ['assetTag', 'modelCategory', 'modelDisplayName', 'model', 'serialNumber', 'ci', 'uAssetConsolidate'],
  },
  {
    title: 'Assignment',
    keys: ['assignedTo', 'assignedNumber', 'assignedEmail', 'department', 'location', 'stockroom', 'managedBy', 'company'],
  },
  {
    title: 'Lifecycle and purchase',
    keys: ['installStatus', 'warrantyExpiration', 'vendor', 'poNumber', 'leaseId', 'sysUpdatedBy'],
  },
  {
    title: 'Notes',
    keys: ['comments'],
  },
]

const fieldByKey = new Map(HARDWARE_FIELDS.map((field) => [field.key, field]))
const formFrom = (record) => {
  const form = {}
  for (const field of HARDWARE_FIELDS) {
    const value = record?.[field.key]
    form[field.key] = value == null ? '' : String(value)
  }
  return form
}

const customFormFrom = (columns = [], custom = {}) =>
  Object.fromEntries(columns.map((column) => [column.key, custom?.[column.key] == null ? '' : String(custom[column.key])]))

/** Value editor for one custom column, matched to its stored type. */
function CustomInput({ column, value, onChange }) {
  if (column.type === 'boolean') {
    return (
      <select className="input" value={value} onChange={onChange}>
        <option value="">-</option>
        <option value="true">Yes</option>
        <option value="false">No</option>
      </select>
    )
  }
  if (column.type === 'date') return <input className="input" type="date" value={value} onChange={onChange} />
  if (column.type === 'number' || column.type === 'currency' || column.type === 'percentage') {
    return <input className="input" type="number" step="any" value={value} onChange={onChange} />
  }
  if (column.type === 'dropdown') {
    return (
      <select className="input" value={value} onChange={onChange}>
        <option value="">-</option>
        {(column.options || []).map((option) => <option key={option} value={option}>{option}</option>)}
      </select>
    )
  }
  if (column.type === 'multiline') {
    return <textarea className="textarea" rows={3} value={value} onChange={onChange} />
  }
  return <input className="input" value={value} onChange={onChange} />
}

export default function HardwareEditor({ record, columns = [], notify, onClose, onSaved }) {
  const [form, setForm] = useState(() => formFrom(record))
  const [custom, setCustom] = useState(() => customFormFrom(columns, record?.custom))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const set = (key) => (event) => setForm((prev) => ({ ...prev, [key]: event.target.value }))
  const setCustomValue = (key) => (event) => setCustom((prev) => ({ ...prev, [key]: event.target.value }))

  const submit = async (event) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const payload = {}
      for (const [key, value] of Object.entries(form)) {
        payload[key] = String(value).trim() === '' ? null : value
      }
      payload.custom = Object.fromEntries(
        Object.entries(custom).map(([key, value]) => [key, String(value).trim() === '' ? null : value]),
      )
      const result = record?.id
        ? await api.patch(`/hardware/${record.id}`, payload)
        : await api.post('/hardware', payload)
      const item = result?.item
      notify?.(record?.id ? 'Hardware record updated' : 'Hardware record added')
      onSaved?.(item)
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-label={record?.id ? 'Edit hardware component' : 'Add hardware component'}>
      <div className="modal modal-lg">
        <div className="modal-head">
          <div>
            <h2 className="card-title">{record?.id ? 'Edit hardware component' : 'Add hardware component'}</h2>
            <p className="card-subtitle">
              Hardware details are saved in the Hardware register. An Asset Tag or Serial Number is required.
            </p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><X size={16} /></button>
        </div>
        <form onSubmit={submit} noValidate>
          <div className="modal-body max-h-[70vh] overflow-y-auto">
            {error ? (
              <div className="mb-3 rounded-[8px] px-3 py-2 text-[12px]" style={{ background: 'var(--red-soft)', color: 'var(--red)' }} role="alert">
                {error}
              </div>
            ) : null}
            {columns.length ? (
              <div>
                <div className="form-section-title">Custom fields</div>
                <div className="form-grid">
                  {columns.map((column) => (
                    <label key={column.id} className="field">
                      <span className="field-label">{column.label}</span>
                      <CustomInput
                        column={column}
                        value={custom[column.key] ?? ''}
                        onChange={setCustomValue(column.key)}
                      />
                    </label>
                  ))}
                </div>
              </div>
            ) : null}
            {SECTIONS.map((section) => (
              <div key={section.title}>
                <div className="form-section-title">{section.title}</div>
                <div className="form-grid">
                  {section.keys.map((key) => {
                    const field = fieldByKey.get(key)
                    if (!field) return null
                    const isComments = key === 'comments'
                    return (
                      <label key={key} className={`field ${isComments ? 'sm:col-span-2' : ''}`}>
                        <span className="field-label">{field.label}</span>
                        {isComments ? (
                          <textarea className="textarea" rows={3} value={form[key]} onChange={set(key)} />
                        ) : (
                          <input
                            className="input"
                            type={field.type === 'date' ? 'date' : 'text'}
                            value={form[key]}
                            onChange={set(key)}
                          />
                        )}
                      </label>
                    )
                  })}
                </div>
              </div>
            ))}
          </div>
          <div className="modal-actions">
            <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? 'Saving…' : record?.id ? 'Save changes' : 'Add component'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
