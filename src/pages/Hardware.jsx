import { useCallback, useEffect, useMemo, useState } from 'react'
import { Cable, HardDrive, Laptop, Monitor, Mouse, PcCase, Pencil, Printer, Search, Server, Tablet } from 'lucide-react'
import { Card, CardHeader, PageHeader, SectionTitle } from '../components/ui'
import AssessmentEditor from '../components/AssessmentEditor'
import { deviceInventory } from '../lib/analytics'
import { formatDate } from '../lib/format'
import { api } from '../lib/api'

const ICONS = {
  Desktop: PcCase,
  Laptop,
  Monitor,
  Printer,
  'Hard Disk': HardDrive,
  SSD: HardDrive,
  Keyboard: Mouse,
  Mouse,
  Server,
  Tablet,
  'Docking Station': Cable,
}

/** Blank values are shown as "-"; nothing is invented or written back. */
const show = (value) => (value == null || String(value).trim() === '' ? <span className="faint">-</span> : value)

/**
 * Hardware Components.
 *
 * A focused register of the fields that IT asset management actually uses.
 * Every row can be edited in place through the same record editor as Budget,
 * so a component that was imported from Excel stays correctable.
 */
export default function Hardware({ assets, settings, notify, onChanged }) {
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('all')
  const [editing, setEditing] = useState(null)
  const [columns, setColumns] = useState([])

  const inventory = deviceInventory(assets)
  const categories = useMemo(
    () => [...new Set(assets.map((asset) => asset.categoryRaw || asset.category).filter(Boolean))].sort(),
    [assets],
  )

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
  }, [loadColumns])

  const rows = useMemo(() => {
    const term = search.trim().toLowerCase()
    return assets.filter((asset) => {
      if (category !== 'all' && (asset.categoryRaw || asset.category) !== category) return false
      if (!term) return true
      return [asset.name, asset.assetId, asset.serial, asset.brand, asset.model, asset.employee, asset.department]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(term)
    })
  }, [assets, search, category])

  return (
    <div className="fade-in">
      <PageHeader
        title="Hardware Components"
        description="Components recorded in the asset register, with the fields used for assignment, warranty and replacement decisions."
      />

      <SectionTitle hint="Derived from the category column">Component counts</SectionTitle>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
        {Object.entries(inventory).map(([label, count]) => {
          const Icon = ICONS[label] || HardDrive
          return (
            <div key={label} className="card flex items-center gap-3 p-3.5">
              <span className="grid h-9 w-9 flex-none place-items-center rounded-[9px]" style={{ background: 'var(--panel-2)', color: 'var(--text-2)' }}>
                <Icon size={16} strokeWidth={1.8} />
              </span>
              <div className="min-w-0">
                <div className="truncate text-[11.5px] font-medium uppercase tracking-[0.05em] faint">{label}</div>
                <div className="mono text-[18px] font-semibold leading-tight">{count}</div>
              </div>
            </div>
          )
        })}
      </div>

      <div className="mt-4">
        <Card>
          <CardHeader
            title="Components"
            subtitle="Name, category, manufacturer, model, serial number, quantity, purchase and warranty dates, status, assignment and remarks."
            action={
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-[200px]">
                  <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-3)' }} />
                  <input
                    className="input pl-9"
                    placeholder="Search component, serial, model…"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    aria-label="Search hardware components"
                  />
                </div>
                <select className="select w-auto" value={category} onChange={(event) => setCategory(event.target.value)} aria-label="Filter by category">
                  <option value="all">All categories</option>
                  {categories.map((option) => <option key={option} value={option}>{option}</option>)}
                </select>
              </div>
            }
          />
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Component</th>
                  <th>Category</th>
                  <th>Manufacturer</th>
                  <th>Model</th>
                  <th>Serial number</th>
                  <th className="text-right">Qty</th>
                  <th>Purchased</th>
                  <th>Warranty expiry</th>
                  <th>Status</th>
                  <th>Assigned to</th>
                  <th>Remarks</th>
                  <th className="text-right">Edit</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((asset) => (
                  <tr key={asset.uid}>
                    <td>
                      <div className="max-w-[200px] truncate font-medium">{show(asset.name)}</div>
                      <div className="mono max-w-[200px] truncate text-[10.5px] faint">{asset.assetId || '-'}</div>
                    </td>
                    <td>{show(asset.categoryRaw || asset.category)}</td>
                    <td>{show(asset.brand)}</td>
                    <td className="max-w-[160px] truncate">{show(asset.model)}</td>
                    <td className="mono max-w-[150px] truncate">{show(asset.serial)}</td>
                    <td className="mono text-right">{asset.units ?? '-'}</td>
                    <td className="mono text-[11.5px] muted">{asset.purchaseDate ? formatDate(asset.purchaseDate) : '-'}</td>
                    <td className="mono text-[11.5px] muted">{asset.warrantyEnd ? formatDate(asset.warrantyEnd) : '-'}</td>
                    <td>{show(asset.statusRaw || asset.status)}</td>
                    <td className="max-w-[170px] truncate">
                      {asset.employee ? (
                        <>
                          <div>{asset.employee}</div>
                          {asset.department ? <div className="text-[10.5px] faint">{asset.department}</div> : null}
                        </>
                      ) : (
                        <span className="faint">{asset.department || '-'}</span>
                      )}
                    </td>
                    <td className="max-w-[200px] truncate">{show(asset.raw?.remarks || asset.notes)}</td>
                    <td className="text-right">
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => setEditing(asset.raw)}
                        title="Edit component"
                        aria-label={`Edit ${asset.name}`}
                        disabled={!asset.id}
                      >
                        <Pencil size={13} />
                      </button>
                    </td>
                  </tr>
                ))}
                {!rows.length ? (
                  <tr>
                    <td colSpan={12} className="py-10 text-center">
                      <p className="text-[13px] font-medium">{assets.length ? 'No components match these filters' : 'No hardware records yet'}</p>
                      <p className="mt-1 text-[11.5px] faint">
                        {assets.length ? 'Clear the search or choose all categories.' : 'Import a register in Excel Center to see components here.'}
                      </p>
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
          <div className="border-t px-5 py-3 text-[11.5px] faint">
            {rows.length} of {assets.length} records
          </div>
        </Card>
      </div>

      {editing ? (
        <AssessmentEditor
          record={editing}
          recordId={editing.id}
          columns={columns}
          notify={notify}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null)
            onChanged?.()
          }}
        />
      ) : null}
    </div>
  )
}
