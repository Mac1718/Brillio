import { useCallback, useEffect, useState } from 'react'
import { Download, FolderOpen, RefreshCw } from 'lucide-react'
import { Badge, Card, CardHeader, EmptyState, PageHeader } from '../components/ui'
import { api, toQueryString } from '../lib/api'
import { downloadBlob } from '../lib/downloads'

const MODULES = [
  { value: '', label: 'All modules' },
  { value: 'assessments', label: 'Budget imports' },
  { value: 'software', label: 'SAM imports' },
]

const KIND_LABEL = { import: 'Import', 'sam-import': 'SAM import', upload: 'Upload' }

const formatBytes = (bytes) => {
  const value = Number(bytes) || 0
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${(value / (1024 * 1024)).toFixed(1)} MB`
}

const formatWhen = (value) => {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })
}

/**
 * The source workbook behind each import, kept on the server so an import can
 * be traced back and downloaded again. Listing and downloading both need the
 * session cookie, so a file cannot be fetched by guessing an address.
 */
export default function Uploads() {
  const [moduleFilter, setModuleFilter] = useState('')
  const [data, setData] = useState({ items: [] })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [downloading, setDownloading] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      setData(await api.get(`/files${toQueryString({ module: moduleFilter, limit: 200 })}`))
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }, [moduleFilter])

  useEffect(() => { load() }, [load])

  const download = async (file) => {
    setDownloading(file.id)
    setError('')
    try {
      await downloadBlob(`/files/${file.id}`, { fallback: file.originalName })
    } catch (err) {
      setError(err.message)
    } finally {
      setDownloading('')
    }
  }

  return (
    <div className="fade-in">
      <PageHeader
        title="Uploaded Files"
        description="The source workbook kept for every import, with its original filename, size and upload time."
        actions={<button type="button" className="btn" onClick={load} disabled={loading}><RefreshCw size={14} className={loading ? 'spin' : ''} /> Refresh</button>}
      />

      <Card className="mb-4">
        <div className="filter-bar">
          <select className="input input-auto" value={moduleFilter} onChange={(event) => setModuleFilter(event.target.value)}>
            {MODULES.map((module) => <option key={module.value} value={module.value}>{module.label}</option>)}
          </select>
        </div>
      </Card>

      {error ? <div className="card p-4 text-[12.5px]" style={{ color: 'var(--red)' }}>{error}</div> : null}

      {!error && !loading && !data.items.length ? (
        <Card>
          <EmptyState
            icon={FolderOpen}
            title="No uploaded files yet"
            description="Workbooks appear here after an Excel or SAM import, and stay available after the records they created are deleted."
          />
        </Card>
      ) : null}

      {data.items.length ? (
        <Card>
          <CardHeader
            title={`${data.items.length} file${data.items.length === 1 ? '' : 's'}`}
            subtitle="Newest first. Downloads keep the original filename and require an administrator or manager session."
          />
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr><th>File</th><th>Module</th><th>Type</th><th>Size</th><th>Uploaded</th><th /></tr>
              </thead>
              <tbody>
                {data.items.map((file) => (
                  <tr key={file.id}>
                    <td className="max-w-[320px] truncate text-[12px]" title={file.originalName}>{file.originalName}</td>
                    <td><Badge tone={file.module === 'software' ? 'violet' : 'blue'}>{file.module === 'software' ? 'SAM' : 'Budget'}</Badge></td>
                    <td className="whitespace-nowrap text-[11.5px] muted">{KIND_LABEL[file.kind] || file.kind}</td>
                    <td className="whitespace-nowrap text-[11.5px] mono">{formatBytes(file.sizeBytes)}</td>
                    <td className="whitespace-nowrap text-[11.5px] mono">{formatWhen(file.createdAt)}</td>
                    <td className="text-right">
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => download(file)}
                        disabled={downloading === file.id}
                      >
                        <Download size={13} /> {downloading === file.id ? 'Saving…' : 'Download'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ) : null}
    </div>
  )
}
