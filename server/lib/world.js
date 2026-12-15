import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { feature } from 'topojson-client'
import { geoContains } from 'd3-geo'
import { normalizePlace } from './geocode.js'

/**
 * Global geographical reference data.
 *
 * - Country names, ISO codes and capitals come from `world-countries`.
 * - Country borders come from Natural Earth (`world-atlas`); they are used to
 *   derive the country a resolved coordinate actually sits in.
 * - Cities, states and their coordinates come from the `country-state-city`
 *   dataset (every country, states/provinces and ~150k cities).
 *
 * No vendor location is listed here: every lookup is driven by the datasets and
 * the vendor's own city/state/country values. A value that cannot be matched is
 * left unresolved instead of being guessed.
 */
const require = createRequire(import.meta.url)

const CITY_KEYS = ['name', 'countryCode', 'stateCode', 'latitude', 'longitude']

let countryData = null
let features = null
let cityIndex = null
let stateIndex = null

function countries() {
  if (!countryData) {
    const list = require('world-countries')
    const byCode = new Map()
    const byName = new Map()
    for (const country of list) {
      byCode.set(country.cca2.toUpperCase(), country)
      byCode.set(country.cca3.toUpperCase(), country)
      const names = [
        country.name?.common,
        country.name?.official,
        ...Object.values(country.name?.native || {}).map((entry) => entry?.common),
        ...(country.altSpellings || []),
      ]
      for (const name of names) {
        const key = normalizePlace(name)
        if (key && !byName.has(key)) byName.set(key, country)
      }
    }
    // Everyday spellings that are not alternate names in the dataset.
    const extras = {
      uk: 'GB',
      'great britain': 'GB',
      england: 'GB',
      scotland: 'GB',
      wales: 'GB',
      usa: 'US',
      america: 'US',
      'united states': 'US',
      uae: 'AE',
      emirates: 'AE',
      'south korea': 'KR',
      'north korea': 'KP',
      russia: 'RU',
      vietnam: 'VN',
      'czech republic': 'CZ',
      holland: 'NL',
      'ivory coast': 'CI',
    }
    for (const [name, code] of Object.entries(extras)) {
      const country = byCode.get(code)
      if (country && !byName.has(name)) byName.set(name, country)
    }
    countryData = { list, byCode, byName }
  }
  return countryData
}

/** Country record for a free-text country value ("India", "IN", "Bharat"...). */
export function countryFromText(value) {
  const text = String(value || '').trim()
  if (!text) return null
  const { byCode, byName } = countries()
  const code = text.toUpperCase()
  if (code.length === 2 || code.length === 3) {
    const match = byCode.get(code)
    if (match) return match
  }
  return byName.get(normalizePlace(text)) || null
}

export function countryByCode(code) {
  const key = String(code || '').toUpperCase()
  if (!key) return null
  return countries().byCode.get(key) || null
}

export function countryName(code, fallback = '') {
  return countryByCode(code)?.name?.common || fallback
}

function countryFeatures() {
  if (!features) {
    const atlas = path.join(path.dirname(require.resolve('world-atlas/package.json')), 'countries-110m.json')
    const topology = JSON.parse(fs.readFileSync(atlas, 'utf8'))
    const collection = feature(topology, topology.objects.countries)
    const numeric = new Map(countries().list.map((country) => [Number(country.ccn3), country]))
    features = collection.features
      .filter((entry) => Number(entry.id) > 0)
      .map((entry) => {
        const country = numeric.get(Number(entry.id))
        return { feature: entry, code: country?.cca2 || '', name: country?.name?.common || entry.properties?.name || '' }
      })
  }
  return features
}

/** Country that contains a coordinate, derived from the Natural Earth borders. */
export function countryAt(longitude, latitude) {
  const lng = Number(longitude)
  const lat = Number(latitude)
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null
  for (const entry of countryFeatures()) {
    if (!entry.code) continue
    if (geoContains(entry.feature, [lng, lat])) return { country: entry.name, countryCode: entry.code }
  }
  return null
}

/** Normalised city-name index with the state and country of each place. */
function cityDataset() {
  if (!cityIndex) {
    const { City } = require('country-state-city')
    const places = City.getAllCities(CITY_KEYS)
    cityIndex = new Map()
    for (const place of places) {
      if (!place?.name) continue
      const latitude = Number(place.latitude)
      const longitude = Number(place.longitude)
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) continue
      const keys = new Set([
        normalizePlace(place.name),
        // "New York City" is also indexed as "new york", and "Washington, D.C."
        // as "washington", so the short name on a business card resolves to the
        // same place without adding any location by hand.
        normalizePlace(place.name.replace(/\s+city$/i, '')),
        normalizePlace(place.name.split(',')[0]),
      ])
      for (const key of keys) {
        if (!key) continue
        if (!cityIndex.has(key)) cityIndex.set(key, [])
        const bucket = cityIndex.get(key)
        if (!bucket.some((entry) => entry.name === place.name && entry.stateCode === place.stateCode && entry.countryCode === place.countryCode)) {
          bucket.push({ ...place, latitude, longitude })
        }
      }
    }
  }
  return cityIndex
}

