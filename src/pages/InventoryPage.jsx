import { useCallback, useEffect, useMemo, useState } from 'react'
import { Columns3, Download, FileSpreadsheet, FileText, Plus, Table2, UploadCloud, X } from 'lucide-react'
import InventoryTable from '../components/InventoryTable'
import SourceRecordsTable from '../components/SourceRecordsTable'
import AssessmentEditor from '../components/AssessmentEditor'
import DownloadDataDialog from '../components/DownloadDataDialog'
import DownloadColumnsDialog from '../components/DownloadColumnsDialog'
import { CustomColumnDialog, ManageColumnsDialog } from '../components/CustomColumnDialogs'
import { PageHeader } from '../components/ui'
import { downloadBudgetColumns, downloadBudgetExcel, downloadBudgetRecord, downloadBudgetSource } from '../lib/downloads'
import { api } from '../lib/api'
import { formatDate } from '../lib/format'
import { useAuth } from '../auth/AuthContext'
import BudgetControlCenter from '../components/BudgetControlCenter'
import BudgetFinancialHighlights from '../components/BudgetFinancialHighlights'

/**
 * Budget (formerly Asset Inventory).
 *
 * The register view maps stored source values to the fixed Budget Sheet
 * columns. Records can be selected for bulk export or downloaded individually.
 */
