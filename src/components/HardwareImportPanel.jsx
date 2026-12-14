import { useRef, useState } from 'react'
import { AlertTriangle, CheckCircle2, FileSpreadsheet, UploadCloud, X } from 'lucide-react'
import { api } from '../lib/api'
import { HARDWARE_FIELDS } from '../lib/hardwareFields'

const ACCEPT = '.xlsx,.xls,.csv'
const ACCEPT_RE = /\.(xlsx|xls|csv)$/i

const ACTION_LABEL = {
  create: 'New',
  update: 'Update',
  skip: 'Skip',
  invalid: 'Invalid',
}

const ACTION_TONE = {
  create: { background: 'var(--green-soft)', color: 'var(--green)' },
  update: { background: 'var(--blue-soft)', color: 'var(--blue)' },
  skip: { background: 'var(--panel-2)', color: 'var(--text-2)' },
  invalid: { background: 'var(--red-soft)', color: 'var(--red)' },
}

export default function HardwareImportPanel({ onClose, onImported, notify }) {
  const inputRef = useRef(null)
  const [file, setFile] = useState(null)
  const [preview, setPreview] = useState(null)
  const [mapping, setMapping] = useState({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState(null)
  const [dragging, setDragging] = useState(false)

  const runPreview = async (nextFile, nextMapping = mapping) => {
    setBusy(true)
    setError('')
    try {
      const form = new FormData()
      form.append('file', nextFile)
      form.append('module', 'hardware')
      form.append('mapping', JSON.stringify(nextMapping))
      setPreview(await api.upload('/hardware/import/preview', form))
    } catch (err) {
      setPreview(null)
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  const accept = (nextFile) => {
    if (!nextFile) return
    if (!ACCEPT_RE.test(nextFile.name)) {
      setPreview(null)
      setFile(null)
      setError(`“${nextFile.name}” is not supported. Upload an .xlsx, .xls or .csv file.`)
      return
    }
    setFile(nextFile)
    setMapping({})
    setResult(null)
    runPreview(nextFile, {})
  }

  const changeMapping = (header, field) => {
    const next = { ...mapping, [header]: field || '' }
    setMapping(next)
    if (file) runPreview(file, next)
  }

  const commit = async () => {
    if (!file) return
    setBusy(true)
    setError('')
    try {
      const form = new FormData()
      form.append('file', file)
      form.append('module', 'hardware')
      form.append('mapping', JSON.stringify(mapping))
      const response = await api.upload('/hardware/import/commit', form)
      setResult(response)
      notify?.(`Imported ${response.summary.imported} Hardware record${response.summary.imported === 1 ? '' : 's'}${response.summary.updated ? `, updated ${response.summary.updated}` : ''}`)
      setPreview(null)
      setFile(null)
      if (inputRef.current) inputRef.current.value = ''
      onImported?.(response)
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  const reset = () => {
    setFile(null)
    setPreview(null)
    setMapping({})
    setError('')
    setResult(null)
    if (inputRef.current) inputRef.current.value = ''
  }

  const summary = preview?.summary
  const conflicts = preview?.conflicts || []
  const canImport = Boolean(preview && summary?.ready > 0)
  const usedFields = new Set((preview?.columns || []).map((column) => column.field).filter(Boolean))

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Import Hardware Excel">
      <div className="modal modal-lg">
        <div className="modal-head">
          <div className="min-w-0">
            <h3>Import Hardware Excel</h3>
            <p className="text-[11.5px] faint">
              Columns are recognised automatically, including alternative names such as Po-number, Lease-I’d,
              model.display name and department comments. Nothing is saved until you import.
            </p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><X size={16} /></button>
        </div>

        <div className="modal-body">
          {error ? (
            <div className="mb-3 rounded-[8px] px-3 py-2 text-[12px]" role="alert" style={{ background: 'var(--red-soft)', color: 'var(--red)' }}>
              {error}
            </div>
          ) : null}

          {result ? (
            <div className="rounded-[10px] p-4" style={{ background: 'var(--green-soft)', color: 'var(--green)' }}>
              <div className="flex items-center gap-2 text-[13px] font-semibold">
                <CheckCircle2 size={16} /> Import complete
              </div>
              <ul className="mt-2 space-y-1 text-[12px]">
                <li>{result.summary.imported} record(s) added.</li>
                <li>{result.summary.updated} record(s) updated in place.</li>
                <li>{result.summary.duplicates} duplicate(s) skipped.</li>
                <li>{result.summary.invalid} row(s) had errors and were not imported.</li>
              </ul>
            </div>
          ) : !file ? (
            <label
              className="block cursor-pointer rounded-[12px] border border-dashed px-4 py-10 text-center"
              style={{ borderColor: dragging ? 'var(--accent)' : 'var(--border)', background: dragging ? 'var(--accent-soft)' : 'var(--panel-2)' }}
              onDragOver={(event) => { event.preventDefault(); setDragging(true) }}
              onDragLeave={() => setDragging(false)}
              onDrop={(event) => { event.preventDefault(); setDragging(false); accept(event.dataTransfer.files?.[0]) }}
            >
              <input
                ref={inputRef}
                type="file"
                accept={ACCEPT}
                className="hidden"
                onChange={(event) => accept(event.target.files?.[0])}
              />
              <span className="mx-auto mb-3 grid h-11 w-11 place-items-center rounded-xl" style={{ background: 'var(--panel)', color: 'var(--text-2)' }}>
                <UploadCloud size={20} strokeWidth={1.7} />
              </span>
              <span className="block text-[13px] font-semibold">Drop your Hardware Excel file here</span>
              <span className="mt-1 block text-[11.5px] faint">or click to browse · .xlsx, .xls, .csv</span>
            </label>
          ) : (
            <>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2 text-[12px]">
                  <FileSpreadsheet size={15} style={{ color: 'var(--accent)' }} />
                  <span className="truncate font-medium">{file.name}</span>
                  <span className="faint">· {preview?.sheetName || 'reading…'}</span>
                </div>
                <button type="button" className="btn btn-sm" onClick={reset} disabled={busy}>Choose another file</button>
              </div>

              {summary ? (
                <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {[
                    ['Rows', summary.total],
                    ['Ready', summary.ready],
                    ['Duplicates', summary.duplicates],
                    ['Invalid', summary.invalid],
                  ].map(([label, value]) => (
                    <div key={label} className="rounded-[9px] px-3 py-2" style={{ background: 'var(--panel-2)' }}>
                      <div className="text-[10.5px] uppercase tracking-[0.05em] faint">{label}</div>
                      <div className="mono text-[16px] font-semibold">{value}</div>
                    </div>
                  ))}
                </div>
              ) : null}

              {preview?.missingColumns?.length ? (
                <div className="mb-3 flex items-start gap-2 rounded-[8px] px-3 py-2 text-[11.5px]" style={{ background: 'var(--amber-soft)', color: 'var(--amber)' }}>
                  <AlertTriangle size={14} className="mt-0.5 flex-none" />
                  <span>Not found in this sheet (they stay blank): {preview.missingColumns.join(', ')}.</span>
                </div>
              ) : null}

              {conflicts.length ? (
                <div className="mb-3 rounded-[8px] px-3 py-2 text-[11.5px]" style={{ background: 'var(--amber-soft)', color: 'var(--amber)' }}>
                  <div className="mb-1 flex items-center gap-2 font-semibold"><AlertTriangle size={14} /> More than one column maps to the same field</div>
                  <ul className="space-y-1">
                    {conflicts.map((conflict) => (
                      <li key={conflict.field}>
                        {conflict.label}: {conflict.headers.join(' / ')} — using “{conflict.chosen}”. Change the select below to use another column. Every source column is kept in the stored source data.
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {preview?.columns?.length ? (
                <details className="mb-3 rounded-[9px] border" style={{ borderColor: 'var(--border)' }}>
                  <summary className="cursor-pointer px-3 py-2 text-[12px] font-medium">Column mapping ({preview.columns.filter((column) => column.field).length} of {preview.columns.length} mapped)</summary>
                  <div className="max-h-[280px] overflow-auto px-3 pb-3">
                    <div className="table-wrap">
                      <table className="data-table">
                        <thead>
                          <tr><th>Excel column</th><th>Hardware field</th></tr>
                        </thead>
                        <tbody>
                          {preview.columns.map((column) => (
                            <tr key={`${column.index}-${column.header}`}>
                              <td className="max-w-[240px] truncate">{column.header || <span className="faint">(blank heading)</span>}</td>
                              <td>
                                <select
                                  className="select w-full"
                                  value={column.field || ''}
                                  onChange={(event) => changeMapping(column.header, event.target.value)}
                                  aria-label={`Map ${column.header || 'blank heading'} to a field`}
                                >
                                  <option value="">Ignore this column</option>
                                  {HARDWARE_FIELDS.map((field) => (
                                    <option key={field.key} value={field.key} disabled={usedFields.has(field.key) && column.field !== field.key}>
                                      {field.label}
                                    </option>
                                  ))}
                                </select>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </details>
              ) : null}

              {preview?.rows?.length ? (
                <div className="table-wrap max-h-[320px] overflow-auto">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Row</th>
                        <th>Asset Tag</th>
                        <th>Serial</th>
                        <th>Assigned To</th>
                        <th>Status</th>
                        <th>Result</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.rows.map((row) => (
                        <tr key={row.rowNumber}>
                          <td className="mono">{row.rowNumber}</td>
                          <td className="max-w-[140px] truncate">{row.values.assetTag || <span className="faint">-</span>}</td>
                          <td className="mono max-w-[130px] truncate">{row.values.serialNumber || <span className="faint">-</span>}</td>
                          <td className="max-w-[150px] truncate">{row.values.assignedTo || <span className="faint">-</span>}</td>
                          <td>{row.values.installStatus || <span className="faint">-</span>}</td>
                          <td>
                            <span className="badge" style={ACTION_TONE[row.action] || ACTION_TONE.skip}>
                              {ACTION_LABEL[row.action] || row.action}
                            </span>
                            {row.warnings?.length ? (
                              <div className="mt-1 max-w-[260px] text-[10.5px] faint">{row.warnings.join(' · ')}</div>
                            ) : null}
                            {row.errors?.length ? (
                              <div className="mt-1 max-w-[260px] text-[10.5px]" style={{ color: 'var(--red)' }}>{row.errors.join(' · ')}</div>
                            ) : null}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {preview.rowsTruncated ? (
                    <div className="px-3 py-2 text-[11px] faint">Showing the first 200 rows. All {summary?.total} rows are checked when you import.</div>
                  ) : null}
                </div>
              ) : null}
            </>
          )}
        </div>

        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>{result ? 'Close' : 'Cancel'}</button>
          {!result ? (
            <button type="button" className="btn btn-primary" onClick={commit} disabled={!canImport || busy}>
              {busy ? 'Working…' : summary ? `Import ${summary.ready} record${summary.ready === 1 ? '' : 's'}` : 'Import'}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  )
}
