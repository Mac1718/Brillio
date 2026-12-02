import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Download, FileSpreadsheet, X } from 'lucide-react'

const FORMATS = [
  { value: 'xlsx', label: 'Excel', extension: '.xlsx', Icon: FileSpreadsheet },
  { value: 'ods', label: 'OpenDocument Spreadsheet', extension: '.ods', Icon: FileSpreadsheet },
]

export default function DownloadDataDialog({
  open,
  onClose,
  onDownload,
  title = 'Download Data',
  description = 'Select your preferred file format to download the data.',
  formats = FORMATS,
  viewportSafe = false,
}) {
  const [format, setFormat] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const busyRef = useRef(false)
  const closeRef = useRef(onClose)
  busyRef.current = busy
  closeRef.current = onClose

  useEffect(() => {
    if (!open) return undefined
    setFormat('')
    setError('')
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

  if (!open) return null

  const download = async () => {
    if (busyRef.current || !format) return
    busyRef.current = true
    setBusy(true)
    setError('')
    try {
      await onDownload(format)
      onClose()
    } catch (err) {
      setError(err?.message || 'The export could not be generated. Please try again.')
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  const actions = (
    <div className={`modal-actions${viewportSafe ? ' sam-download-actions' : ''}`}>
      <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
      <button type="button" className="btn btn-primary" onClick={download} disabled={busy || !format}>
        <Download size={14} /> {busy ? 'Preparing download…' : 'Download'}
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
      <section className={`modal download-data-modal${viewportSafe ? ' sam-download-modal' : ''}`} role="dialog" aria-modal="true" aria-labelledby="download-data-title">
        <div className="modal-head">
          <div>
            <h3 id="download-data-title">{title}</h3>
            <p className="mt-1 text-[12px] muted">{description}</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} disabled={busy} aria-label="Close download dialog">
            <X size={15} />
          </button>
        </div>
        <div className="modal-body">
          <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="File format">
            {formats.map((option) => {
              const selected = format === option.value
              const FormatIcon = option.Icon || FileSpreadsheet
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  className="flex min-h-[76px] items-center gap-3 rounded-[10px] border px-3 py-3 text-left transition-colors"
                  style={{
                    borderColor: selected ? 'var(--accent)' : 'var(--border)',
                    background: selected ? 'var(--accent-soft)' : 'var(--panel)',
                  }}
                  onClick={() => setFormat(option.value)}
                  disabled={busy}
                >
                  <FormatIcon size={19} style={{ color: selected ? 'var(--accent)' : 'var(--text-3)' }} />
                  <span className="min-w-0">
                    <span className="block text-[12.5px] font-semibold">{option.label}</span>
                    <span className="mt-0.5 block text-[11px] faint">{option.extension}</span>
                  </span>
                </button>
              )
            })}
          </div>
          {error ? <p role="alert" className="text-[12px]" style={{ color: 'var(--red)' }}>{error}</p> : null}
          {!viewportSafe ? actions : null}
        </div>
        {viewportSafe ? actions : null}
      </section>
    </div>
  )

  return viewportSafe ? createPortal(content, document.body) : content
}