export default function InventoryPage({ assets, dataset, settings, onSelect, notify, refreshKey = 0, onChanged }) {
  const { isAdmin } = useAuth()
  const [view, setView] = useState('records')
  const [selectedIds, setSelectedIds] = useState(() => new Set())
  const [columns, setColumns] = useState([])
  const [sourceColumns, setSourceColumns] = useState([])
  const [searchTerm, setSearchTerm] = useState('')
  const [columnFilters, setColumnFilters] = useState({})
  const [editingId, setEditingId] = useState(null)
  const [creating, setCreating] = useState(false)
  const [columnModal, setColumnModal] = useState(false)
  const [manageModal, setManageModal] = useState(false)
  const [downloadOpen, setDownloadOpen] = useState(false)
  const [columnDownloadOpen, setColumnDownloadOpen] = useState(false)
  const [recordDownload, setRecordDownload] = useState(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [busy, setBusy] = useState('')
  const [budgetType, setBudgetType] = useState('CAPEX')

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
    if (scope === 'filtered' && !searchTerm && !Object.keys(columnFilters).length) {
      notify?.('Apply a search or column filter to export filtered records')
      return
    }
    setBusy(scope)
    try {
      const result = await downloadBudgetExcel(scope, { ids, search: searchTerm, columnFilters, costType: budgetType })
      notify?.(`${result.count || 0} record${result.count === 1 ? '' : 's'} exported to ${result.filename}`)
      if (scope === 'selected') setSelectedIds(new Set())
    } catch (err) {
      notify?.(err.message)
    } finally {
      setBusy('')
    }
  }

  const exportColumns = async (columnKeys) => {
    if (busy || !columnKeys.length) return
    setBusy('column')
    try {
      const result = await downloadBudgetColumns(columnKeys, { ids: [...selectedIds], search: searchTerm, columnFilters, costType: budgetType })
      notify?.(`${result.count || 0} record${result.count === 1 ? '' : 's'} exported for ${columnKeys.length} column${columnKeys.length === 1 ? '' : 's'} to ${result.filename}`)
    } finally {
      setBusy('')
    }
  }

  const downloadData = async (format) => {
    const result = await downloadBudgetSource(format, { search: searchTerm, columnFilters, costType: budgetType })
    notify?.(`${result.count || 0} Budget record${result.count === 1 ? '' : 's'} downloaded as ${result.filename}`)
  }

  return (
    <div className="fade-in">
      <div className="budget-type-tabs" role="tablist" aria-label="Budget type">
        {['CAPEX', 'OPEX'].map((type) => (
          <button key={type} type="button" role="tab" aria-selected={budgetType === type} className={budgetType === type ? 'active' : ''} onClick={() => { setBudgetType(type); setSelectedIds(new Set()); setCreating(false) }}>
            <span>{type}</span><small>{type === 'CAPEX' ? 'Capital expenditure' : 'Operating expenditure'}</small>
          </button>
        ))}
      </div>

      <BudgetFinancialHighlights costType={budgetType} refreshKey={refreshKey} notify={notify} />

      <div className="budget-annual-stack">
        <BudgetControlCenter costType={budgetType} notify={notify} onChanged={afterChange} refreshKey={refreshKey} />
      </div>

      <PageHeader
        className="budget-page-header mt-4"
        title="Budget"
        description={`Budget for “${dataset.fileName}” · ${dataset.sheetName}. Standard Budget columns appear first, followed by supported custom fields and year-wise quarter columns. Missing values display as “-”.`}
        actions={null}
      />

      <div className="budget-records-toolbar budget-header-actions">
        <div className="budget-view-tabs" role="tablist" aria-label="Budget view">
          <button type="button" role="tab" aria-selected={view === 'records'} className={`btn btn-sm rounded-none border-0 ${view === 'records' ? 'btn-primary' : ''}`} onClick={() => setView('records')}><Table2 size={13} /> Records</button>
          <button type="button" role="tab" aria-selected={view === 'summary'} className={`btn btn-sm rounded-none border-0 ${view === 'summary' ? 'btn-primary' : ''}`} onClick={() => setView('summary')}>Summary</button>
        </div>
        <div className="budget-toolbar-actions">
          <button type="button" className="btn btn-primary budget-action-primary" onClick={() => { setView('records'); setCreating(true) }}><Plus size={14} /> Add row</button>
          <button type="button" className="btn budget-action" onClick={() => setColumnModal(true)}><Columns3 size={14} /> Add column</button>
          <button type="button" className="btn budget-action" onClick={() => setManageModal(true)} disabled={!columns.length} title={!columns.length ? 'No columns are available to manage' : 'Manage visible Budget columns'}>Manage columns</button>
          <button type="button" className="btn budget-action" onClick={() => exportExcel('all')} disabled={Boolean(busy)} title="Export all Budget records"><Download size={14} /> Export all</button>
          <button type="button" className="btn budget-action" onClick={() => setDownloadOpen(true)} disabled={Boolean(busy)} title="Download Budget records in a selected format"><Download size={14} /> Download</button>
          <button type="button" className="btn budget-action" onClick={() => exportExcel('filtered')} disabled={Boolean(busy) || (!searchTerm && !Object.keys(columnFilters).length)} title={searchTerm || Object.keys(columnFilters).length ? 'Export records matching active filters' : 'Search or filter first to export a filtered set'}><FileSpreadsheet size={14} /> Export filtered</button>
          <button type="button" className="btn budget-action" onClick={() => setColumnDownloadOpen(true)} disabled={Boolean(busy) || !sourceColumns.length} title={!sourceColumns.length ? 'No source columns are available' : 'Download selected Budget columns'}><Columns3 size={14} /> Download by column</button>
        </div>
      </div>

      {selectedIds.size ? (
        <div className="recycle-bulkbar" role="region" aria-label="Selected records">
          <span>{selectedIds.size} record{selectedIds.size === 1 ? '' : 's'} selected</span>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="btn btn-sm btn-primary" onClick={() => exportExcel('selected')} disabled={Boolean(busy)}><Download size={13} /> {busy === 'selected' ? 'Exporting…' : 'Export selected'}</button>
            <button type="button" className="btn btn-sm" onClick={() => setSelectedIds(new Set())}><X size={13} /> Clear selection</button>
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
          costType={budgetType}
          onSearchTerm={setSearchTerm}
          onFiltersChange={setColumnFilters}
          onColumnsChange={setSourceColumns}
          onEdit={setEditingId}
          onDownloadRecord={setRecordDownload}
          reloadKey={reloadKey}
          canEdit={isAdmin}
          creating={creating}
          onCancelCreate={() => setCreating(false)}
          onCreated={() => { setCreating(false); afterChange() }}
          onChanged={afterChange}
          onSelect={(id) => { const asset = assetById.get(id); if (asset) onSelect?.(asset) }}
        />
      ) : (
        <InventoryTable assets={assets} dataset={dataset} settings={settings} onSelect={onSelect} notify={notify} title="Budget records" />
      )}

      <p className="mt-3 flex items-center gap-1.5 text-[11px] faint"><UploadCloud size={12} /> Source imported {formatDate(dataset.importedAt)} · {dataset.headers.length} columns mapped to {Object.keys(dataset.mapping).length} fields.</p>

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
      <DownloadDataDialog
        open={downloadOpen}
        onClose={() => setDownloadOpen(false)}
        onDownload={downloadData}
        title="Download Budget Data"
        formats={[
          { value: 'xlsx', label: 'Excel', extension: '.xlsx', Icon: FileSpreadsheet },
          { value: 'pdf', label: 'PDF', extension: '.pdf', Icon: FileText },
        ]}
      />
      <DownloadColumnsDialog
        open={columnDownloadOpen}
        columns={sourceColumns}
        onClose={() => setColumnDownloadOpen(false)}
        onDownload={exportColumns}
      />
      <DownloadDataDialog
        open={Boolean(recordDownload)}
        onClose={() => setRecordDownload(null)}
        onDownload={(format) => downloadBudgetRecord(recordDownload.id, format, recordDownload.projectId)}
        title="Download Budget Record"
        description="Choose your preferred download format."
        formats={[
          { value: 'xlsx', label: 'Excel', extension: '.xlsx', Icon: FileSpreadsheet },
          { value: 'pdf', label: 'PDF', extension: '.pdf', Icon: FileText },
        ]}
      />
    </div>
  )
}
