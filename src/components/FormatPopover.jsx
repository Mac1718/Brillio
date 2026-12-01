import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Download, FileDown, FileSpreadsheet } from 'lucide-react'

/**
 * A compact format-selection menu shown when the user clicks an individual
 * record download icon. Offers "Download as PDF" and "Download as Excel".
 *
 * The menu is portalled to the body so the existing download icon (kept in
 * place) can open it without clipping by table wrappers. It closes when the
 * user selects an option, clicks outside, or presses Escape.
 */
export default function FormatPopover({ open, onClose, onOpen, onPdf, onExcel, recordLabel }) {
  const anchorRef = useRef(null)
  const menuRef = useRef(null)
  const [position, setPosition] = useState({ top: 0, left: 0, width: 0 })

  useEffect(() => {
    if (!open || !anchorRef.current) return
    const rect = anchorRef.current.getBoundingClientRect()
    setPosition({
      top: rect.bottom + 6,
      left: Math.max(8, rect.left),
      width: rect.width,
    })
  }, [open])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event) => {
      if (menuRef.current && !menuRef.current.contains(event.target)) {
        onClose()
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => document.removeEventListener('mousedown', onPointerDown)
  }, [open, onClose])

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className="icon-btn"
        aria-haspopup="true"
        aria-expanded={open}
        aria-label={`Download options for ${recordLabel}`}
        onClick={(event) => {
          event.stopPropagation()
          onOpen?.()
        }}
      >
        <Download size={14} />
      </button>
      {open &&
        createPortal(
          <div
            ref={menuRef}
            className="format-popover"
            style={{ top: position.top, left: position.left, width: position.width }}
            role="menu"
            aria-label={`Download format for ${recordLabel}`}
          >
            <div className="format-popover-row" role="presentation">
              <button
                type="button"
                className="format-option"
                role="menuitem"
                onClick={(event) => {
                  event.stopPropagation()
                  onClose()
                  onPdf()
                }}
              >
                <FileDown size={14} className="format-option-icon" />
                <span>Download as PDF</span>
              </button>
              <button
                type="button"
                className="format-option"
                role="menuitem"
                onClick={(event) => {
                  event.stopPropagation()
                  onClose()
                  onExcel()
                }}
              >
                <FileSpreadsheet size={14} className="format-option-icon" />
                <span>Download as Excel</span>
              </button>
            </div>
          </div>,
          document.body,
        )
      }
    </>
  )
}
