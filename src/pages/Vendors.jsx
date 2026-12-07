import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  Building2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  FileDown,
  Globe2,
  Mail,
  MapPin,
  Pencil,
  Phone,
  Plus,
  Trash2,
  User,
  X,
} from 'lucide-react'
import WorldMap from '../components/WorldMap'
import { Badge, Card, CardHeader, EmptyState, PageHeader } from '../components/ui'
import { api } from '../lib/api'
import { useConfirm } from '../components/ConfirmDialog'
import { downloadSelectionZip } from '../lib/downloads'
import { useAuth } from '../auth/AuthContext'

const EMPTY_FORM = {
  name: '',
  city: '',
  state: '',
  country: '',
  address: '',
  contactPerson: '',
  email: '',
  phone: '',
  category: '',
  notes: '',
}

const filled = (values) =>
  Object.fromEntries(Object.keys(EMPTY_FORM).map((key) => [key, values?.[key] == null ? '' : String(values[key])]))

const vendorErrorMessage = (error) =>
  error?.status >= 500 && error.requestId
    ? `${error.message} (Reference: ${error.requestId})`
    : error?.message || 'The vendor request could not be completed.'

// "Singapore, Singapore, Singapore" reads badly; repeated place parts are shown
// once while the distinct parts keep their order.
const placeLabel = (...parts) => {
  const seen = new Set()
  return parts
    .map((part) => String(part || '').trim())
    .filter((part) => {
      const key = part.toLowerCase()
      if (!part || seen.has(key)) return false
      seen.add(key)
      return true
    })
    .join(', ')
}

const filenameFrom = (disposition, fallback) => {
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition || '')?.[1]
  const plain = /filename="([^"]+)"/i.exec(disposition || '')?.[1]
  if (encoded) {
    try {
      return decodeURIComponent(encoded)
    } catch {
      return plain || fallback
    }
  }
  return plain || fallback
}

