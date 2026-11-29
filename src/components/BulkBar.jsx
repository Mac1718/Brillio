import { createPortal } from 'react-dom'
import { FileDown, Loader2, Trash2, X } from 'lucide-react'

/**
 * Fixed bulk-action dock shown while records are selected. It sits above the
 * page content so it stays reachable without covering the table footer.
 */
export default function BulkBar({
  count,
  busy = false,
  label = '',
  canDelete = false,
  downloadLabel = 'Download Selected as PDF',
  onDownload,
  onDelete,
  onClear,
}) {
  if (!count) return null

  // Portalled to the body: page wrappers animate with a transform, which would
  // otherwise make `position: fixed` resolve against the page instead of the
  // viewport and push the dock below the visible area.
  return createPortal(
    <div className="bulk-dock" role="region" aria-label="Bulk record actions">
      <div className="bulk-dock-count">
        <span className="bulk-dock-number">{count}</span>
        <span>selected</span>
      </div>

      <div className="bulk-dock-actions">
        <button type="button" className="btn btn-sm btn-primary" onClick={onDownload} disabled={busy}>
          {busy ? <Loader2 size={13} className="spin" /> : <FileDown size={13} />}
          {busy ? label || 'Preparing PDFs…' : downloadLabel}
        </button>
        {canDelete ? (
          <button type="button" className="btn btn-sm bulk-dock-danger" onClick={onDelete} disabled={busy}>
            <Trash2 size={13} />
            Delete Selected
          </button>
        ) : null}
        <button type="button" className="btn btn-sm" onClick={onClear} disabled={busy}>
          <X size={13} />
          Clear Selection
        </button>
      </div>
    </div>,
    document.body,
  )
}
