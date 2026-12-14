import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Download, FileSpreadsheet, Search, X } from 'lucide-react'

/**
 * Record-selection download dialog.
 *
 * Lists the records available for export with checkboxes, a select/deselect
 * all control and a live selected count, so the generated PDF or Excel file
 * contains only the records the user chose. Used by SAM (software records).
 */
export default function DownloadRecordsDialog({
  open,
  onClose,
  onDownload,
  records = [],
  initialSelectedId,
  title = 'Download Records',
  description = 'Select the records and file format to download.',
  formats = [{ value: 'xlsx', label: 'Excel', extension: '.xlsx', Icon: FileSpreadsheet }],
  viewportSafe = false,
  // Modules name their records differently (Budget line, software licence,
  // hardware asset), so the row text is injectable without changing SAM's view.
  recordTitle = (record) => record.name || 'Untitled record',
  recordMeta = (record) => [record.vendorName, record.expiryDate ? `Expires ${record.expiryDate}` : ''].filter(Boolean).join(' · '),
  recordSearch = (record) => [record.name, record.vendorName, record.softwareStatus, record.expiryDate],
}) {
  const [selected, setSelected] = useState(() => new Set())
  const [format, setFormat] = useState(formats[0]?.value || '')
  const [search, setSearch] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const busyRef = useRef(false)
  const closeRef = useRef(onClose)
  busyRef.current = busy
  closeRef.current = onClose

  // Reset on open only, so a re-render or a changed callback never clears a
  // selection the user is still building.
  useEffect(() => {
    if (!open) return
    setSelected(initialSelectedId ? new Set([initialSelectedId]) : new Set())
    setFormat(formats[0]?.value || '')
    setSearch('')
    setError('')
  }, [open, initialSelectedId])

  // Drop ids that no longer exist (the record list reloaded while open).
  useEffect(() => {
    if (!open) return
    setSelected((current) => {
      const valid = new Set(records.map((record) => record.id))
      const next = new Set([...current].filter((id) => valid.has(id)))
      return next.size === current.size ? current : next
    })
  }, [open, records])

  useEffect(() => {
    if (!open) return undefined
    const onKeyDown = (event) => {
      if (event.key === 'Escape' && !busyRef.current) closeRef.current()
    }
    document.addEventListener('keydown', onKeyDown)
    document.body.classList.add('body-modal-open')
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.body.classList.remove('body-modal-open')
    }
  }, [open])

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase()
    if (!term) return records
    return records.filter((record) =>
      recordSearch(record).some((value) => String(value || '').toLowerCase().includes(term)),
    )
  }, [records, search, recordSearch])

  if (!open) return null

  const toggle = (id) =>
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  // Search narrows what "Select All" acts on, so a filtered list can never
  // select records the user cannot see.
  const allVisibleSelected = visible.length > 0 && visible.every((record) => selected.has(record.id))
  const toggleAll = () =>
    setSelected((current) => {
      const next = new Set(current)
      visible.forEach((record) => {
        if (allVisibleSelected) next.delete(record.id)
        else next.add(record.id)
      })
      return next
    })

  const download = async () => {
    if (busy || !selected.size || !format) return
    setBusy(true)
    setError('')
    try {
      await onDownload(format, [...selected])
      onClose()
    } catch (err) {
      setError(err?.message || 'The selected records could not be downloaded.')
    } finally {
      setBusy(false)
    }
  }

  const actionLabel = busy
    ? 'Preparing download…'
    : selected.size
      ? `Download Selected (${selected.size})`
      : 'Download Selected'

  const actions = (
    <div className={`modal-actions${viewportSafe ? ' sam-download-actions' : ''}`}>
      <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
      <button
        type="button"
        className="btn btn-primary"
        onClick={download}
        disabled={busy || !selected.size || !format}
      >
        <Download size={14} /> {actionLabel}
      </button>
    </div>
  )

  const content = (
    <div
      className={`modal-overlay download-data-overlay${viewportSafe ? ' sam-download-overlay' : ''}`}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose()
      }}
    >
      <section className={`modal download-data-modal${viewportSafe ? ' sam-download-modal' : ''}`} role="dialog" aria-modal="true" aria-labelledby="download-records-title">
        <div className="modal-head">
          <div>
            <h3 id="download-records-title">{title}</h3>
            <p className="mt-1 text-[12px] muted">{description}</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} disabled={busy} aria-label="Close download dialog">
            <X size={15} />
          </button>
        </div>
        <div className="modal-body">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11.5px] faint" aria-live="polite">
              {selected.size} of {records.length} record{records.length === 1 ? '' : 's'} selected
            </span>
            <button type="button" className="btn btn-sm" onClick={toggleAll} disabled={busy || !visible.length}>
              {allVisibleSelected ? 'Deselect All' : 'Select All'}
            </button>
          </div>

          {records.length > 6 ? (
            <div className="input-group mb-2">
              <Search size={14} />
              <input
                className="input"
                placeholder="Search records…"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                disabled={busy}
                aria-label="Search records to download"
              />
            </div>
          ) : null}

          <div
            className="max-h-[42vh] overflow-y-auto rounded-[8px] border p-1.5"
            style={{ borderColor: 'var(--border)' }}
            role="group"
            aria-label="Records to download"
          >
            {visible.map((record) => (
              <label
                key={record.id}
                className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-[12px] hover:bg-[var(--panel-2)]"
              >
                <input
                  type="checkbox"
                  className="row-check"
                  checked={selected.has(record.id)}
                  onChange={() => toggle(record.id)}
                  disabled={busy}
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium" title={recordTitle(record)}>{recordTitle(record)}</span>
                  <span className="block truncate text-[10.5px] faint">
                    {recordMeta(record) || 'No details recorded'}
                  </span>
                </span>
              </label>
            ))}
            {!records.length ? (
              <p className="p-3 text-center text-[12px] faint">No records are available to download.</p>
            ) : null}
            {records.length && !visible.length ? (
              <p className="p-3 text-center text-[12px] faint">No records match this search.</p>
            ) : null}
          </div>

          {formats.length > 1 ? (
            <div className="mt-3 grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="File format">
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

          {!selected.size && records.length ? (
            <p className="mt-2 text-[11.5px] faint">Select at least one record to download.</p>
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
