import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, CheckCircle2, FileSpreadsheet, History, UploadCloud } from 'lucide-react'
import ImportPanel from '../components/ImportPanel'
import { Badge, Card, CardHeader, PageHeader } from '../components/ui'
import { api } from '../lib/api'
import { useAuth } from '../auth/AuthContext'

const ACTION_TONE = { create: 'green', update: 'blue', skip: 'neutral', error: 'red' }
const ACTION_LABEL = { create: 'New', update: 'Update', skip: 'Unchanged', error: 'Error' }

/**
 * Excel Center — the only place in the application that handles files.
 *
 * Three distinct operations live here:
 *  1. Import a register (new records, column mapping, validation, duplicates).
 *  2. Reimport an exported workbook (updates existing records by Record ID).
 * Record management stays in Assessment Records; nothing is uploaded there.
 */
export default function ExcelCenter({ notify, settings, onChanged, navigate }) {
  const { isAdmin } = useAuth()
  const fileRef = useRef(null)

  const [busy, setBusy] = useState('')
  const [file, setFile] = useState(null)
  const [preview, setPreview] = useState(null)
  const [result, setResult] = useState(null)
  const [error, setError] = useState('')
  const [imports, setImports] = useState([])

  const loadImports = useCallback(async () => {
    if (!isAdmin) return
    try {
      const data = await api.get('/assessments/imports')
      setImports(data.items || [])
    } catch {
      setImports([])
    }
  }, [isAdmin])

  useEffect(() => { loadImports() }, [loadImports])

  const pickFile = async (event) => {
    const chosen = event.target.files?.[0]
    if (!chosen) return
    setFile(chosen)
    setPreview(null)
    setResult(null)
    setError('')
    setBusy('preview')
    try {
      const form = new FormData()
      form.append('file', chosen)
      form.append('module', 'assessments')
      const data = await api.upload('/excel/preview', form)
      setPreview(data)
    } catch (err) {
      setError(err.message)
      setFile(null)
    } finally {
      setBusy('')
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  const commit = async () => {
    if (!file) return
    setBusy('commit')
    setError('')
    try {
      const form = new FormData()
      form.append('file', file)
      form.append('module', 'assessments')
      const data = await api.upload('/excel/commit', form)
      setResult(data)
      setPreview(null)
      setFile(null)
      notify?.(`Import complete — ${data.summary.created} created, ${data.summary.updated} updated`)
      loadImports()
      onChanged?.()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy('')
    }
  }

  return (
    <div className="fade-in">
      <PageHeader
        title="Budget Excel Center"
        description="The single place for Excel files: import a register, preview and validate every row, and reimport an edited workbook. Imported records are managed in Assessment Records."
        actions={navigate ? <button type="button" className="btn" onClick={() => navigate('assessments')}>Open Assessment Records</button> : null}
      />

      {error ? <div className="card mb-4 p-4 text-[12.5px]" style={{ color: 'var(--red)' }}>{error}</div> : null}

      {!isAdmin ? (
        <Card className="mb-4">
          <CardHeader title="Importing needs an administrator" subtitle="Your role has read access to the records and exports." />
          <div className="p-4 pt-2 text-[12.5px] muted">
            Ask an administrator to import or reimport a workbook. You can still export any workbook below.
          </div>
        </Card>
      ) : (
        <div className="mb-4">
          <ImportPanel
            notify={notify}
            onImported={() => { loadImports(); onChanged?.() }}
          />
        </div>
      )}

      <div className="grid gap-4">
        <Card>
          <CardHeader title="Reimport an exported workbook" subtitle="Updates existing records by Record ID; blank Record IDs create new rows" />
          <div className="p-4 pt-2">
            {!isAdmin ? (
              <p className="text-[12px] muted">An administrator can reimport workbooks. Your role has read access.</p>
            ) : (
              <>
                <label className="dropzone" style={{ display: 'block', cursor: 'pointer' }}>
                  <input ref={fileRef} type="file" accept=".xlsx,.xls" onChange={pickFile} style={{ display: 'none' }} />
                  <div className="dropzone-icon"><UploadCloud size={18} /></div>
                  <div className="text-[12.5px] font-medium">{busy === 'preview' ? 'Reading workbook…' : 'Choose an .xlsx or .xls file'}</div>
                  <div className="mt-1 text-[11.5px] faint">Existing rows are updated by Record ID. Blank Record IDs create new records.</div>
                </label>
                <p className="mt-3 text-[11.5px] faint">
                  Add your own columns freely — they become custom columns on import. Deleting a row from the file does not delete the record;
                  use the Recycle Bin for that.
                </p>
              </>
            )}
          </div>
        </Card>
      </div>

      {preview ? (
        <Card className="mt-4">
          <CardHeader
            title={`Preview · ${preview.fileName}`}
            subtitle={`Sheet "${preview.sheetName}" — review the changes, then confirm`}
            action={
              <div className="flex gap-2">
                <button type="button" className="btn btn-sm" onClick={() => { setPreview(null); setFile(null) }} disabled={busy === 'commit'}>Cancel</button>
                <button type="button" className="btn btn-sm btn-primary" onClick={commit} disabled={busy === 'commit' || (!preview.summary.created && !preview.summary.updated)}>
                  {busy === 'commit' ? 'Importing…' : 'Confirm import'}
                </button>
              </div>
            }
          />
          <div className="flex flex-wrap gap-2 p-4 pt-2">
            <Badge tone="green" dot>New {preview.summary.created}</Badge>
            <Badge tone="blue" dot>Updates {preview.summary.updated}</Badge>
            <Badge tone="neutral" dot>Unchanged {preview.summary.skipped}</Badge>
            <Badge tone={preview.summary.errors ? 'red' : 'neutral'} dot>Errors {preview.summary.errors}</Badge>
            {preview.newColumns.length ? <Badge tone="violet">New columns: {preview.newColumns.join(', ')}</Badge> : null}
          </div>
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr><th>Row</th><th>Action</th><th>Record</th><th>Changes</th><th>Issues</th></tr>
              </thead>
              <tbody>
                {preview.rows.map((row) => (
                  <tr key={`${row.rowNumber}-${row.recordId || ''}`}>
                    <td className="mono text-[11.5px]">{row.rowNumber}</td>
                    <td><Badge tone={ACTION_TONE[row.action]}>{ACTION_LABEL[row.action]}</Badge></td>
                    <td className="max-w-[220px] truncate">{row.label || row.recordId || '—'}</td>
                    <td className="max-w-[360px]">
                      {row.changes?.length ? (
                        <div className="text-[11.5px]">
                          {row.changes.slice(0, 4).map((change) => (
                            <div key={change.field} className="truncate">
                              <span className="faint">{change.label}:</span> {String(change.from ?? '—').slice(0, 24)} → {String(change.to ?? '—').slice(0, 24)}
                            </div>
                          ))}
                          {row.changes.length > 4 ? <div className="faint">+{row.changes.length - 4} more</div> : null}
                        </div>
                      ) : <span className="faint text-[11.5px]">No field changes</span>}
                    </td>
                    <td className="max-w-[240px]">
                      {[...(row.errors || []), ...(row.warnings || [])].slice(0, 3).map((message, index) => (
                        <div key={index} className="text-[11.5px]" style={{ color: index < row.errors.length ? 'var(--red)' : 'var(--amber)' }}>{message}</div>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {preview.truncated ? <div className="table-footer text-[11.5px] faint">Showing the first 200 rows of the file.</div> : null}
        </Card>
      ) : null}

      {result ? (
        <Card className="mt-4">
          <CardHeader title="Import complete" subtitle="Every change was written in one transaction, and each record has an audit entry." />
          <div className="p-4 pt-2">
            <div className="flex flex-wrap gap-2">
              <Badge tone="green" dot><CheckCircle2 size={12} /> Created {result.summary.created}</Badge>
              <Badge tone="blue" dot>Updated {result.summary.updated}</Badge>
              <Badge tone="neutral" dot>Skipped {result.summary.skipped}</Badge>
              <Badge tone={result.summary.errors ? 'red' : 'neutral'} dot>Errors {result.summary.errors}</Badge>
            </div>
            {result.newColumns?.length ? <p className="mt-3 text-[12px] muted">New custom columns: {result.newColumns.join(', ')}</p> : null}
            {result.errors?.length ? (
              <div className="mt-3">
                <div className="mb-1 flex items-center gap-1.5 text-[12px]" style={{ color: 'var(--amber)' }}><AlertTriangle size={13} /> Rows that were not written</div>
                {result.errors.map((row) => (
                  <div key={row.rowNumber} className="text-[11.5px] muted">Row {row.rowNumber}: {row.errors[0]}</div>
                ))}
              </div>
            ) : null}
            <div className="mt-4 flex gap-2">
              {navigate ? <button type="button" className="btn btn-sm" onClick={() => navigate('assessments')}>Open Assessment Records</button> : null}
              <button type="button" className="btn btn-sm" onClick={() => setResult(null)}>Import another file</button>
            </div>
          </div>
        </Card>
      ) : null}

      {isAdmin && imports.length ? (
        <Card className="mt-4">
          <CardHeader title="Import history" subtitle="Newest first · every upload and reimport, with what it changed" action={<History size={14} className="faint" />} />
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>File</th>
                  <th>Sheet</th>
                  <th className="text-right">Rows</th>
                  <th className="text-right">Imported</th>
                  <th className="text-right">Duplicates</th>
                  <th className="text-right">Invalid</th>
                  <th>When</th>
                </tr>
              </thead>
              <tbody>
                {imports.slice(0, 12).map((item) => (
                  <tr key={item.id}>
                    <td className="max-w-[280px]"><div className="truncate" title={item.fileName}>{item.fileName}</div></td>
                    <td className="text-[11.5px] faint">{item.sheetName || '—'}</td>
                    <td className="mono text-right text-[11.5px]">{item.rowCount ?? '—'}</td>
                    <td className="mono text-right text-[11.5px]">{item.importedCount ?? '—'}</td>
                    <td className="mono text-right text-[11.5px]">{item.duplicateCount ?? '—'}</td>
                    <td className="mono text-right text-[11.5px]">{item.invalidCount ?? '—'}</td>
                    <td className="whitespace-nowrap text-[11.5px] faint">{new Date(item.createdAt).toLocaleString('en-GB')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ) : null}

      <div className="mt-4 flex items-start gap-2 rounded-[10px] px-3 py-2.5 text-[12px]" style={{ background: 'var(--panel-2)', color: 'var(--text-2)' }}>
        <FileSpreadsheet size={14} className="mt-0.5 flex-none" />
        <div>
          Workbook values are always validated on the server: PO Date must be a real date, financial fields must be numeric, and Cost Type is only
          classified when it reads CAPEX or OPEX. A row that fails validation is reported and left out — it is never written partially.
          The worksheet is detected automatically from its column headings, so the first sheet is not assumed.
        </div>
      </div>
    </div>
  )
}
