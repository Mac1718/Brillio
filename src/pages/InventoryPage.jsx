import { useCallback, useEffect, useMemo, useState } from 'react'
import { Columns3, Download, FileSpreadsheet, Pencil, Table2, UploadCloud, X } from 'lucide-react'
import InventoryTable from '../components/InventoryTable'
import SourceRecordsTable from '../components/SourceRecordsTable'
import AssessmentEditor from '../components/AssessmentEditor'
import { CustomColumnDialog, ManageColumnsDialog } from '../components/CustomColumnDialogs'
import { PageHeader } from '../components/ui'
import { downloadBudgetColumn, downloadBudgetExcel } from '../lib/downloads'
import { api } from '../lib/api'
import { formatCurrency, formatDate } from '../lib/format'

/**
 * Budget (formerly Asset Inventory).
 *
 * The register view reads the database through /api/assessments/source, so it
 * shows every stored column, the custom columns and the year-wise periods.
 * Records can be selected individually or by page and exported to Excel in
 * three scopes: the selection, the current search result, or the whole module.
 */
export default function InventoryPage({ assets, dataset, settings, onSelect, notify, refreshKey = 0, onChanged }) {
  const [view, setView] = useState('records')
  const [selectedIds, setSelectedIds] = useState(() => new Set())
  const [columns, setColumns] = useState([])
  const [sourceColumns, setSourceColumns] = useState([])
  const [selectedColumnKey, setSelectedColumnKey] = useState('')
  const [searchTerm, setSearchTerm] = useState('')
  const [editingId, setEditingId] = useState(null)
  const [columnModal, setColumnModal] = useState(false)
  const [manageModal, setManageModal] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const [busy, setBusy] = useState('')

  useEffect(() => {
    if (sourceColumns.some((column) => column.key === selectedColumnKey)) return
    setSelectedColumnKey(sourceColumns.find((column) => column.label === 'Department')?.key || sourceColumns[0]?.key || '')
  }, [sourceColumns, selectedColumnKey])

  const totalValue = assets.reduce((sum, asset) => sum + (Number.isFinite(asset.price) ? asset.price : 0), 0)
  const assetById = useMemo(() => new Map(assets.filter((asset) => asset.id).map((asset) => [asset.id, asset])), [assets])

  const loadColumns = useCallback(async () => {
    try {
      const data = await api.get('/custom-fields?module=assessments')
      setColumns(data.items || [])
    } catch {
      setColumns([])
    }
  }, [])

  useEffect(() => {
    loadColumns()
  }, [loadColumns, refreshKey])

  const afterChange = () => {
    setReloadKey((value) => value + 1)
    loadColumns()
    onChanged?.()
  }

  const toggleSelected = (id) =>
    setSelectedIds((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const toggleAllPage = (ids) =>
    setSelectedIds((current) => {
      const next = new Set(current)
      if (ids.every((id) => next.has(id))) ids.forEach((id) => next.delete(id))
      else ids.forEach((id) => next.add(id))
      return next
    })

  const exportExcel = async (scope) => {
    if (busy) return
    const ids = [...selectedIds]
    if (scope === 'selected' && !ids.length) {
      notify?.('Select at least one record to export')
      return
    }
    if (scope === 'filtered' && !searchTerm) {
      notify?.('Enter a search to export filtered records')
      return
    }
    setBusy(scope)
    try {
      const result = await downloadBudgetExcel(scope, { ids, search: searchTerm })
      notify?.(`${result.count || 0} record${result.count === 1 ? '' : 's'} exported to ${result.filename}`)
      if (scope === 'selected') setSelectedIds(new Set())
    } catch (err) {
      notify?.(err.message)
    } finally {
      setBusy('')
    }
  }

  const exportColumn = async () => {
    if (busy || !selectedColumnKey) return
    const selectedColumn = sourceColumns.find((column) => column.key === selectedColumnKey)
    if (!selectedColumn) return
    setBusy('column')
    try {
      const result = await downloadBudgetColumn(selectedColumnKey, { ids: [...selectedIds], search: searchTerm })
      notify?.(`${result.count || 0} record${result.count === 1 ? '' : 's'} exported for ${selectedColumn.label} to ${result.filename}`)
    } catch (err) {
      notify?.(err.message)
    } finally {
      setBusy('')
    }
  }

  return (
    <div className="fade-in">
      <PageHeader
        title="Budget"
        description={`Budget register for “${dataset.fileName}” · ${dataset.sheetName}. Imported columns stay in their original order, with missing supported fields, custom columns and FY forecast values appended. Year-specific quarter amounts retain their year for analytics. Missing values display as “-”.`}
        actions={
          <>
            <div className="inline-flex overflow-hidden rounded-[8px] border" style={{ borderColor: 'var(--border)' }} role="tablist" aria-label="Budget view">
              <button
                type="button"
                role="tab"
                aria-selected={view === 'records'}
                className={`btn btn-sm rounded-none border-0 ${view === 'records' ? 'btn-primary' : ''}`}
                onClick={() => setView('records')}
              >
                <Table2 size={13} /> Records
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={view === 'summary'}
                className={`btn btn-sm rounded-none border-0 ${view === 'summary' ? 'btn-primary' : ''}`}
                onClick={() => setView('summary')}
              >
                Summary
              </button>
            </div>
            <button type="button" className="btn" onClick={() => setColumnModal(true)}>
              <Columns3 size={14} /> Add column
            </button>
            <button type="button" className="btn" onClick={() => setManageModal(true)} disabled={!columns.length}>
              Manage columns
            </button>
            <button type="button" className="btn" onClick={() => exportExcel('all')} disabled={Boolean(busy)}>
              <Download size={14} /> Export all
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => exportExcel('filtered')}
              disabled={Boolean(busy) || !searchTerm}
              title={searchTerm ? `Export the ${searchTerm} results` : 'Search first to export a filtered set'}
            >
              <FileSpreadsheet size={14} /> Export filtered
            </button>
            <label className="flex items-center gap-2 text-[12px] faint">
              <span>Download column</span>
              <select
                className="select w-auto max-w-[190px]"
                value={selectedColumnKey}
                onChange={(event) => setSelectedColumnKey(event.target.value)}
                aria-label="Select Budget column to download"
              >
                {sourceColumns.map((column) => (
                  <option key={column.key} value={column.key}>{column.label}</option>
                ))}
              </select>
            </label>
            <button type="button" className="btn" onClick={exportColumn} disabled={Boolean(busy) || !selectedColumnKey}>
              <Download size={14} /> {busy === 'column' ? 'Downloading…' : `Download ${sourceColumns.find((column) => column.key === selectedColumnKey)?.label || 'column'}`}
            </button>
          </>
        }
      />

      <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[
          { label: 'Records', value: assets.length },
          { label: 'With purchase price', value: assets.filter((a) => Number.isFinite(a.price)).length },
          { label: 'Assigned', value: assets.filter((a) => a.employee).length },
          { label: 'Purchase value', value: formatCurrency(totalValue, settings.currency) },
        ].map((item) => (
          <div key={item.label} className="card px-4 py-3">
            <div className="text-[11.5px] font-medium uppercase tracking-[0.05em] faint">{item.label}</div>
            <div className="mono mt-1 text-[19px] font-semibold tracking-[-0.02em]">{item.value}</div>
          </div>
        ))}
      </div>

      {selectedIds.size ? (
        <div className="recycle-bulkbar" role="region" aria-label="Selected records">
          <span>
            {selectedIds.size} record{selectedIds.size === 1 ? '' : 's'} selected
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="btn btn-sm btn-primary" onClick={() => exportExcel('selected')} disabled={Boolean(busy)}>
              <Download size={13} /> {busy === 'selected' ? 'Exporting…' : 'Export selected'}
            </button>
            <button type="button" className="btn btn-sm" onClick={() => setSelectedIds(new Set())}>
              <X size={13} /> Clear selection
            </button>
          </div>
        </div>
      ) : null}

      {view === 'records' ? (
        <SourceRecordsTable
          settings={settings}
          fileName={dataset.fileName}
          selectedIds={selectedIds}
          onToggleSelected={toggleSelected}
          onToggleAllPage={toggleAllPage}
          onSearchTerm={setSearchTerm}
          onColumnsChange={setSourceColumns}
          onEdit={setEditingId}
          reloadKey={reloadKey}
          onSelect={(id) => {
            const asset = assetById.get(id)
            if (asset) onSelect?.(asset)
          }}
        />
      ) : (
        <InventoryTable assets={assets} dataset={dataset} settings={settings} onSelect={onSelect} notify={notify} title="Budget records" />
      )}

      <p className="mt-3 flex items-center gap-1.5 text-[11px] faint">
        <UploadCloud size={12} /> Source imported {formatDate(dataset.importedAt)} · {dataset.headers.length} columns mapped to {Object.keys(dataset.mapping).length} fields.
      </p>

      {editingId ? (
        <AssessmentEditor
          key={editingId}
          recordId={editingId}
          columns={columns}
          notify={notify}
          onClose={() => setEditingId(null)}
          onSaved={() => {
            setEditingId(null)
            afterChange()
          }}
        />
      ) : null}

      {columnModal ? (
        <CustomColumnDialog
          module="assessments"
          notify={notify}
          onClose={() => setColumnModal(false)}
          onSaved={() => {
            setColumnModal(false)
            afterChange()
          }}
        />
      ) : null}

      {manageModal ? (
        <ManageColumnsDialog
          columns={columns}
          module="assessments"
          notify={notify}
          onClose={() => setManageModal(false)}
          onChanged={afterChange}
        />
      ) : null}
    </div>
  )
}
