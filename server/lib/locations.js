import crypto from 'node:crypto'
import { query } from '../db.js'
import { normalizePlace, resolveCity } from './geocode.js'
import { countryAt, countryByCode, countryFromText, resolveGlobalCity } from './world.js'

/**
 * Split the Budget sheet's single Location cell into the parts the geocoder
 * needs: "Chennai", "Chennai, Tamil Nadu", "Chennai, Tamil Nadu, India" and
 * "  chennai ,  tamilnadu " all resolve to the city Chennai. The last part is
 * treated as the country only when it names one, so a state is never mistaken
 * for a country and vice versa.
 */
export function parseLocationText(raw) {
  const text = String(raw ?? '').replace(/\s+/g, ' ').trim()
  if (!text) return { city: '', state: '', country: '' }
  let parts = text
    .split(/\s*[,;|/]\s*|\s{2,}/)
    .map((part) => part.trim())
    .filter(Boolean)
  if (parts.length === 1) {
    const words = text.split(' ')
    // Also accept common unpunctuated cells such as "Chennai India" and
    // "London United Kingdom" while preserving multiword city names.
    for (let count = Math.min(5, words.length - 1); count > 0; count -= 1) {
      const suffix = words.slice(-count).join(' ')
      if (!countryFromText(suffix)) continue
      parts = [words.slice(0, -count).join(' '), suffix]
      break
    }
  }
  const countryIndex = parts.findLastIndex((part) => Boolean(countryFromText(part)))
  const country = countryIndex > 0 ? parts[countryIndex] : ''
  const city = parts[0] || ''
  const state = parts.slice(1, countryIndex > 0 ? countryIndex : undefined).join(', ')
  return { city, state, country }
}

const shape = (row) =>
  row
    ? {
        city: row.city,
        state: row.state,
        country: row.country || countryByCode(row.country_code)?.name?.common || '',
        countryCode: row.country_code || '',
        cityKey: normalizePlace(row.city),
        stateKey: normalizePlace(row.state),
        // Canonical key shared by alias spellings and by every vendor in the
        // same city, so one marker represents the whole cluster.
        key: `${normalizePlace(row.city)}||${normalizePlace(row.state)}||${row.country_code || ''}`,
        latitude: Number(row.latitude),
        longitude: Number(row.longitude),
      }
    : null

const keysFor = (city, state) => ({
  cityKey: normalizePlace(String(city || '').split(',')[0]),
  stateKey: normalizePlace(state),
})

async function store(cityKey, stateKey, resolved) {
  const countryCode = String(resolved.countryCode || '').toUpperCase()
  await query(
    `INSERT INTO city_locations (id, city_key, state_key, city, state, country, country_code, latitude, longitude, source, resolved_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'geonames', ?)
     ON CONFLICT (city_key, state_key, country_code) DO NOTHING`,
    [
      crypto.randomUUID(),
      cityKey,
      stateKey,
      resolved.city,
      resolved.state,
      resolved.country || null,
      countryCode || null,
      resolved.latitude,
      resolved.longitude,
      new Date().toISOString(),
    ],
  )
  const rows = await query(
    'SELECT * FROM city_locations WHERE city_key = ? AND state_key = ? AND country_code = ?',
    [cityKey, stateKey, countryCode],
  )
  return shape(rows[0])
}

/**
 * Resolve a vendor city to coordinates and a country.
 *
 * Indian cities use the bundled India dataset (state-aware, with alias
 * spellings). Every other city is resolved with the global GeoNames dataset and
 * constrained by the vendor's country when one is given. The country of the
 * resulting coordinate is then verified against the world borders, so the map
 * groups vendors by the country they are actually in.
 */
async function resolveOne(city, state, countryText) {
  const displayCity = String(city || '').trim()
  const displayState = String(state || '').trim()
  if (!displayCity) return null

  const requested = countryFromText(countryText)
  let resolved = null
  if (!requested || requested.cca2 === 'IN') {
    const india = resolveCity(displayCity, displayState)
    if (india) resolved = { ...india, country: 'India', countryCode: 'IN' }
  }
  if (!resolved) {
    resolved = resolveGlobalCity(displayCity, displayState, countryText)
  }
  if (!resolved) return null

  // The border test is only a fallback: at 110m resolution small states (for
  // example Singapore) sit inside a larger neighbour, so a resolved city's own
  // country wins. It still fills the country for datasets that omit it.
  if (!resolved.countryCode) {
    const fromBorders = countryAt(resolved.longitude, resolved.latitude)
    if (fromBorders) {
      resolved.country = fromBorders.country
      resolved.countryCode = fromBorders.countryCode
    }
  }
  return resolved
}

export async function resolveLocation(city, state, country) {
  if (!String(city || '').trim()) return null
  const { cityKey, stateKey } = keysFor(city, state)
  const cached = await query('SELECT * FROM city_locations WHERE city_key = ? AND state_key = ?', [cityKey, stateKey])
  const requestedCountry = countryFromText(country)?.cca2 || ''
  if (requestedCountry) {
    const exact = cached.find((row) => row.country_code === requestedCountry)
    if (exact) return awaitComplete(exact)
  } else if (cached.length === 1) {
    return awaitComplete(cached[0])
  }
  const resolved = await resolveOne(city, state, country)
  if (!resolved) return null
  const match = cached.find((row) => row.country_code === resolved.countryCode)
  if (match) return awaitComplete(match)
  return store(cityKey, stateKey, resolved)
}

/** Fill in country data for rows cached before the world map existed. */
async function awaitComplete(row) {
  if (row.country_code) return shape(row)
  const derived = countryAt(row.longitude, row.latitude)
  if (!derived) return shape(row)
  await query('UPDATE city_locations SET country = ?, country_code = ? WHERE id = ?', [
    derived.country,
    derived.countryCode,
    row.id,
  ])
  return shape({ ...row, country: derived.country, country_code: derived.countryCode })
}

/**
 * Resolve the distinct city/state/country groups of the vendor list. Cached
 * rows are loaded in one query; only genuinely new cities are resolved.
 */
export async function resolveLocations(groups) {
  if (!groups.length) return []
  const cachedRows = await query('SELECT * FROM city_locations')
  const byKey = new Map()
  for (const row of cachedRows) {
    const key = `${row.city_key}||${row.state_key}`
    if (!byKey.has(key)) byKey.set(key, [])
    byKey.get(key).push(row)
  }
  const result = []
  for (const group of groups) {
    const { cityKey, stateKey } = keysFor(group.city, group.state)
    const cached = byKey.get(`${cityKey}||${stateKey}`) || []
    const requestedCountry = countryFromText(group.country)?.cca2 || ''
    let location = requestedCountry
      ? (cached.find((row) => row.country_code === requestedCountry) ? await awaitComplete(cached.find((row) => row.country_code === requestedCountry)) : null)
      : cached.length === 1
        ? await awaitComplete(cached[0])
        : null
    if (!location) {
      const resolved = await resolveOne(group.city, group.state, group.country)
      if (resolved) {
        const match = cached.find((row) => row.country_code === resolved.countryCode)
        location = match ? await awaitComplete(match) : await store(cityKey, stateKey, resolved)
      }
    }
    result.push({ ...group, location })
  }
  return result
}