/** Fast, offline autocomplete over the bundled worldwide city/country data. */
export function suggestGlobalLocations(input, limit = 12) {
  const query = normalizePlace(input)
  if (query.length < 2) return []
  const matches = []
  const seen = new Set()
  for (const places of cityDataset().values()) {
    for (const place of places) {
      const country = countryName(place.countryCode, place.countryCode)
      const label = [place.name, country].filter(Boolean).join(', ')
      const cityKey = normalizePlace(place.name)
      const countryKey = normalizePlace(country)
      if (!cityKey.includes(query) && !countryKey.includes(query)) continue
      const key = `${place.name}|${place.stateCode}|${place.countryCode}`
      if (seen.has(key)) continue
      seen.add(key)
      matches.push({ city: place.name, country, countryCode: place.countryCode, label, score: cityKey === query ? 0 : cityKey.startsWith(query) ? 1 : countryKey.startsWith(query) ? 2 : 3 })
    }
  }
  const results = matches.sort((a, b) => a.score - b.score || a.label.localeCompare(b.label)).slice(0, limit)
  const resultKeys = new Set(results.map((item) => item.label))
  for (const country of countries().list) {
    const name = country.name?.common || ''
    if (normalizePlace(name).includes(query) && !resultKeys.has(name)) results.push({ city: '', country: name, countryCode: country.cca2, label: name })
    if (results.length >= limit) break
  }
  return results.slice(0, limit)
}

/** State/province name → ISO code for one country (both directions). */
function stateLookup(countryCode) {
  if (!stateIndex) stateIndex = new Map()
  const code = String(countryCode || '').toUpperCase()
  if (!code) return { byName: new Map(), byCode: new Map() }
  if (!stateIndex.has(code)) {
    const { State } = require('country-state-city')
    const byName = new Map()
    const byCode = new Map()
    for (const state of State.getStatesOfCountry(code) || []) {
      byCode.set(state.isoCode, state.name)
      const keys = new Set([
        normalizePlace(state.name),
        normalizePlace(state.isoCode),
        normalizePlace(state.name.replace(/\s+(state|province|region|prefecture)$/i, '')),
      ])
      for (const key of keys) {
        if (key && !byName.has(key)) byName.set(key, state.isoCode)
      }
    }
    stateIndex.set(code, { byName, byCode })
  }
  return stateIndex.get(code)
}

// A few everyday city names that differ from the dataset spelling. Only names
// are mapped; every coordinate still comes from the dataset.
const CITY_ALIASES = {
  'new york': 'new york city',
  nyc: 'new york city',
  'washington dc': 'washington',
  'washington d c': 'washington',
  saigon: 'ho chi minh city',
  peking: 'beijing',
  canton: 'guangzhou',
  bombay: 'mumbai',
  calcutta: 'kolkata',
  madras: 'chennai',
  bangalore: 'bengaluru',
  cochin: 'kochi',
  poona: 'pune',
  'los angeles': 'los angeles',
  'san francisco': 'san francisco',
}

function capitalPriority(country, candidates) {
  const capital = normalizePlace(country?.capital?.[0])
  if (!capital) return candidates.length === 1 ? candidates[0] : null
  const matches = candidates.filter((place) => normalizePlace(place.name) === capital)
  if (matches.length === 1) return matches[0]
  if (matches.length > 1) {
    // Some city directories repeat a country's capital name in several
    // provinces. Prefer the entry in the state/region with the same name as
    // the capital instead of trusting source order.
    const inCapitalRegion = matches.filter((place) =>
      normalizePlace(stateLookup(place.countryCode).byCode.get(place.stateCode))
        .replace(/\s+(state|province|region|prefecture)$/i, '') === capital,
    )
    if (inCapitalRegion.length === 1) return inCapitalRegion[0]
  }
  const prefixMatches = candidates.filter((place) => normalizePlace(place.name).startsWith(capital))
  if (prefixMatches.length === 1) return prefixMatches[0]
  return candidates.length === 1 ? candidates[0] : null
}

/**
 * Resolve a city outside the India dataset.
 *
 * The vendor's country narrows the candidates and the state/province picks the
 * right one when a name repeats (Springfield, Washington...). When nothing
 * matches, the location stays unresolved for Admin review rather than being
 * pinned at a guess.
 */
export function resolveGlobalCity(city, state, countryText) {
  const rawKey = normalizePlace(String(city || '').split(',')[0])
  if (!rawKey) return null
  const key = CITY_ALIASES[rawKey] || rawKey
  let candidates = cityDataset().get(key) || cityDataset().get(rawKey) || []
  if (!candidates.length) return null

  const country = countryFromText(countryText)
  if (country) {
    const inCountry = candidates.filter((place) => place.countryCode === country.cca2)
    if (!inCountry.length) return null
    candidates = inCountry
  }

  let resolvedState = String(state || '').trim()
  if (resolvedState) {
    const stateKey = normalizePlace(resolvedState)
    const inState = candidates.filter((place) => {
      const lookup = stateLookup(place.countryCode)
      const stateCode = lookup.byName.get(stateKey)
      return stateCode && place.stateCode === stateCode
    })
    if (!inState.length) return null
    candidates = inState
  } else if (!country && new Set(candidates.map((place) => place.countryCode)).size > 1) {
    // A common city name without enough country/state information is not a
    // reliable coordinate. Leave it unresolved instead of picking a dataset
    // ordering or an unrelated capital as a default.
    return null
  }

  const place = candidates.length > 1 ? capitalPriority(country, candidates) : candidates[0]
  if (!place) return null
  return {
    city: place.name,
    state: resolvedState,
    country: country?.name?.common || countryName(place.countryCode, place.countryCode),
    countryCode: country?.cca2 || place.countryCode,
    latitude: place.latitude,
    longitude: place.longitude,
  }
}
