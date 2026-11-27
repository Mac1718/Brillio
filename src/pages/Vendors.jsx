import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Building2,
  ChevronDown,
  ChevronUp,
  FileDown,
  Globe2,
  Mail,
  MapPin,
  Pencil,
  Phone,
  Plus,
  Search,
  Trash2,
  User,
  X,
} from 'lucide-react'
import WorldMap from '../components/WorldMap'
import { Badge, Card, CardHeader, EmptyState, PageHeader } from '../components/ui'
import { api } from '../lib/api'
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

const keyOf = (value) =>
  value?.key ||
  value?.location?.key ||
  `${String(value?.city || '').trim().toLowerCase()}||${String(value?.state || '').trim().toLowerCase()}`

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
      const result = isEdit ? await api.patch(`/vendors/${initial.id}`, form) : await api.post('/vendors', form)
      notify?.(isEdit ? 'Vendor updated' : 'Vendor added')
      onSaved?.(result?.item || null)
    } catch (error) {
      if (error.fields) setErrors(error.fields)
      setFormError(error.message)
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

export default function Vendors({ notify }) {
  const { isAdmin } = useAuth()
  const [items, setItems] = useState([])
  const [cities, setCities] = useState([])
  const [countries, setCountries] = useState([])
  const [unresolved, setUnresolved] = useState([])
  const [totals, setTotals] = useState(null)
  const [search, setSearch] = useState('')
  const [selectedCity, setSelectedCity] = useState(null)
  const [selectedCountry, setSelectedCountry] = useState(null)
  const [expandedId, setExpandedId] = useState(null)
  const [focusVendorId, setFocusVendorId] = useState(null)
  const [focusPoint, setFocusPoint] = useState(null)
  const [editing, setEditing] = useState(null)
  const [pdfBusy, setPdfBusy] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [selectedIds, setSelectedIds] = useState(() => new Set())

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      // The full master list is loaded once so the globe and the vendor panel
      // stay in sync; filtering happens client-side.
      const data = await api.get('/vendors')
      setItems(data.items)
      // Selections survive a refresh only for vendors that still exist.
      setSelectedIds((current) => {
        if (!current.size) return current
        const present = new Set(data.items.map((vendor) => vendor.id))
        const next = new Set([...current].filter((id) => present.has(id)))
        return next.size === current.size ? current : next
      })
      setCities(data.cities || [])
      setCountries(data.countries || [])
      setUnresolved(data.unresolvedLocations || [])
      setTotals(data.totals || null)
    } catch (err) {
      setError(err.message)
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

  const locatedKeys = useMemo(() => new Set(cities.map((city) => city.key)), [cities])

  // If the selected city no longer exists (last vendor moved or deleted), the
  // panel closes instead of showing an empty, stale location.
  useEffect(() => {
    if (!selectedCity) return
    const stillExists = cities.some((city) => city.key === keyOf(selectedCity))
    if (!stillExists && !loading) setSelectedCity(null)
  }, [cities, selectedCity, loading])

  useEffect(() => {
    if (!selectedCountry) return
    const stillExists = countries.some((country) => country.code === selectedCountry.code)
    if (!stillExists && !loading) setSelectedCountry(null)
  }, [countries, selectedCountry, loading])

  const term = search.trim().toLowerCase()
  const matchesSearch = useCallback(
    (vendor) => {
      if (!term) return true
      return [
        vendor.name,
        vendor.city,
        vendor.state,
        vendor.country,
        vendor.location?.city,
        vendor.location?.state,
        vendor.location?.country,
        vendor.contactPerson,
        vendor.category,
        vendor.email,
        vendor.phone,
      ].some((value) => String(value || '').toLowerCase().includes(term))
    },
    [term],
  )

  // Searching a city or a vendor narrows to one city: select it so the globe
  // highlights and turns there, then show that city's vendor list.
  useEffect(() => {
    if (!term || loading) return
    const cityKeys = new Set(
      items.filter((vendor) => vendor.location && matchesSearch(vendor)).map((vendor) => vendor.location.key),
    )
    if (cityKeys.size !== 1) return
    const [onlyKey] = cityKeys
    if (!locatedKeys.has(onlyKey)) return
    const vendor = items.find((entry) => entry.location?.key === onlyKey)
    if (!vendor) return
    setSelectedCity((current) =>
      current && keyOf(current) === onlyKey
        ? current
        : {
            key: onlyKey,
            city: vendor.location.city,
            state: vendor.location.state,
            country: vendor.location.country,
            countryCode: vendor.location.countryCode,
            latitude: vendor.location.latitude,
            longitude: vendor.location.longitude,
          },
    )
  }, [term, items, locatedKeys, loading, matchesSearch])

  // Choosing a place explicitly clears the free-text search so the panel shows
  // that whole place rather than staying filtered by the previous query.
  const selectCity = useCallback((city) => {
    setSearch('')
    setSelectedCity(city)
    if (city) setSelectedCountry(null)
  }, [])

  const selectCountry = useCallback((country) => {
    setSearch('')
    setSelectedCountry(country)
    if (country) setSelectedCity(null)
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

  const remove = async (vendor) => {
    const where = vendor.hasLocation ? ` in ${vendor.city}` : ''
    if (!window.confirm(`Delete ${vendor.name}${where}? Existing assessments keep the vendor name but lose the link.`)) return
    try {
      const result = await api.delete(`/vendors/${vendor.id}`)
      notify?.(`Vendor deleted${result.detachedAssessments ? ` · ${result.detachedAssessments} assessments detached` : ''}`)
      if (expandedId === vendor.id) setExpandedId(null)
      load()
    } catch (err) {
      notify?.(err.message)
    }
  }

  const selectedKey = selectedCity ? keyOf(selectedCity) : null
  const countryItems = useMemo(
    () =>
      selectedCountry
        ? items.filter(
            (vendor) =>
              vendor.location?.countryCode === selectedCountry.code ||
              String(vendor.country || '').toLowerCase() === selectedCountry.name.toLowerCase(),
          )
        : items,
    [items, selectedCountry],
  )
  const cityVendors = useMemo(
    () => (selectedKey ? items.filter((vendor) => vendor.location?.key === selectedKey) : []),
    [items, selectedKey],
  )
  // Searching the selected city or state shows that city's full vendor list;
  // searching a vendor name filters within it.
  const cityTextMatch = useMemo(() => {
    if (!selectedCity || !term) return false
    return `${selectedCity.city} ${selectedCity.state}`.toLowerCase().includes(term)
  }, [selectedCity, term])
  const visibleVendors = useMemo(() => {
    const base = selectedKey ? cityVendors : countryItems
    return cityTextMatch ? base : base.filter(matchesSearch)
  }, [selectedKey, cityVendors, countryItems, matchesSearch, cityTextMatch])

  const visibleKeys = useMemo(() => {
    const keys = new Set()
    for (const vendor of visibleVendors) {
      if (vendor.location?.key) keys.add(vendor.location.key)
    }
    return keys
  }, [visibleVendors])

  const allVisibleSelected = visibleVendors.length > 0 && visibleVendors.every((vendor) => selectedIds.has(vendor.id))

  const toggleSelected = (id) => {
    setSelectedIds((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleAllVisible = () => {
    setSelectedIds((current) => {
      const next = new Set(current)
      if (visibleVendors.every((vendor) => next.has(vendor.id))) {
        visibleVendors.forEach((vendor) => next.delete(vendor.id))
      } else {
        visibleVendors.forEach((vendor) => next.add(vendor.id))
      }
      return next
    })
  }

  const bulkRemove = async () => {
    const ids = [...selectedIds]
    if (!ids.length) return
    if (!window.confirm(`Delete ${ids.length} selected vendor${ids.length === 1 ? '' : 's'}? Existing assessments keep the vendor name but lose the link.`)) return
    try {
      const result = await api.post('/vendors/bulk-delete', { ids })
      notify?.(
        `${result.deleted} vendor${result.deleted === 1 ? '' : 's'} deleted${
          result.detachedAssessments ? ` · ${result.detachedAssessments} assessments detached` : ''
        }`,
      )
      setSelectedIds(new Set())
      if (ids.includes(expandedId)) setExpandedId(null)
      load()
    } catch (err) {
      notify?.(err.message)
    }
  }

  const withoutLocation = useMemo(() => items.filter((vendor) => !vendor.hasLocation), [items])
  const unresolvedVendors = useMemo(
    () => items.filter((vendor) => vendor.hasLocation && !vendor.location),
    [items],
  )
  const unmappedCount = withoutLocation.length + unresolvedVendors.length

  const totalVendors = totals?.vendors ?? items.length
  const selectedCount = selectedKey ? cityVendors.length : countryItems.length
  const activeCities = useMemo(
    () => (selectedCountry ? cities.filter((city) => city.countryCode === selectedCountry.code) : cities),
    [cities, selectedCountry],
  )

  const handleSaved = (vendor) => {
    setEditing(null)
    load()
    const location = vendor?.location
    if (location) {
      setSelectedCountry(null)
      setSelectedCity({
        key: location.key,
        city: location.city,
        state: location.state,
        country: location.country,
        countryCode: location.countryCode,
        latitude: location.latitude,
        longitude: location.longitude,
      })
    }
  }

  const unmappedEntries = useMemo(
    () => [
      ...withoutLocation.map((vendor) => ({ name: vendor.name, city: '', state: '', reason: 'No city recorded' })),
      ...unresolvedVendors.map((vendor) => ({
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
        title="Vendors"
        description="Every vendor is placed on the global map from its own country, state and city. Select a country or city to see the vendors registered there, and export any vendor's complete record as a PDF."
        actions={
          isAdmin ? (
            <button type="button" className="btn btn-primary" onClick={() => setEditing({ ...EMPTY_FORM })}>
              <Plus size={15} /> Add vendor
            </button>
          ) : null
        }
      />

      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {[
          { label: 'Vendors', value: totalVendors },
          { label: 'Countries covered', value: totals?.countries ?? countries.length },
          { label: 'Cities covered', value: totals?.cities ?? cities.length },
          { label: 'Unmapped locations', value: unmappedCount },
        ].map((stat) => (
          <div key={stat.label} className="card px-4 py-3">
            <div className="text-[11.5px] font-medium uppercase tracking-[0.05em] faint">{stat.label}</div>
            <div className="mono mt-1 text-[19px] font-semibold tracking-[-0.02em]">{stat.value}</div>
          </div>
        ))}
      </div>

      <div className="grid gap-4 xl:grid-cols-[1.5fr_1fr] xl:items-start">
        <Card className="overflow-hidden">
          <CardHeader
            title="Global Vendor Network"
            subtitle={
              selectedCity
                ? `Showing ${placeLabel(selectedCity.city, selectedCity.country)} — select again to clear`
                : selectedCountry
                  ? `Showing all vendors in ${selectedCountry.name}`
                  : 'Drag the globe to explore; every vendor city is resolved automatically'
            }
            action={
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setSelectedCity(null)
                  setSelectedCountry(null)
                }}
                disabled={!selectedCity && !selectedCountry}
              >
                Reset
              </button>
            }
          />
          <div className="p-3 sm:p-5">
            <WorldMap
              cities={cities}
              vendors={items}
              selectedCity={selectedCity}
              onSelectCity={selectCity}
              selectedCountry={selectedCountry}
              onSelectCountry={selectCountry}
              onSelectVendor={(vendor) => {
                setFocusVendorId(vendor.id)
                setExpandedId(vendor.id)
              }}
              searchTerm={search}
              onSearchChange={setSearch}
              visibleKeys={visibleKeys}
              focusPoint={focusPoint}
            />

            {countries.length ? (
              <div className="mt-3">
                <div className="vendor-chip-label">
                  <Globe2 size={12} /> Countries
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {countries.map((country) => {
                    const active = selectedCountry?.code === country.code
                    return (
                      <button
                        key={country.code}
                        type="button"
                        className={`chip ${active ? 'on' : ''}`}
                        onClick={() =>
                          selectCountry(
                            active
                              ? null
                              : {
                                  code: country.code,
                                  name: country.name,
                                  vendorCount: country.vendorCount,
                                },
                          )
                        }
                      >
                        {country.name} · {country.vendorCount}
                      </button>
                    )
                  })}
                </div>
              </div>
            ) : null}

            <div className="mt-3">
              <div className="vendor-chip-label">
                <MapPin size={12} /> Cities
              </div>
              <div className="flex flex-wrap gap-1.5">
                {activeCities.map((city) => {
                  const active = selectedKey === city.key
                  return (
                    <button
                      key={city.key}
                      type="button"
                      className={`chip ${active ? 'on' : ''}`}
                      onClick={() =>
                        selectCity(
                          active
                            ? null
                            : {
                                key: city.key,
                                city: city.city,
                                state: city.state,
                                country: city.country,
                                countryCode: city.countryCode,
                                latitude: city.latitude,
                                longitude: city.longitude,
                              },
                        )
                      }
                    >
                      {city.city} · {city.vendorCount}
                    </button>
                  )
                })}
                {!activeCities.length && !loading ? (
                  <span className="text-[12px] faint">No vendor locations recorded yet.</span>
                ) : null}
              </div>
            </div>

            {unmappedEntries.length ? (
              <div className="unmapped-vendors">
                <div className="unmapped-vendors-head">
                  <span className="inline-flex items-center gap-1.5">
                    <MapPin size={13} /> Unmapped locations
                  </span>
                  <span className="mono faint">{unmappedEntries.length}</span>
                </div>
                <p className="unmapped-vendors-note">
                  These vendors cannot be placed on the globe yet. Add a city (and country where the name repeats), or correct a
                  city that could not be located, and the marker appears automatically.
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {unmappedEntries.map((entry) => {
                    const vendor = items.find((item) => item.name === entry.name)
                    return (
                      <button
                        key={`${entry.name}-${entry.city}`}
                        type="button"
                        className="chip"
                        onClick={() => (isAdmin && vendor ? setEditing(vendor) : null)}
                        title={entry.reason}
                      >
                        {entry.name}
                        {entry.city ? ` · ${entry.city}` : ''}
                      </button>
                    )
                  })}
                </div>
              </div>
            ) : null}
          </div>
        </Card>

        <Card>
          <CardHeader
            title={
              selectedCity
                ? `Vendors in ${selectedCity.city}`
                : selectedCountry
                  ? `Vendors in ${selectedCountry.name}`
                  : 'All Vendors'
            }
            subtitle={
              selectedCity
                ? `${placeLabel(selectedCity.city, selectedCity.state, selectedCity.country)} · ${selectedCount} vendor${
                    selectedCount === 1 ? '' : 's'
                  }`
                : selectedCountry
                  ? `${selectedCountry.name} · ${selectedCount} vendor${selectedCount === 1 ? '' : 's'}`
                  : `${items.length} record${items.length === 1 ? '' : 's'}`
            }
            action={
              <div className="flex items-center gap-2">
                <div className="input-group input-group-sm">
                  <Search size={14} />
                  <input className="input" placeholder="Search vendors" value={search} onChange={(event) => setSearch(event.target.value)} />
                </div>
                {selectedCity || selectedCountry ? (
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => {
                      setSelectedCity(null)
                      setSelectedCountry(null)
                    }}
                    aria-label="Clear selection"
                  >
                    <X size={14} />
                  </button>
                ) : null}
              </div>
            }
          />

          {selectedCity ? (
            <div className="city-panel-summary">
              <div>
                <div className="city-panel-label">Selected city</div>
                <div className="city-panel-name">
                  {selectedCity.city}
                  {selectedCity.country ? `, ${selectedCity.country}` : ''}
                </div>
              </div>
              <div className="city-panel-stats">
                <div>
                  <span>Total vendors</span>
                  <strong>{selectedCount}</strong>
                </div>
                <div>
                  <span>Assessments</span>
                  <strong>{cities.find((city) => city.key === selectedKey)?.assessmentCount || 0}</strong>
                </div>
              </div>
            </div>
          ) : selectedCountry ? (
            <div className="city-panel-summary">
              <div>
                <div className="city-panel-label">Selected country</div>
                <div className="city-panel-name">{selectedCountry.name}</div>
              </div>
              <div className="city-panel-stats">
                <div>
                  <span>Vendors</span>
                  <strong>{selectedCount}</strong>
                </div>
                <div>
                  <span>Cities</span>
                  <strong>{activeCities.length}</strong>
                </div>
              </div>
            </div>
          ) : null}

          {isAdmin && selectedIds.size ? (
            <div className="vendor-bulkbar">
              <span><strong>{selectedIds.size}</strong> selected</span>
              <div className="ml-auto flex items-center gap-2">
                <button type="button" className="btn btn-sm" onClick={() => setSelectedIds(new Set())}>Clear</button>
                <button type="button" className="btn btn-sm" onClick={bulkRemove} style={{ color: 'var(--red)' }}>
                  <Trash2 size={13} /> Delete selected
                </button>
              </div>
            </div>
          ) : null}

          {isAdmin && visibleVendors.length ? (
            <div className="vendor-selectall">
              <label>
                <input type="checkbox" checked={allVisibleSelected} onChange={toggleAllVisible} />
                Select all {visibleVendors.length} visible
              </label>
            </div>
          ) : null}

          <div className="vendor-list">
            {error ? <div className="p-4 text-[12px]" style={{ color: 'var(--red)' }}>{error}</div> : null}
            {!loading && !visibleVendors.length && !error ? (
              <EmptyState
                icon={Building2}
                title={search ? 'No matching vendors' : selectedCity ? 'No vendors in this city' : selectedCountry ? 'No vendors in this country' : 'No vendors yet'}
                description={
                  search
                    ? 'Try a different name, city, country or contact.'
                    : 'Administrators can add the first vendor, or import assessments that reference existing vendors.'
                }
              />
            ) : null}

            {visibleVendors.map((vendor) => {
              const expanded = expandedId === vendor.id
              const located = Boolean(vendor.location)
              const country = vendor.location?.country || vendor.country
              return (
                <div
                  key={vendor.id}
                  className={`vendor-row ${expanded ? 'is-expanded' : ''} ${focusVendorId === vendor.id ? 'is-focused' : ''}`}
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
                      // Opening a record with a location turns the globe to it.
                      if (!expanded && vendor.location) {
                        setFocusPoint({
                          at: Date.now(),
                          key: vendor.location.key,
                          latitude: vendor.location.latitude,
                          longitude: vendor.location.longitude,
                        })
                      }
                    }}
                    aria-expanded={expanded}
                  >
                    <div className="min-w-0 flex-1 text-left">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-[13px] font-semibold">{vendor.name}</span>
                        {vendor.category ? <Badge tone="neutral">{vendor.category}</Badge> : null}
                        {vendor.hasLocation && !located ? <Badge tone="amber">Location unresolved</Badge> : null}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] muted">
                        <span className="inline-flex items-center gap-1">
                          <MapPin size={12} />
                          {vendor.hasLocation ? (
                            placeLabel(vendor.city, vendor.state, country)
                          ) : (
                            <span className="faint">Location not provided</span>
                          )}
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
                      <div><span>Vendor</span><strong>{vendor.name}</strong></div>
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
                      <div><span>Notes</span><strong>{vendor.notes || '—'}</strong></div>
                      <div className="vendor-detail-actions">
                        <span>Vendor record</span>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => exportPdf(vendor)}
                          disabled={pdfBusy === vendor.id}
                        >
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
        </Card>
      </div>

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
