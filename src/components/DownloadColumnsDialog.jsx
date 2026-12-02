import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Download, FileSpreadsheet, X } from 'lucide-react'

const DEFAULT_FORMATS = [
  { value: 'xlsx', label: 'Excel', extension: '.xlsx', Icon: FileSpreadsheet },
]

export default function DownloadColumnsDialog({
  open,
  columns,
  onClose,
  onDownload,
  title = 'Download by Column',
  description = 'Select the Budget columns to include in the Excel file.',
  defaultSelectedKey = 'department',
  formats = DEFAULT_FORMATS,
  viewportSafe = false,
}) {
  const [selected, setSelected] = useState([])
  const [format, setFormat] = useState(formats[0]?.value || '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) return
    const initial = columns.find((column) => column.key === defaultSelectedKey)
    setSelected(initial ? [initial.key] : [])
    setFormat(formats[0]?.value || '')
    setError('')
  }, [open, columns, defaultSelectedKey, formats])

  useEffect(() => {
    if (!open) return undefined
    document.body.classList.add('body-modal-open')
    return () => document.body.classList.remove('body-modal-open')
  }, [open])

  useEffect(() => {
    if (!open || busy) return undefined
    const onKeyDown = (event) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [open, busy, onClose])

  if (!open) return null

  const toggle = (key) => {
    setSelected((current) => current.includes(key) ? current.filter((entry) => entry !== key) : [...current, key])
  }

  const download = async () => {
    if (!selected.length || busy) return
    setBusy(true)
    setError('')
    try {
      await onDownload(selected, format)
      onClose()
    } catch (err) {
      setError(err?.message || 'The selected columns could not be downloaded.')
    } finally {
      setBusy(false)
    }
  }

  const allSelected = columns.length > 0 && selected.length === columns.length
  const actions = (
    <div className={`modal-actions${viewportSafe ? ' sam-download-actions' : ''}`}>
      <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
      <button type="button" className="btn btn-primary" onClick={download} disabled={busy || !selected.length || !format}>
        <Download size={14} /> {busy ? 'Preparing download…' : 'Download'}
      </button>
    </div>
  )

  const content = (
    <div
      className={`modal-overlay download-data-overlay${viewportSafe ? ' sam-download-overlay' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose()
      }}
    >
      <section className={`modal download-data-modal${viewportSafe ? ' sam-download-modal' : ''}`}>
        <div className="modal-head">
          <div>
            <h3>{title}</h3>
            <p className="mt-1 text-[12px] muted">{description}</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} disabled={busy} aria-label="Close column selection">
            <X size={15} />
          </button>
        </div>
        <div className="modal-body">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[11.5px] faint">{selected.length} of {columns.length} selected</span>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setSelected(allSelected ? [] : columns.map((column) => column.key))}
              disabled={busy || !columns.length}
            >
              {allSelected ? 'Deselect all' : 'Select all'}
            </button>
          </div>
          <div className="max-h-[55vh] overflow-y-auto rounded-[8px] border p-2" style={{ borderColor: 'var(--border)' }}>
            {columns.map((column) => (
              <label key={column.key} className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-[12px] hover:bg-[var(--panel-2)]">
                <input
                  type="checkbox"
                  checked={selected.includes(column.key)}
                  onChange={() => toggle(column.key)}
                  disabled={busy}
                />
                <span className="min-w-0 flex-1 truncate" title={column.label}>{column.label}</span>
              </label>
            ))}
            {!columns.length ? <p className="p-3 text-center text-[12px] faint">No columns are available.</p> : null}
          </div>
          {formats.length > 1 ? (
            <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="File format">
              {formats.map((option) => {
                const selectedFormat = format === option.value
                const FormatIcon = option.Icon || FileSpreadsheet
                return (
                  <button
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={selectedFormat}
                    className="flex min-h-[58px] items-center gap-3 rounded-[10px] border px-3 py-2 text-left transition-colors"
                    style={{
                      borderColor: selectedFormat ? 'var(--accent)' : 'var(--border)',
                      background: selectedFormat ? 'var(--accent-soft)' : 'var(--panel)',
                    }}
                    onClick={() => setFormat(option.value)}
                    disabled={busy}
                  >
                    <FormatIcon size={17} style={{ color: selectedFormat ? 'var(--accent)' : 'var(--text-3)' }} />
                    <span className="min-w-0">
                      <span className="block text-[12px] font-semibold">{option.label}</span>
                      <span className="block text-[10.5px] faint">{option.extension}</span>
                    </span>
                  </button>
                )
              })}
            </div>
          ) : null}
          {error ? <p role="alert" className="mt-2 text-[12px]" style={{ color: 'var(--red)' }}>{error}</p> : null}
          {!viewportSafe ? actions : null}
        </div>
        {viewportSafe ? actions : null}
      </section>
    </div>
  )

  return viewportSafe ? createPortal(content, document.body) : content
}
