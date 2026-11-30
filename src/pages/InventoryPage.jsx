import { useMemo, useState } from 'react'
import { Download, Table2, UploadCloud } from 'lucide-react'
import InventoryTable from '../components/InventoryTable'
import SourceRecordsTable from '../components/SourceRecordsTable'
import { PageHeader } from '../components/ui'
import { downloadAssets } from '../lib/exporter'
import { formatCurrency, formatDate } from '../lib/format'

export default function InventoryPage({ assets, dataset, settings, onSelect, notify }) {
  const [view, setView] = useState('records')
  const totalValue = assets.reduce((sum, asset) => sum + (Number.isFinite(asset.price) ? asset.price : 0), 0)
  const assetById = useMemo(() => new Map(assets.filter((asset) => asset.id).map((asset) => [asset.id, asset])), [assets])

  return (
    <div className="fade-in">
      <PageHeader
        title="Asset Inventory"
        description={`Every row from “${dataset.fileName}” · ${dataset.sheetName}. View Records shows every column of the imported sheet in its original order; Summary is the asset card view. Search, sort and open any record.`}
        actions={
          <>
            <div className="inline-flex overflow-hidden rounded-[8px] border" style={{ borderColor: 'var(--border)' }} role="tablist" aria-label="Asset inventory view">
              <button
                type="button"
                role="tab"
                aria-selected={view === 'records'}
                className={`btn btn-sm rounded-none border-0 ${view === 'records' ? 'btn-primary' : ''}`}
                onClick={() => setView('records')}
              >
                <Table2 size={13} /> View Records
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
            <button
              type="button"
              className="btn"
              onClick={() => {
                downloadAssets(assets, `it-asset-inventory-${new Date().toISOString().slice(0, 10)}.xlsx`)
                notify?.('Full inventory exported')
              }}
            >
              <Download size={14} /> Export all
            </button>
          </>
        }
      />

      <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[
          { label: 'Rows in dataset', value: assets.length },
          { label: 'With purchase price', value: assets.filter((a) => Number.isFinite(a.price)).length },
          { label: 'Assigned to someone', value: assets.filter((a) => a.employee).length },
          { label: 'Recorded purchase value', value: formatCurrency(totalValue, settings.currency) },
        ].map((item) => (
          <div key={item.label} className="card px-4 py-3">
            <div className="text-[11.5px] font-medium uppercase tracking-[0.05em] faint">{item.label}</div>
            <div className="mono mt-1 text-[19px] font-semibold tracking-[-0.02em]">{item.value}</div>
          </div>
        ))}
      </div>

      {view === 'records' ? (
        <SourceRecordsTable
          settings={settings}
          fileName={dataset.fileName}
          onSelect={(id) => {
            const asset = assetById.get(id)
            if (asset) onSelect?.(asset)
          }}
        />
      ) : (
        <InventoryTable assets={assets} dataset={dataset} settings={settings} onSelect={onSelect} notify={notify} title="All Assets" />
      )}

      <p className="mt-3 flex items-center gap-1.5 text-[11px] faint">
        <UploadCloud size={12} /> Source imported {formatDate(dataset.importedAt)} · {dataset.headers.length} columns mapped to {Object.keys(dataset.mapping).length} fields.
      </p>
    </div>
  )
}
