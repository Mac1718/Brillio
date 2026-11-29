import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { AlertTriangle, ArchiveRestore, X } from 'lucide-react'

/**
 * Application-native confirmation dialogs.
 *
 * Every destructive action goes through `await confirm({...})` instead of the
 * browser's own confirm()/alert(), so the wording, styling and motion match the
 * rest of the app. The promise resolves to true only when the reader confirms.
 */
const ConfirmContext = createContext(null)

export function useConfirm() {
  return useContext(ConfirmContext)
}

export function ConfirmProvider({ children }) {
  const [request, setRequest] = useState(null)
  const resolverRef = useRef(null)

  const confirm = useCallback((options = {}) => {
    // A second call while a dialog is open settles the first one as cancelled.
    if (resolverRef.current) {
      const previous = resolverRef.current
      resolverRef.current = null
      previous(false)
    }
    return new Promise((resolve) => {
      resolverRef.current = resolve
      setRequest({
        title: options.title || 'Move to Recycle Bin?',
        recordName: options.recordName || '',
        recordMeta: options.recordMeta || '',
        description:
          options.description ||
          'This record will be removed from the application and kept in the Recycle Bin for 72 hours. You can restore it from there at any time before the recovery period ends.',
        confirmLabel: options.confirmLabel || 'Move to Recycle Bin',
        cancelLabel: options.cancelLabel || 'Cancel',
        tone: options.tone === 'danger' ? 'danger' : 'recycle',
      })
    })
  }, [])

  const settle = useCallback((value) => {
    const resolve = resolverRef.current
    resolverRef.current = null
    setRequest(null)
    resolve?.(value)
  }, [])

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {request ? <ConfirmDialog options={request} onSettle={settle} /> : null}
    </ConfirmContext.Provider>
  )
}

function ConfirmDialog({ options, onSettle }) {
  const [closing, setClosing] = useState(false)
  const cancelRef = useRef(null)
  const settledRef = useRef(false)

  const close = useCallback(
    (value) => {
      if (settledRef.current) return
      settledRef.current = true
      setClosing(true)
      window.setTimeout(() => onSettle(value), 150)
    },
    [onSettle],
  )

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        close(false)
      }
    }
    document.addEventListener('keydown', onKeyDown)
    const focusTimer = window.setTimeout(() => cancelRef.current?.focus(), 40)
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      window.clearTimeout(focusTimer)
      document.body.style.overflow = previousOverflow
    }
  }, [close])

  const danger = options.tone === 'danger'
  const Icon = danger ? AlertTriangle : ArchiveRestore

  return (
    <div
      className={`confirm-overlay ${closing ? 'is-closing' : ''}`}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) close(false)
      }}
    >
      <div
        className={`confirm-dialog ${closing ? 'is-closing' : ''}`}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        aria-describedby="confirm-description"
      >
        <button type="button" className="confirm-close" onClick={() => close(false)} aria-label="Close dialog">
          <X size={15} />
        </button>

        <span className={`confirm-icon ${danger ? 'is-danger' : ''}`} aria-hidden="true">
          <Icon size={20} strokeWidth={1.9} />
        </span>

        <h2 id="confirm-title" className="confirm-title">
          {options.title}
        </h2>

        {options.recordName ? (
          <div className="confirm-record">
            <span className="confirm-record-name">{options.recordName}</span>
            {options.recordMeta ? <span className="confirm-record-meta">{options.recordMeta}</span> : null}
          </div>
        ) : null}

        <p id="confirm-description" className="confirm-description">
          {options.description}
        </p>

        <div className="confirm-actions">
          <button type="button" className="btn" onClick={() => close(false)} ref={cancelRef}>
            {options.cancelLabel}
          </button>
          <button
            type="button"
            className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`}
            onClick={() => close(true)}
          >
            {options.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
