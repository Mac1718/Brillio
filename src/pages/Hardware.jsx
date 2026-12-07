import { useCallback, useEffect, useMemo, useState } from 'react'
import { Cable, Eye, HardDrive, Laptop, Monitor, Mouse, PcCase, Pencil, Plus, Printer, Search, Server, Tablet, Upload } from 'lucide-react'
import { Card, CardHeader, PageHeader, SectionTitle } from '../components/ui'
import HardwareEditor from '../components/HardwareEditor'
import { deviceInventory } from '../lib/analytics'
import { api } from '../lib/api'
import { useAuth } from '../auth/AuthContext'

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
const hasHardwareDetails = (asset) => [
  asset.serial, asset.brand, asset.model, asset.ram, asset.storage, asset.processor, asset.os, asset.assetStatus,
].some((value) => value != null && String(value).trim() !== '')

/**
 * Hardware Components.
 *
 * A focused register of the fields that IT asset management actually uses.
 * Rows are edited through the hardware editor only; budget values are managed
 * separately and are never shown or written here.
 */
export default function Hardware({ assets = [], notify, onChanged, onSelect, refreshKey = 0 }) {
  const { isAdmin } = useAuth()
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('all')
  const [editing, setEditing] = useState(null)
  const [hardwareRecords, setHardwareRecords] = useState([])
  const [error, setError] = useState('')

  const loadHardware = useCallback(async () => {
    try {
      const data = await api.get('/hardware')
      setHardwareRecords((data.items || []).map((item) => ({
        ...item,
        uid: `hardware-${item.id}`,
        hardwareOnly: true,
        units: item.quantity,
        status: item.assetStatus,
        categoryRaw: item.category,
        raw: { ...item, hardwareOnly: true },
      })))
      setError('')
    } catch (err) { setError(err.message) }
  }, [])

  useEffect(() => { loadHardware() }, [loadHardware, refreshKey])

  const rowsSource = useMemo(() => {
    const hardwareIdentity = new Set(hardwareRecords.flatMap((item) => [item.assetId, item.serial].filter(Boolean).map((value) => String(value).trim().toLowerCase())))
    const legacy = assets.filter((asset) => hasHardwareDetails(asset) && ![asset.assetId, asset.serial].filter(Boolean).some((value) => hardwareIdentity.has(String(value).trim().toLowerCase())))
    return [...legacy, ...hardwareRecords]
  }, [assets, hardwareRecords])

  const inventory = deviceInventory(rowsSource)
  const categories = useMemo(
    () => [...new Set(rowsSource.map((asset) => asset.categoryRaw || asset.category).filter(Boolean))].sort(),
    [rowsSource],
  )

  const rows = useMemo(() => {
    const term = search.trim().toLowerCase()
    return rowsSource.filter((asset) => {
      if (category !== 'all' && (asset.categoryRaw || asset.category) !== category) return false
      if (!term) return true
      return [asset.name, asset.assetId, asset.serial, asset.brand, asset.model, asset.employee, asset.department]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(term)
    })
  }, [rowsSource, search, category])

  const importHardware = async (event) => {
    const file = event.target.files?.[0]
    if (!file) return
    const form = new FormData()
    form.append('file', file)
    try {
      const result = await api.upload('/hardware/import', form)
      notify?.(`Imported ${result.imported} hardware record${result.imported === 1 ? '' : 's'}`)
      await loadHardware()
    } catch (err) { setError(err.message) }
    finally { event.target.value = '' }
  }

  return (
    <div className="fade-in">
      <PageHeader
        title="Hardware Components"
        description="Hardware components and their assignment, purchase and technical details."
        actions={isAdmin ? <div className="flex gap-2"><label className="btn cursor-pointer"><Upload size={14} /> Import Excel<input type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={importHardware} /></label><button type="button" className="btn btn-primary" onClick={() => setEditing({ hardwareOnly: true })}><Plus size={14} /> Add Hardware</button></div> : null}
      />

      {error ? <div className="card mb-4 p-3 text-[12px]" role="alert" style={{ color: 'var(--red)' }}>{error}</div> : null}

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
            subtitle="Name, category, manufacturer, model, serial number, quantity, purchase details, status, assignment and remarks."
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
                    <td className="mono text-[11.5px] muted">{asset.purchaseDate || '-'}</td>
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
                      <div className="flex justify-end gap-1">
                        <button type="button" className="icon-btn" onClick={() => onSelect?.(asset)} title="View component" aria-label={`View ${asset.name}`}>
                          <Eye size={13} />
                        </button>
                        {isAdmin ? <button
                          type="button"
                          className="icon-btn"
                          onClick={() => setEditing(asset.raw?.hardwareOnly ? asset.raw : { ...asset.raw, hardwareOnly: true })}
                          title="Edit component"
                          aria-label={`Edit ${asset.name}`}
                          disabled={!asset.id}
                        ><Pencil size={13} /></button> : null}
                      </div>
                    </td>
                  </tr>
                ))}
                {!rows.length ? (
                  <tr>
                    <td colSpan={11} className="py-10 text-center">
                      <p className="text-[13px] font-medium">{rowsSource.length ? 'No components match these filters' : 'No hardware records yet'}</p>
                      <p className="mt-1 text-[11.5px] faint">
                        {rowsSource.length ? 'Clear the search or choose all categories.' : 'Add hardware manually or import a hardware workbook.'}
                      </p>
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
          <div className="border-t px-5 py-3 text-[11.5px] faint">
            {rows.length} of {rowsSource.length} records
          </div>
        </Card>
      </div>

      {editing ? (
        <HardwareEditor
          record={editing}
          notify={notify}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null)
            if (editing.hardwareOnly || !editing.id) loadHardware()
            else onChanged?.()
          }}
        />
      ) : null}
    </div>
  )
}
