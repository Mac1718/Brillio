import { useState } from 'react'
import { X } from 'lucide-react'
import { api } from '../lib/api'

/**
 * Hardware edit form.
 *
 * Hardware fields are stored in the dedicated Hardware register. Legacy rows
 * opened from an older assessment import still save through their existing API.
 */
const SECTIONS = [
  {
    title: 'Component',
    fields: [
      ['assetId', 'Asset ID', 'text'],
      ['serial', 'Serial Number', 'text'],
      ['name', 'Component name', 'text'],
      ['category', 'Category', 'text'],
      ['brand', 'Manufacturer', 'text'],
      ['model', 'Model', 'text'],
      ['quantity', 'Quantity', 'number'],
    ],
  },
  {
    title: 'Assignment',
    fields: [
      ['employee', 'Assigned to', 'text'],
      ['department', 'Department', 'text'],
      ['location', 'Location', 'text'],
      ['assetStatus', 'Status', 'text'],
    ],
  },
  {
    title: 'Purchase',
    fields: [
      ['purchaseDate', 'Purchase date', 'date'],
      ['price', 'Purchase price', 'number'],
      ['currentValue', 'Current value', 'number'],
    ],
  },
  {
    title: 'Technical',
    fields: [
      ['storage', 'Storage', 'text'],
      ['storageType', 'Storage type', 'text'],
      ['ram', 'RAM', 'text'],
      ['processor', 'Processor', 'text'],
      ['os', 'Operating system', 'text'],
    ],
  },
]

const ALL_KEYS = SECTIONS.flatMap((section) => section.fields.map(([key]) => key))
const DATE_KEYS = new Set(['purchaseDate'])

const formFrom = (record) => {
  const form = {}
  for (const key of ALL_KEYS) {
    const value = record?.[key]
    form[key] = value == null ? '' : DATE_KEYS.has(key) ? String(value).slice(0, 10) : String(value)
  }
  form.notes = record?.notes || ''
  return form
}

export default function HardwareEditor({ record, notify, onClose, onSaved }) {
  const [form, setForm] = useState(() => formFrom(record))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const set = (key) => (event) => setForm((prev) => ({ ...prev, [key]: event.target.value }))

  const submit = async (event) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const payload = { ...form }
      for (const key of Object.keys(payload)) {
        if (payload[key] === '') payload[key] = null
      }
      if (record?.hardwareOnly) {
        if (record.id) await api.patch(`/hardware/${record.id}`, payload)
        else await api.post('/hardware', payload)
      } else if (record?.id) {
        await api.patch(`/assessments/${record.id}`, payload)
      } else {
        await api.post('/hardware', payload)
      }
      notify?.(record?.id ? 'Component updated' : 'Component added')
      onSaved?.()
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
            <h2 className="card-title">{record?.id ? 'Edit component' : 'Add hardware component'}</h2>
            <p className="card-subtitle">
              Hardware details are saved in the Hardware register. All fields are optional.
            </p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><X size={16} /></button>
        </div>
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
                      <input
                        className="input"
                        type={type === 'date' ? 'date' : type === 'number' ? 'number' : 'text'}
                        step={type === 'number' ? 'any' : undefined}
                        value={form[key]}
                        onChange={set(key)}
                      />
                    </label>
                  ))}
                </div>
              </div>
            ))}
            <label className="field mt-3">
              <span className="field-label">Remarks</span>
              <textarea className="textarea" rows={2} value={form.notes} onChange={set('notes')} />
            </label>
          </div>
          <div className="modal-actions">
            <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
            <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : record?.id ? 'Save changes' : 'Add component'}</button>
          </div>
        </form>
      </div>
    </div>
  )
}
