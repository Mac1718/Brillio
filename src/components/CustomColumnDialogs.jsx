import { useState } from 'react'
import { createPortal } from 'react-dom'
import { Pencil, Trash2, X } from 'lucide-react'
import { api } from '../lib/api'
import { useConfirm } from './ConfirmDialog'

const TYPE_OPTIONS = [
  ['text', 'Text'],
  ['multiline', 'Multiline Text'],
  ['number', 'Number'],
  ['currency', 'Currency (INR)'],
  ['date', 'Date'],
  ['dropdown', 'Dropdown'],
  ['boolean', 'Yes/No'],
  ['percentage', 'Percentage'],
]

/**
 * Add or edit one custom column. Definitions live in the database; nothing is
 * hardcoded, so a new column appears in the table, the edit forms and every
 * Excel export without a code change.
 */
export function CustomColumnDialog({ column = null, module = 'assessments', notify, onClose, onSaved }) {
  const isEdit = Boolean(column?.id)
  const [form, setForm] = useState({
    label: column?.label || '',
    type: column?.type || 'text',
    required: ['assessments', 'software', 'hardware'].includes(module) ? false : Boolean(column?.required),
    options: (column?.options || []).join(', '),
    defaultValue: column?.defaultValue || '',
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const submit = async (event) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const payload = { ...form, required: ['assessments', 'software', 'hardware'].includes(module) ? false : form.required, module }
      if (isEdit) await api.patch(`/custom-fields/${column.id}`, payload)
      else await api.post('/custom-fields', payload)
      notify?.(isEdit ? `Column “${form.label.trim()}” updated` : `Column “${form.label.trim()}” added`)
      onSaved?.()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  // Rendered through a portal so the dialog is always laid out against the
  // viewport. Opened from "Manage columns" it would otherwise sit inside that
  // dialog's overlay and inherit its padding/offset, which pushed the popup
  // off-centre and clipped it on short screens.
  return createPortal(
    <div className="modal-overlay custom-column-overlay" role="dialog" aria-modal="true" aria-label={isEdit ? 'Edit custom column' : 'Add custom column'}>
      <div className="modal custom-column-modal">
        <div className="modal-head">
          <div>
            <h3>{isEdit ? 'Edit custom column' : 'Add custom column'}</h3>
            <p className="card-subtitle">
              Applies to every record and is included in Excel exports. Existing records show “-” until a value is entered.
            </p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><X size={16} /></button>
        </div>
        <form onSubmit={submit}>
          <div className="modal-body">
            {error ? <div className="mb-3 rounded-[8px] px-3 py-2 text-[12px]" style={{ background: 'var(--red-soft)', color: 'var(--red)' }}>{error}</div> : null}
            <label className="field">
              <span className="field-label">Column name</span>
              <input
                className="input"
                value={form.label}
                onChange={(event) => setForm((prev) => ({ ...prev, label: event.target.value }))}
                required
                maxLength={80}
                autoFocus
              />
            </label>
            <label className="field mt-3">
              <span className="field-label">Data type</span>
              <select className="input" value={form.type} onChange={(event) => setForm((prev) => ({ ...prev, type: event.target.value }))}>
                {TYPE_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            {form.type === 'dropdown' ? (
              <label className="field mt-3">
                <span className="field-label">Dropdown options (comma or new line separated)</span>
                <textarea
                  className="textarea"
                  rows={3}
                  value={form.options}
                  onChange={(event) => setForm((prev) => ({ ...prev, options: event.target.value }))}
                  required
                />
              </label>
            ) : null}
            {form.type === 'currency' ? (
              <p className="mt-2 text-[11px] faint">Values are stored as numbers and displayed in Indian rupee formatting.</p>
            ) : null}
            {form.type === 'multiline' ? (
              <p className="mt-2 text-[11px] faint">Records get a multi-line text box; exports keep the line breaks.</p>
            ) : null}
            <label className="field mt-3">
              <span className="field-label">Default value</span>
              <input
                className="input"
                value={form.defaultValue}
                onChange={(event) => setForm((prev) => ({ ...prev, defaultValue: event.target.value }))}
              />
            </label>
            {!['assessments', 'software', 'hardware'].includes(module) ? (
              <label className="mt-3 flex items-center gap-2 text-[12.5px]">
                <input type="checkbox" checked={form.required} onChange={(event) => setForm((prev) => ({ ...prev, required: event.target.checked }))} />
                Mandatory
              </label>
            ) : null}
          </div>
          <div className="modal-actions">
            <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? 'Saving…' : isEdit ? 'Save column' : 'Add column'}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  )
}

/** Rename, retype or remove the columns of one module. */
export function ManageColumnsDialog({ columns, module = 'assessments', notify, onClose, onChanged }) {
  const confirm = useConfirm()
  const [editing, setEditing] = useState(null)
  const [busy, setBusy] = useState(false)

  const remove = async (column) => {
    const ok = await confirm({
      title: 'Delete this custom column?',
      recordName: column.label,
      description: 'The column disappears from every record and export. Stored values are kept so an administrator can reverse the deletion.',
      confirmLabel: 'Delete column',
      tone: 'danger',
    })
    if (!ok) return
    setBusy(true)
    try {
      await api.delete(`/custom-fields/${column.id}`)
      notify?.('Column deleted')
      onChanged?.()
    } catch (err) {
      notify?.(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Manage custom columns">
      <div className="modal">
        <div className="modal-head">
          <div>
            <h2 className="card-title">Custom columns</h2>
            <p className="card-subtitle">Rename a column, change its type or remove it. Standard fields cannot be changed.</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><X size={16} /></button>
        </div>
        <div className="modal-body">
          {columns.length ? (
            columns.map((column) => (
              <div key={column.id} className="mb-2 flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-[12.5px]">{column.label}</span>
                <span className="badge badge-neutral">{column.type}</span>
                <button type="button" className="icon-btn" onClick={() => setEditing(column)} title="Edit column" aria-label={`Edit ${column.label}`} disabled={busy}>
                  <Pencil size={13} />
                </button>
                <button type="button" className="icon-btn icon-btn-danger" onClick={() => remove(column)} title="Delete column" aria-label={`Delete ${column.label}`} disabled={busy}>
                  <Trash2 size={13} />
                </button>
              </div>
            ))
          ) : (
            <p className="text-[12.5px] faint">No custom columns yet.</p>
          )}
        </div>
        <div className="modal-actions">
          <button type="button" className="btn" onClick={() => setEditing({})} disabled={busy}>Add column</button>
          <button type="button" className="btn btn-primary" onClick={onClose}>Done</button>
        </div>
      </div>
      {editing ? (
        <CustomColumnDialog
          column={editing}
          module={module}
          notify={notify}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null)
            onChanged?.()
          }}
        />
      ) : null}
    </div>
  )
}