function VendorForm({ initial, onClose, onSaved, notify }) {
  const [form, setForm] = useState(filled(initial))
  const [errors, setErrors] = useState({})
  const [formError, setFormError] = useState('')
  const [busy, setBusy] = useState(false)
  const isEdit = Boolean(initial?.id)

  const set = (key) => (event) => {
    setForm((prev) => ({ ...prev, [key]: event.target.value }))
    setErrors((prev) => ({ ...prev, [key]: undefined }))
  }

  const submit = async (event) => {
    event.preventDefault()
    setBusy(true)
    setFormError('')
    try {
      const original = filled(initial)
      const payload = isEdit
        ? Object.fromEntries(Object.entries(form).filter(([key, value]) => value !== original[key]))
        : form
      const result = isEdit ? await api.patch(`/vendors/${initial.id}`, payload) : await api.post('/vendors', payload)
      notify?.(isEdit ? 'Vendor updated' : 'Vendor added')
      onSaved?.(result?.item || null)
    } catch (error) {
      if (error.fields) setErrors(error.fields)
      setFormError(vendorErrorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-label={isEdit ? 'Edit vendor' : 'Add vendor'}>
      <div className="modal">
        <div className="modal-head">
          <h3>{isEdit ? 'Edit Vendor' : 'Add Vendor'}</h3>
          <button type="button" className="btn btn-sm" onClick={onClose}>Close</button>
        </div>
        <form onSubmit={submit} className="modal-body" noValidate>
          <div className="form-grid">
            <label className="field span-2">
              <span className="field-label">Vendor / company name *</span>
              <input className="input" value={form.name} onChange={set('name')} placeholder="Chennai Systems Pvt Ltd" />
              {errors.name ? <span className="field-error">{errors.name}</span> : null}
            </label>
            <label className="field">
              <span className="field-label">City *</span>
              <input className="input" value={form.city} onChange={set('city')} placeholder="Chennai" />
              {errors.city ? <span className="field-error">{errors.city}</span> : null}
            </label>
            <label className="field">
              <span className="field-label">State / region</span>
              <input className="input" value={form.state} onChange={set('state')} placeholder="Tamil Nadu" />
              {errors.state ? <span className="field-error">{errors.state}</span> : null}
            </label>
            <label className="field">
              <span className="field-label">Country</span>
              <input className="input" value={form.country} onChange={set('country')} placeholder="India" list="vendor-countries" />
              <span className="field-hint">Used to place the vendor on the world map.</span>
            </label>
            <label className="field">
              <span className="field-label">Category</span>
              <input className="input" value={form.category} onChange={set('category')} placeholder="Hardware, AMC, Services" />
            </label>
            <label className="field span-2">
              <span className="field-label">Address</span>
              <input className="input" value={form.address} onChange={set('address')} placeholder="Street, area, postal code" />
            </label>
            <label className="field">
              <span className="field-label">Contact person</span>
              <input className="input" value={form.contactPerson} onChange={set('contactPerson')} />
            </label>
            <label className="field">
              <span className="field-label">Email</span>
              <input className="input" type="email" value={form.email} onChange={set('email')} />
              {errors.email ? <span className="field-error">{errors.email}</span> : null}
            </label>
            <label className="field">
              <span className="field-label">Phone</span>
              <input className="input" value={form.phone} onChange={set('phone')} />
            </label>
            <label className="field span-2">
              <span className="field-label">Notes</span>
              <textarea className="input textarea" rows={3} value={form.notes} onChange={set('notes')} />
            </label>
          </div>

          <datalist id="vendor-countries">
            {['India', 'United States', 'United Kingdom', 'Singapore', 'United Arab Emirates', 'Canada', 'Australia', 'Germany', 'Netherlands', 'Japan'].map(
              (country) => (
                <option key={country} value={country} />
              ),
            )}
          </datalist>

          {formError ? <div className="auth-error">{formError}</div> : null}

          <div className="modal-actions">
            <button type="button" className="btn" onClick={onClose}>Cancel</button>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? 'Saving…' : isEdit ? 'Save changes' : 'Add vendor'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

const SORT_OPTIONS = [
  { value: 'name', label: 'Vendor name' },
  { value: 'city', label: 'City' },
  { value: 'country', label: 'Country' },
  { value: 'status', label: 'Status' },
  { value: 'updated', label: 'Recently updated' },
]

function VendorDrawer({ vendorId, onClose, onOpenProfile, onExport, onEdit, isAdmin, pdfBusy }) {
  const [state, setState] = useState({ loading: true, error: '', data: null })

  useEffect(() => {
    if (!vendorId) return undefined
    let cancelled = false
    setState({ loading: true, error: '', data: null })
    api
      .get(`/vendors/${vendorId}`)
      .then((data) => {
        if (!cancelled) setState({ loading: false, error: '', data })
      })
      .catch((error) => {
        if (!cancelled) setState({ loading: false, error: vendorErrorMessage(error), data: null })
      })
    return () => {
      cancelled = true
    }
  }, [vendorId])

  if (!vendorId) return null
  const vendor = state.data?.item
  const location = state.data?.location

  return (
    <aside className="vendor-drawer" role="dialog" aria-label="Vendor details panel">
      <div className="vendor-drawer-head">
        <span className="vendor-drawer-kicker">
          <MapPin size={12} /> Vendor details
        </span>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Close vendor panel">
          <X size={15} />
        </button>
      </div>

      {state.loading ? <div className="vendor-drawer-loading"><div className="map-spinner" /> Loading vendor…</div> : null}
      {state.error ? <div className="vendor-drawer-error">{state.error}</div> : null}

      {vendor ? (
        <div className="vendor-drawer-body">
          <div className="vendor-drawer-title">
            <h3>{vendor.name}</h3>
            <div className="vendor-drawer-meta">
              <span className="mono">{vendor.id}</span>
              {vendor.status ? (
                <Badge tone={vendor.status === 'active' ? 'green' : 'neutral'}>{vendor.status === 'active' ? 'Active' : 'Inactive'}</Badge>
              ) : null}
              {vendor.category ? <Badge tone="neutral">{vendor.category}</Badge> : null}
            </div>
          </div>

          <section className="vendor-drawer-section">
            <h4>Location</h4>
            <p>{vendor.address || 'Street address not recorded'}</p>
            <p>
              {placeLabel(vendor.city, vendor.state, location?.country || vendor.country) || 'No location recorded'}
              {vendor.postalCode ? ` · ${vendor.postalCode}` : ''}
            </p>
            {location ? (
              <p className="vendor-drawer-note">
                <MapPin size={11} /> Placed at city level · {Number(location.latitude).toFixed(3)}, {Number(location.longitude).toFixed(3)}
              </p>
            ) : (
              <p className="vendor-drawer-note is-warning">City could not be resolved to coordinates</p>
            )}
          </section>

          <section className="vendor-drawer-section">
            <h4>Contact</h4>
            <div className="vendor-drawer-contact">
              <span><User size={12} /> {vendor.contactPerson || 'Not recorded'}</span>
              <span><Mail size={12} /> {vendor.email || 'Not recorded'}</span>
              <span><Phone size={12} /> {vendor.phone || 'Not recorded'}</span>
            </div>
          </section>

          <section className="vendor-drawer-section">
            <h4>Assets & contracts</h4>
            <div className="vendor-drawer-stats">
              <div><span>Assessments</span><strong>{vendor.assessmentCount ?? 0}</strong></div>
              <div><span>Licences</span><strong>{vendor.softwareCount ?? 0}</strong></div>
              <div><span>Documents</span><strong>{state.data?.documents?.length ?? 0}</strong></div>
            </div>
            {state.data?.software?.length ? (
              <ul className="vendor-drawer-list">
                {state.data.software.slice(0, 4).map((licence) => (
                  <li key={licence.id}>
                    <span>{licence.name}</span>
                    <span className="faint">{placeLabel(licence.licenceType, licence.expiryDate ? `expires ${licence.expiryDate}` : '') || '—'}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="vendor-drawer-note">No licences or contracts linked yet.</p>
            )}
          </section>

          {state.data?.documents?.length ? (
            <section className="vendor-drawer-section">
              <h4>Documents</h4>
              <ul className="vendor-drawer-list">
                {state.data.documents.slice(0, 4).map((document) => (
                  <li key={document.id}>
                    <span>{document.fileName}</span>
                    <span className="faint">{document.rows ? `${document.rows} rows` : 'import'}</span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <div className="vendor-drawer-actions">
            <button type="button" className="btn btn-primary btn-sm" onClick={() => onOpenProfile(vendor)}>
              View full profile
            </button>
            <button type="button" className="btn btn-sm" onClick={() => onExport(vendor)} disabled={pdfBusy === vendor.id}>
              <FileDown size={13} /> {pdfBusy === vendor.id ? 'Preparing…' : 'Export PDF'}
            </button>
            {isAdmin ? (
              <button type="button" className="btn btn-sm" onClick={() => onEdit(vendor)}>
                <Pencil size={13} /> Edit
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

    </aside>
  )
}

export default function Vendors({ notify }) {
  const { isAdmin } = useAuth()
  const [items, setItems] = useState([])
  const [countries, setCountries] = useState([])
  const [unresolved, setUnresolved] = useState([])
  const [unresolvedBudget, setUnresolvedBudget] = useState([])
  const [budgetLocations, setBudgetLocations] = useState([])
  const [totals, setTotals] = useState(null)
  const [search, setSearch] = useState('')
  const [selectedCountry, setSelectedCountry] = useState(null)
  const [expandedId, setExpandedId] = useState(null)
  const [editing, setEditing] = useState(null)
  const [pdfBusy, setPdfBusy] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [selectedIds, setSelectedIds] = useState(() => new Set())
  const [bulkPdfBusy, setBulkPdfBusy] = useState(false)
  const [detailId, setDetailId] = useState(null)

  // Server pagination / sorting / status filter for the results panel.
  const [list, setList] = useState({ items: [], page: 1, pages: 1, total: 0 })
  const [page, setPage] = useState(1)
  const [pageSize] = useState(8)
  const [sort, setSort] = useState('city')
  const [dir, setDir] = useState('asc')
  const [statusFilter, setStatusFilter] = useState('all')
  const [listLoading, setListLoading] = useState(true)
  const listRequest = useRef(0)

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      // The full master list is loaded once so the globe can place every real
      // coordinate; the results panel pages through the same data on the server.
      const data = await api.get('/vendors')
      setItems(data.items)
      setSelectedIds((current) => {
        if (!current.size) return current
        const present = new Set(data.items.map((vendor) => vendor.id))
        const next = new Set([...current].filter((id) => present.has(id)))
        return next.size === current.size ? current : next
      })
      setCountries(data.countries || [])
      setUnresolved(data.unresolvedLocations || [])
      setUnresolvedBudget(data.unresolvedBudgetLocations || [])
      setBudgetLocations(data.budgetLocations || [])
      setTotals(data.totals || null)
    } catch (err) {
      setError(vendorErrorMessage(err))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  // New vendors created by an assessment import appear without a manual refresh.
  useEffect(() => {
    const refresh = () => load()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [load])

  // If the selected country no longer exists (its last vendor moved or was
  // deleted), the scope closes instead of showing an empty, stale country.
  useEffect(() => {
    if (!selectedCountry) return
    const stillExists = countries.some((country) => country.code === selectedCountry.code)
    if (!stillExists && !loading) setSelectedCountry(null)
  }, [countries, selectedCountry, loading])

  const term = search.trim().toLowerCase()

  const inCountry = useCallback(
    (location) => Boolean(selectedCountry) && location?.countryCode === selectedCountry.code,
    [selectedCountry],
  )

  // Vendors that belong to the selected country. This is the same set the
  // globe highlights, so the panel and the map never disagree.
  const scopedVendors = useMemo(
    () => (selectedCountry ? items.filter((vendor) => inCountry(vendor.location)) : items),
    [items, selectedCountry, inCountry],
  )

  // Raw city spellings for the server-side city filter; the country's own
  // resolved spellings are all included so a scope never drops a vendor.
  const scopeCities = useMemo(
    () => (selectedCountry ? [...new Set(scopedVendors.map((vendor) => String(vendor.city || '').trim()).filter(Boolean))] : []),
    [scopedVendors, selectedCountry],
  )

  // Server-side list query, scoped to the selected country by its real city
  // names so paging always matches what the globe shows.
  useEffect(() => {
    if (loading) return undefined
    const requestId = (listRequest.current += 1)
    const params = new URLSearchParams()
    params.set('page', String(page))
    params.set('pageSize', String(pageSize))
    params.set('sort', sort)
    params.set('dir', dir)
    if (term) params.set('search', search.trim())
    if (statusFilter !== 'all') params.set('status', statusFilter)
    if (scopeCities.length) params.set('cities', scopeCities.join(','))

    setListLoading(true)
    api
      .get(`/vendors/list?${params.toString()}`)
      .then((data) => {
        if (listRequest.current !== requestId) return
        setList({ items: data.items || [], page: data.page || 1, pages: data.pages || 1, total: data.total || 0 })
      })
      .catch((err) => {
        if (listRequest.current !== requestId) return
        notify?.(vendorErrorMessage(err))
      })
      .finally(() => {
        if (listRequest.current === requestId) setListLoading(false)
      })
    return undefined
  }, [loading, page, pageSize, sort, dir, term, search, statusFilter, scopeCities, notify])

  // Any filter change returns to the first page.
  useEffect(() => {
    setPage(1)
  }, [sort, dir, statusFilter, term, selectedCountry])

  const selectCountry = useCallback((country) => {
    setSearch('')
    setSelectedCountry(country || null)
    setPage(1)
  }, [])

  const resetScope = useCallback(() => {
    setSearch('')
    setSelectedCountry(null)
  }, [])

  const exportPdf = async (vendor) => {
    if (pdfBusy) return
    setPdfBusy(vendor.id)
    try {
      const response = await fetch(`/api/vendors/${vendor.id}/pdf`, { credentials: 'include' })
      if (!response.ok) {
        let message = `PDF export failed (${response.status})`
        try {
          const payload = await response.json()
          if (payload?.error) message = payload.error
        } catch {
          /* the response was not JSON */
        }
        throw new Error(message)
      }
      const blob = await response.blob()
      const filename = filenameFrom(response.headers.get('Content-Disposition'), `${vendor.name}.pdf`)
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = filename
      document.body.appendChild(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 5000)
      notify?.(`Vendor PDF downloaded · ${filename}`)
    } catch (err) {
      notify?.(err.message || 'Could not export this vendor as a PDF')
    } finally {
      setPdfBusy(null)
    }
  }

  const confirm = useConfirm()

  const remove = async (vendor) => {
    const approved = await confirm({
      title: 'Move to Recycle Bin?',
      recordName: vendor.name,
      recordMeta: [vendor.city, vendor.state, vendor.country].filter(Boolean).join(', '),
      description:
        'This vendor disappears from the vendor list and the globe. It stays in the Recycle Bin for 72 hours; restoring it re-links the assessments and licences that pointed to it.',
    })
    if (!approved) return
    try {
      const result = await api.delete(`/vendors/${vendor.id}`)
      notify?.(`Vendor moved to the Recycle Bin${result.detachedAssessments ? ` · ${result.detachedAssessments} linked record(s) kept for restore` : ''}`)
      if (expandedId === vendor.id) setExpandedId(null)
      if (detailId === vendor.id) setDetailId(null)
      load()
    } catch (err) {
      notify?.(vendorErrorMessage(err))
    }
  }

  const toggleSelected = (id) => {
    setSelectedIds((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const allVisibleSelected = list.items.length > 0 && list.items.every((vendor) => selectedIds.has(vendor.id))

  const toggleAllVisible = () => {
    setSelectedIds((current) => {
      const next = new Set(current)
      if (list.items.every((vendor) => next.has(vendor.id))) list.items.forEach((vendor) => next.delete(vendor.id))
      else list.items.forEach((vendor) => next.add(vendor.id))
      return next
    })
  }

  const bulkDownload = async () => {
    const ids = [...selectedIds]
    if (!ids.length || bulkPdfBusy) return
    setBulkPdfBusy(true)
    try {
      const result = await downloadSelectionZip('vendors', ids, 'Selected_Vendors.zip')
      notify?.(`${result.count || ids.length} vendor PDF${ids.length === 1 ? '' : 's'} downloaded as ${result.filename}`)
    } catch (err) {
      notify?.(vendorErrorMessage(err))
    } finally {
      setBulkPdfBusy(false)
    }
  }

  const bulkRemove = async () => {
    const ids = [...selectedIds]
    if (!ids.length) return
    const approved = await confirm({
      title: 'Move to Recycle Bin?',
      recordName: `${ids.length} selected vendor${ids.length === 1 ? '' : 's'}`,
      description:
        'The selected vendors disappear from the vendor list and the globe. They stay in the Recycle Bin for 72 hours and can be restored together, with their links, from there.',
      confirmLabel: `Move ${ids.length} to Recycle Bin`,
    })
    if (!approved) return
    try {
      const result = await api.post('/vendors/bulk-delete', { ids })
      notify?.(
        `${result.deleted} vendor${result.deleted === 1 ? '' : 's'} moved to the Recycle Bin${
          result.detachedAssessments ? ` · ${result.detachedAssessments} linked record(s) kept for restore` : ''
        }`,
      )
      setSelectedIds(new Set())
      if (ids.includes(expandedId)) setExpandedId(null)
      load()
    } catch (err) {
      notify?.(vendorErrorMessage(err))
    }
  }

  const withoutLocation = useMemo(() => items.filter((vendor) => !vendor.hasLocation), [items])
  const unresolvedVendors = useMemo(() => items.filter((vendor) => vendor.hasLocation && !vendor.location), [items])
  const unmappedCount = withoutLocation.length + unresolvedVendors.length

  const totalVendors = totals?.vendors ?? items.length

  // Everything the country panel shows is derived from the selected country's
  // own records: counts, assets and categories are never stored or invented.
  const countryIntel = useMemo(() => {
    if (!selectedCountry) return null
    const vendorsHere = scopedVendors
    const categories = [...new Set(vendorsHere.map((vendor) => String(vendor.category || '').trim()).filter(Boolean))]
    return {
      vendorCount: vendorsHere.length,
      activeCount: vendorsHere.filter((vendor) => vendor.status === 'active').length,
      assetCount: vendorsHere.reduce((sum, vendor) => sum + (Number(vendor.assetCount) || 0), 0),
      locationCount: new Set(vendorsHere.map((vendor) => vendor.location?.key).filter(Boolean)).size,
      categories,
      topVendors: [...vendorsHere].sort((a, b) => (b.assetCount || 0) - (a.assetCount || 0)).slice(0, 5),
    }
  }, [scopedVendors, selectedCountry])

  const breadcrumb = [
    { label: 'World', active: !selectedCountry, onClick: resetScope },
    selectedCountry ? { label: selectedCountry.name, active: true, onClick: () => selectCountry(selectedCountry) } : null,
  ].filter(Boolean)

  const handleSaved = (vendor) => {
    setEditing(null)
    load()
    const code = vendor?.location?.countryCode
    if (code) {
      const country = countries.find((entry) => entry.code === code)
      if (country) setSelectedCountry({ code: country.code, name: country.name, vendorCount: country.vendorCount })
    }
  }

  const openVendor = useCallback(
    (vendor) => {
      setDetailId(vendor.id)
      const code = vendor.location?.countryCode
      if (code && selectedCountry?.code !== code) {
        const country = countries.find((entry) => entry.code === code)
        if (country) setSelectedCountry({ code: country.code, name: country.name, vendorCount: country.vendorCount })
      }
    },
    [countries, selectedCountry],
  )

  const openProfile = (vendor) => {
    setDetailId(null)
    setExpandedId(vendor.id)
    window.requestAnimationFrame(() => {
      document.querySelector(`[data-vendor-id="${vendor.id}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    })
  }

  const unmappedEntries = useMemo(
    () => [
      ...withoutLocation.map((vendor) => ({ vendor, name: vendor.name, city: '', state: '', reason: 'No city recorded' })),
      ...unresolvedVendors.map((vendor) => ({
        vendor,
        name: vendor.name,
        city: vendor.city,
        state: vendor.state,
        reason: 'City could not be resolved to coordinates',
      })),
    ],
    [withoutLocation, unresolvedVendors],
  )

  return (
    <div className="fade-in">
      <PageHeader
        title="Vendor Directory"
        description="A country-level view of the vendor network. Search a country or vendor, open a country to read its vendor profile, and open any vendor without leaving the map."
        actions={
          isAdmin ? (
            <button type="button" className="btn btn-primary" onClick={() => setEditing({ ...EMPTY_FORM })}>
              <Plus size={15} /> Add vendor
            </button>
          ) : null
        }
      />

      <div className="gi-stats">
        {[
          { label: 'Vendors', value: totalVendors },
          { label: 'Countries', value: totals?.countries ?? countries.length, onClick: selectedCountry ? resetScope : undefined },
          { label: 'Cities', value: totals?.cities ?? 0 },
          { label: 'Active', value: totals?.active ?? 0 },
          { label: 'Inactive', value: totals?.inactive ?? 0 },
          { label: 'Unmapped', value: unmappedCount },
        ].map((stat) => (
          <button
            key={stat.label}
            type="button"
            className={`gi-stat ${stat.onClick ? 'is-action' : ''}`}
            onClick={stat.onClick}
            disabled={!stat.onClick}
          >
            <span className="gi-stat-label">{stat.label}</span>
            <strong className="gi-stat-value">{stat.value}</strong>
          </button>
        ))}
      </div>

      <div className="gi-shell">
        <Card className="overflow-hidden gi-globe-card">
          <div className="gi-globe-head">
            <nav className="gi-breadcrumb" aria-label="Map location">
              <button
                type="button"
                className="gi-back"
                onClick={resetScope}
                disabled={!selectedCountry}
                aria-label="Back to the global view"
              >
                <ArrowLeft size={13} />
              </button>
              {breadcrumb.map((crumb, index) => (
                <span key={`${crumb.label}-${index}`} className="gi-crumb-group">
                  {index ? <span className="gi-crumb-sep">›</span> : null}
                  <button type="button" className={`gi-crumb ${crumb.active ? 'is-current' : ''}`} onClick={crumb.onClick}>
                    {crumb.label}
                  </button>
                </span>
              ))}
            </nav>
            <div className="gi-scope-meta">
              <span className="mono">{selectedCountry ? scopedVendors.length : totalVendors}</span>
              vendors in view
              <button type="button" className="btn btn-sm" onClick={resetScope} disabled={!selectedCountry && !search}>
                Reset
              </button>
            </div>
          </div>

          <div className="gi-map">
            <WorldMap
              countries={countries}
              vendors={items}
              recordLocations={budgetLocations}
              selectedCountry={selectedCountry}
              onSelectCountry={selectCountry}
              onSelectVendor={openVendor}
              searchTerm={search}
              onSearchChange={setSearch}
            />
          </div>

          <div className="gi-chips">
            <div className="vendor-chip-label">
              <Globe2 size={12} /> Vendors by country
            </div>
            <div className="flex flex-wrap gap-1.5">
              {countries.map((country) => (
                <button
                  key={country.code}
                  type="button"
                  className={`chip ${selectedCountry?.code === country.code ? 'on' : ''}`}
                  onClick={() =>
                    selectCountry(
                      selectedCountry?.code === country.code
                        ? null
                        : { code: country.code, name: country.name, vendorCount: country.vendorCount },
                    )
                  }
                >
                  {country.name} · {country.vendorCount}
                </button>
              ))}
              {!countries.length && !loading ? <span className="text-[12px] faint">No mapped countries yet.</span> : null}
            </div>
          </div>

          {unmappedEntries.length || unresolvedBudget.length ? (
            <div className="unmapped-vendors">
              <div className="unmapped-vendors-head">
                <span className="inline-flex items-center gap-1.5">
                  <MapPin size={13} /> Unmapped locations
                </span>
                <span className="mono faint">{unmappedEntries.length + unresolvedBudget.length}</span>
              </div>
              <p className="unmapped-vendors-note">
                These vendors have no usable coordinates yet, so they are never invented onto the map. Add a city (and country where the name
                repeats) and the marker appears automatically.
              </p>
              <div className="flex flex-wrap gap-1.5">
                {unmappedEntries.map((entry) => (
                  <button
                    key={`${entry.name}-${entry.city}`}
                    type="button"
                    className="chip"
                    onClick={() => (isAdmin ? setEditing(entry.vendor) : openVendor(entry.vendor))}
                    title={entry.reason}
                  >
                    {entry.name}
                    {entry.city ? ` · ${entry.city}` : ''}
                  </button>
                ))}
                {unresolvedBudget.map((entry) => (
                  <span
                    key={`budget-${entry.location}`}
                    className="chip"
                    title="This Budget Location could not be matched to real coordinates, so it is not plotted."
                  >
                    {entry.location} · {entry.recordCount} record{entry.recordCount === 1 ? '' : 's'}
                  </span>
                ))}
              </div>
            </div>
          ) : null}
        </Card>

        <div className="gi-results">
          {selectedCountry && countryIntel ? (
            <aside className="gi-country-panel" aria-label={`${selectedCountry.name} vendor details`}>
              <div className="gi-country-head">
                <span className="gi-country-kicker">Country details</span>
                <button type="button" className="gi-country-close" onClick={resetScope} aria-label="Close country panel">
                  <X size={14} />
                </button>
              </div>

              <div className="gi-country-title">
                <h3>{selectedCountry.name}</h3>
                <span className="gi-country-code mono">{selectedCountry.code}</span>
              </div>

              <div className="gi-country-stats">
                <div>
                  <span>Vendors</span>
                  <strong>{countryIntel.vendorCount}</strong>
                </div>
                <div>
                  <span>Active</span>
                  <strong>{countryIntel.activeCount}</strong>
                </div>
                <div>
                  <span>Assets</span>
                  <strong>{countryIntel.assetCount}</strong>
                </div>
                <div>
                  <span>Locations</span>
                  <strong>{countryIntel.locationCount}</strong>
                </div>
              </div>

              <div className="gi-country-block">
                <div className="gi-country-label">Vendor categories</div>
                <div className="gi-country-cats">
                  {countryIntel.categories.length ? (
                    countryIntel.categories.slice(0, 5).map((category) => (
                      <span key={category} className="gi-country-cat">
                        {category}
                      </span>
                    ))
                  ) : (
                    <span className="gi-country-empty">No categories recorded</span>
                  )}
                  {countryIntel.categories.length > 5 ? (
                    <span className="gi-country-cat">+{countryIntel.categories.length - 5} more</span>
                  ) : null}
                </div>
              </div>

              <div className="gi-country-block">
                <div className="gi-country-label">
                  Vendors <span className="mono">{countryIntel.vendorCount}</span>
                </div>
                <div className="gi-country-vendors">
                  {countryIntel.topVendors.map((vendor) => (
                    <button key={vendor.id} type="button" className="gi-country-vendor" onClick={() => openVendor(vendor)}>
                      <span className={`gi-country-vendor-dot ${vendor.status === 'active' ? 'is-active' : ''}`} />
                      <span className="gi-country-vendor-name">{vendor.name}</span>
                      <span className="gi-country-vendor-meta">{vendor.city || '—'}</span>
                    </button>
                  ))}
                  {countryIntel.vendorCount > countryIntel.topVendors.length ? (
                    <p className="gi-country-more">All {countryIntel.vendorCount} vendors are listed below.</p>
                  ) : null}
                </div>
              </div>
            </aside>
          ) : null}

          <Card>
            <CardHeader
              title={selectedCountry ? `Vendors in ${selectedCountry.name}` : 'Vendor directory'}
              subtitle={`${list.total} record${list.total === 1 ? '' : 's'}${term ? ` matching “${search.trim()}”` : ''}${
                selectedCountry ? ` · ${countryIntel?.locationCount ?? 0} locations` : ''
              }`}
              action={
                <div className="gi-list-tools">
                  <select className="input gi-select" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)} aria-label="Filter by vendor status">
                    <option value="all">All statuses</option>
                    <option value="active">Active only</option>
                    <option value="inactive">Inactive only</option>
                  </select>
                  <select className="input gi-select" value={`${sort}:${dir}`} onChange={(event) => {
                    const [nextSort, nextDir] = event.target.value.split(':')
                    setSort(nextSort)
                    setDir(nextDir)
                  }} aria-label="Sort vendors">
                    {SORT_OPTIONS.map((option) => (
                      <option key={`${option.value}:asc`} value={`${option.value}:asc`}>{option.label} ↑</option>
                    ))}
                    {SORT_OPTIONS.map((option) => (
                      <option key={`${option.value}:desc`} value={`${option.value}:desc`}>{option.label} ↓</option>
                    ))}
                  </select>
                </div>
              }
            />

            {isAdmin && selectedIds.size ? (
              <div className="vendor-bulkbar">
                <span><strong>{selectedIds.size}</strong> selected</span>
                <div className="ml-auto flex flex-wrap items-center gap-2">
                  <button type="button" className="btn btn-sm" onClick={bulkDownload} disabled={bulkPdfBusy}>
                    <FileDown size={13} /> {bulkPdfBusy ? 'Preparing PDFs…' : 'Download selected as PDF'}
                  </button>
                  <button type="button" className="btn btn-sm" onClick={() => setSelectedIds(new Set())}>Clear</button>
                  <button type="button" className="btn btn-sm" onClick={bulkRemove} style={{ color: 'var(--red)' }}>
                    <Trash2 size={13} /> Delete selected
                  </button>
                </div>
              </div>
            ) : null}

            {isAdmin && list.items.length ? (
              <div className="vendor-selectall">
                <label>
                  <input type="checkbox" checked={allVisibleSelected} onChange={toggleAllVisible} />
                  Select all {list.items.length} on this page
                </label>
              </div>
            ) : null}

            <div className="vendor-list gi-vendor-list">
              {error ? <div className="p-4 text-[12px]" style={{ color: 'var(--red)' }}>{error}</div> : null}
              {listLoading ? (
                <div className="gi-list-loading"><div className="map-spinner" /> Loading vendors…</div>
              ) : null}
              {!listLoading && !list.items.length && !error ? (
                <EmptyState
                  icon={Building2}
                  title={
                    statusFilter !== 'all'
                      ? `No ${statusFilter} vendors here`
                      : term
                        ? 'No matching vendors'
                        : selectedCountry
                          ? 'No vendors in this country'
                          : 'No vendors yet'
                  }
                  description={
                    statusFilter !== 'all'
                      ? 'Vendors become active once an assessment or licence references them; switch back to all statuses to see every record.'
                      : term
                        ? 'Try a partial name, city, country, address or postal code.'
                        : 'Administrators can add the first vendor, or import assessments that reference existing vendors.'
                  }
                />
              ) : null}

              {list.items.map((vendor) => {
                const expanded = expandedId === vendor.id
                const located = Boolean(vendor.location)
                const country = vendor.location?.country || vendor.country
                return (
                  <div
                    key={vendor.id}
                    data-vendor-id={vendor.id}
                    className={`vendor-row ${expanded ? 'is-expanded' : ''}`}
                  >
                    {isAdmin ? (
                      <label className="vendor-cell-select">
                        <input
                          type="checkbox"
                          checked={selectedIds.has(vendor.id)}
                          onChange={() => toggleSelected(vendor.id)}
                          aria-label={`Select ${vendor.name}`}
                        />
                      </label>
                    ) : null}
                    <button
                      type="button"
                      className="vendor-row-main"
                      onClick={() => {
                        setExpandedId(expanded ? null : vendor.id)
                        openVendor(vendor)
                      }}
                      aria-expanded={expanded}
                    >
                      <div className="min-w-0 flex-1 text-left">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-[13px] font-semibold">{vendor.name}</span>
                          {vendor.category ? <Badge tone="neutral">{vendor.category}</Badge> : null}
                          {vendor.status ? (
                            <Badge tone={vendor.status === 'active' ? 'green' : 'neutral'}>{vendor.status === 'active' ? 'Active' : 'Inactive'}</Badge>
                          ) : null}
                          {vendor.hasLocation && !located ? <Badge tone="amber">Location unresolved</Badge> : null}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] muted">
                          <span className="inline-flex items-center gap-1">
                            <MapPin size={12} />
                            {vendor.hasLocation ? placeLabel(vendor.city, vendor.state, country) : <span className="faint">Location not provided</span>}
                          </span>
                          {vendor.contactPerson ? <span className="inline-flex items-center gap-1"><User size={12} /> {vendor.contactPerson}</span> : null}
                          {vendor.phone ? <span className="inline-flex items-center gap-1"><Phone size={12} /> {vendor.phone}</span> : null}
                          {vendor.email ? <span className="inline-flex items-center gap-1"><Mail size={12} /> {vendor.email}</span> : null}
                        </div>
                        {vendor.address ? <div className="mt-1 text-[11.5px] faint">{vendor.address}</div> : null}
                      </div>
                      <span className="flex-none faint" aria-hidden="true">
                        {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                      </span>
                    </button>

                    {expanded ? (
                      <div className="vendor-detail-grid">
                        <div><span>Vendor ID</span><strong className="mono">{vendor.id}</strong></div>
                        <div><span>Category</span><strong>{vendor.category || '—'}</strong></div>
                        <div><span>Contact person</span><strong>{vendor.contactPerson || '—'}</strong></div>
                        <div><span>Email</span><strong>{vendor.email || '—'}</strong></div>
                        <div><span>Phone</span><strong>{vendor.phone || '—'}</strong></div>
                        <div><span>Address</span><strong>{vendor.address || '—'}</strong></div>
                        <div><span>City / State</span><strong>{vendor.hasLocation ? `${vendor.city}, ${vendor.state}` : 'Not provided'}</strong></div>
                        <div><span>Country</span><strong>{country || 'Not provided'}</strong></div>
                        <div>
                          <span>Map position</span>
                          <strong>
                            {located
                              ? `${Number(vendor.location.latitude).toFixed(3)}, ${Number(vendor.location.longitude).toFixed(3)}`
                              : 'Not resolved'}
                          </strong>
                        </div>
                        <div><span>Linked assessments</span><strong>{vendor.assessmentCount ?? '—'}</strong></div>
                        <div><span>Linked licences</span><strong>{vendor.softwareCount ?? '—'}</strong></div>
                        <div><span>Notes</span><strong>{vendor.notes || '—'}</strong></div>
                        <div className="vendor-detail-actions">
                          <span>Vendor record</span>
                          <button type="button" className="btn btn-sm" onClick={() => exportPdf(vendor)} disabled={pdfBusy === vendor.id}>
                            <FileDown size={13} /> {pdfBusy === vendor.id ? 'Preparing PDF…' : 'Export PDF'}
                          </button>
                        </div>
                      </div>
                    ) : null}

                    <div className="vendor-row-actions">
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => exportPdf(vendor)}
                        aria-label={`Export ${vendor.name} as PDF`}
                        title="Export vendor record as PDF"
                        disabled={pdfBusy === vendor.id}
                      >
                        <FileDown size={14} />
                      </button>
                      {isAdmin ? (
                        <>
                          <button type="button" className="icon-btn" onClick={() => setEditing(vendor)} aria-label={`Edit ${vendor.name}`}>
                            <Pencil size={14} />
                          </button>
                          <button
                            type="button"
                            className="icon-btn"
                            onClick={() => remove(vendor)}
                            aria-label={`Delete ${vendor.name}`}
                            style={{ color: 'var(--red)' }}
                          >
                            <Trash2 size={14} />
                          </button>
                        </>
                      ) : null}
                    </div>
                  </div>
                )
              })}
            </div>

            <div className="gi-pager">
              <span className="faint">
                Page {list.page} of {list.pages} · {list.total} vendor{list.total === 1 ? '' : 's'}
              </span>
              <div className="flex items-center gap-1.5">
                <button type="button" className="icon-btn" onClick={() => setPage((current) => Math.max(1, current - 1))} disabled={list.page <= 1 || listLoading} aria-label="Previous page">
                  <ChevronLeft size={14} />
                </button>
                <button type="button" className="icon-btn" onClick={() => setPage((current) => Math.min(list.pages, current + 1))} disabled={list.page >= list.pages || listLoading} aria-label="Next page">
                  <ChevronRight size={14} />
                </button>
              </div>
            </div>
          </Card>
        </div>
      </div>

      <VendorDrawer
        vendorId={detailId}
        onClose={() => setDetailId(null)}
        onOpenProfile={openProfile}
        onExport={exportPdf}
        onEdit={(vendor) => {
          setDetailId(null)
          setEditing(vendor)
        }}
        isAdmin={isAdmin}
        pdfBusy={pdfBusy}
      />

      {editing ? (
        <VendorForm
          initial={editing}
          notify={notify}
          onClose={() => setEditing(null)}
          onSaved={handleSaved}
        />
      ) : null}
    </div>
  )
}
