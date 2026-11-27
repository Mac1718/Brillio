/**
 * Generates the world country outline used by the global vendor map.
 *
 * The map data comes from Natural Earth (via the world-atlas package) and the
 * ISO codes come from the world-countries dataset. The generated file lives in
 * public/ so the browser loads a single small request and no coordinates or
 * country names are hardcoded in the UI.
 *
 * Run with: npm run build:world-map
 */
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const atlasPath = path.join(path.dirname(require.resolve('world-atlas/package.json')), 'countries-110m.json')
const topology = JSON.parse(fs.readFileSync(atlasPath, 'utf8'))
const countries = require('world-countries')

const byNumeric = new Map(countries.map((country) => [String(Number(country.ccn3)), country]))

const geometries = topology.objects.countries.geometries.map((geometry) => {
  const country = byNumeric.get(String(Number(geometry.id))) || null
  return {
    ...geometry,
    properties: {
      name: country?.name?.common || geometry.properties?.name || 'Unknown',
      iso: country?.cca2 || '',
    },
  }
})

const output = {
  type: 'Topology',
  objects: { ...topology.objects, countries: { ...topology.objects.countries, geometries } },
  arcs: topology.arcs,
  bbox: topology.bbox,
  transform: topology.transform,
}

const target = path.join(root, 'public', 'world-countries.topojson')
fs.writeFileSync(target, JSON.stringify(output))
const bytes = fs.statSync(target).size
console.log(`Wrote ${target} (${geometries.length} countries, ${(bytes / 1024).toFixed(0)} KB)`)
