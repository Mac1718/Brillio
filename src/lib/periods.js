// Year-wise quarterly periods.
//
// A quarterly amount belongs to a financial year and is either Actual (A) or
// Forecast (F), e.g. "Q1'26 A" or "Q3'27 F". The same column group therefore
// holds several years at once, and no year is ever hardcoded: every year in the
// data becomes its own pair of column groups.
//
// FY Forecast values ("FY'26 F") follow the same rule: one value per financial
// year, always a forecast, stored separately from the quarterly values.

export const PERIOD_QUARTERS = ['Q1', 'Q2', 'Q3', 'Q4']

export const periodValueType = (value) => (String(value).toLowerCase() === 'forecast' ? 'forecast' : 'actual')
export const periodKind = (value) => (value === 'fy' ? 'fy' : 'quarter')

/** Stable identity of one period value. */
export function periodKeyOf(period = {}) {
  const kind = periodKind(period.kind)
  return `${kind}|${period.year ?? ''}|${kind === 'fy' ? '' : String(period.quarter || '').toUpperCase()}|${periodValueType(period.valueType)}`
}

/** A blank cell is missing data, never zero. */
export function toAmount(value) {
  if (value == null || value === '') return null
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  const text = String(value).trim()
  if (!text) return null
  const negative = /^\(.*\)$/.test(text)
  let cleaned = text.replace(/[^0-9.,-]/g, '')
  if (!cleaned || !/\d/.test(cleaned)) return null
  if (cleaned.includes(',') && cleaned.includes('.')) {
    cleaned = cleaned.lastIndexOf(',') > cleaned.lastIndexOf('.')
      ? cleaned.replace(/\./g, '').replace(/,/g, '.')
      : cleaned.replace(/,/g, '')
  } else if (cleaned.includes(',')) {
    // Plain thousands (1,234,567) and Indian grouping (1,16,000) are whole
    // numbers; anything else treats the comma as a decimal separator.
    cleaned = /^-?\d{1,3}(,\d{3})+$/.test(cleaned) || /^-?\d{1,2}(,\d{2})*,\d{3}$/.test(cleaned)
      ? cleaned.replace(/,/g, '')
      : cleaned.replace(/,/g, '.')
  }
  const number = Number(cleaned)
  if (!Number.isFinite(number)) return null
  return negative ? -number : number
}

const validYear = (value) => Number.isInteger(value) && value >= 1900 && value <= 2999

/**
 * Normalises user or workbook supplied period values.
 * A missing year falls back to `defaultYear` (the record's reporting year), so
 * a plain "Cost - Q1" column still lands on the record's own financial year.
 */
export function normalisePeriods(list, { defaultYear = null, issue } = {}) {
  const map = new Map()
  const notify = typeof issue === 'function' ? issue : () => {}
  for (const entry of Array.isArray(list) ? list : []) {
    if (!entry || typeof entry !== 'object') continue
    const kind = periodKind(entry.kind)
    const valueType = kind === 'fy' ? 'forecast' : periodValueType(entry.valueType)
    const quarter = kind === 'fy' ? '' : String(entry.quarter || '').toUpperCase()
    if (kind === 'quarter' && !PERIOD_QUARTERS.includes(quarter)) {
      notify(`Unknown quarter “${entry.quarter}” was ignored`)
      continue
    }
    let year = entry.year == null || entry.year === '' ? null : Number(entry.year)
    if (year != null && !validYear(year)) {
      notify(`Unknown financial year “${entry.year}” was ignored`)
      continue
    }
    if (year == null) year = defaultYear == null ? null : Number(defaultYear)
    if (!validYear(year)) {
      notify('A year-wise value has no financial year, so it was not stored')
      continue
    }
    const raw = entry.amount
    const blank = raw == null || String(raw).trim() === ''
    const amount = blank ? null : toAmount(raw)
    if (!blank && amount == null) {
      notify(`“${String(raw).slice(0, 30)}” is not a number and was ignored`)
      continue
    }
    if (amount == null) continue
    const period = { kind, year, quarter, valueType, amount }
    const key = periodKeyOf(period)
    if (map.has(key)) notify(`More than one value for ${formatPeriodLabel(period)}; only one can be stored`)
    map.set(key, period)
  }
  return [...map.values()].sort(comparePeriods)
}

export function comparePeriods(a, b) {
  if (a.year !== b.year) return a.year - b.year
  const kindOrder = a.kind === 'fy' ? 1 : 0
  const otherKindOrder = b.kind === 'fy' ? 1 : 0
  if (kindOrder !== otherKindOrder) return kindOrder - otherKindOrder
  if (a.valueType !== b.valueType) return a.valueType === 'actual' ? -1 : 1
  return PERIOD_QUARTERS.indexOf(a.quarter) - PERIOD_QUARTERS.indexOf(b.quarter)
}

/** Comparison key used by the audit trail. */
export function periodSignature(periods = []) {
  return [...(periods || [])]
    .map((period) => ({ ...period, key: periodKeyOf(period) }))
    .sort((a, b) => comparePeriods(a, b))
    .map((period) => `${period.key}=${Number(period.amount ?? 0)}`)
    .join('; ')
}

/** "Q1'26 A", "Q3'27 F", "FY'26 F" — the approved short label. */
export function formatPeriodLabel(period = {}) {
  const kind = periodKind(period.kind)
  if (period.year == null) return kind === 'fy' ? 'FY Forecast' : String(period.quarter || '')
  const short = `'${String(period.year).slice(-2)}`
  if (kind === 'fy') return `FY${short} F`
  return `${period.quarter}${short} ${periodValueType(period.valueType) === 'forecast' ? 'F' : 'A'}`
}

/** Longer, unambiguous label for tooltips and forms. */
export function formatPeriodLong(period = {}) {
  const kind = periodKind(period.kind)
  const type = periodValueType(period.valueType) === 'forecast' ? 'Forecast' : 'Actual'
  if (period.year == null) return kind === 'fy' ? 'FY Forecast' : `${period.quarter} ${type}`
  return kind === 'fy' ? `FY ${period.year} forecast` : `${period.quarter} ${period.year} ${type.toLowerCase()}`
}

/** Finds a 2- or 4-digit year inside a header, never a quarter number. */
function extractYear(text) {
  const match = String(text).match(/(?:^|[^0-9])(\d{4}|\d{2})(?![0-9])/)
  if (!match) return null
  const raw = match[1]
  let year = Number(raw)
  if (raw.length === 2) year += 2000
  return validYear(year) ? year : null
}

function extractValueType(text) {
  const lower = String(text).toLowerCase()
  if (/\b(forecast|forecasted|fc|est|estimate|estimated|projected|projection)\b/.test(lower)) return 'forecast'
  const trailing = lower.match(/(?:^|\s)([af])\s*$/)
  if (trailing) return trailing[1] === 'f' ? 'forecast' : 'actual'
  if (/(?:^|\s)\d{2,4}\s+[a-z]\s*$/i.test(text)) return null
  return 'actual'
}

/**
 * Reads one Excel header as a period column.
 * Returns null for anything that is not a quarter or FY-forecast header, so
 * standard columns keep flowing through the ordinary field mapping.
 */
export function parsePeriodHeader(header) {
  const text = String(header ?? '').trim().replace(/\s+\(\d+\)\s*$/, '').trim()
  if (!text) return null
  // A plain FY YY heading is an actual expenditure column managed as a
  // dynamic budget field. Explicit FY forecast headings remain period values.
  if (/^FY\s*['’]?\s*\d{2,4}(?:\s*[-–/]\s*\d{2,4})?$/i.test(text)) return null
  const normalized = text.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim()

  if (/\bQ\s*[1-4]\s*[-–]\s*Q\s*[1-4]\b/i.test(text)) return null
  const quarterMatch = text.match(/\bQ\s*([1-4])\b/i)
  if (quarterMatch) {
    const rest = text.replace(quarterMatch[0], ' ')
    const valueType = extractValueType(text)
    if (!valueType) return null
    return {
      kind: 'quarter',
      quarter: `Q${quarterMatch[1]}`,
      year: extractYear(rest),
      valueType,
      header: text,
    }
  }

  // FY forecast: "FY'26 F", "FY26 Forecast", "FY Forecast 2026". Total Budget FY
  // and Spend FY carry no year and are not forecasts, so they never match.
  const fyLead = /^fy\b/.test(normalized)
  const hasForecastWord = /\bforecast\b/.test(normalized)
  if (!fyLead && !hasForecastWord) return null
  if (/\b(budget|spend|savings|excess|total)\b/.test(normalized) && !hasForecastWord) return null
  const year = extractYear(text)
  if (year == null && !/^fy\s*(forecast)?$/i.test(text.trim())) return null
  return { kind: 'fy', quarter: '', year, valueType: 'forecast', header: text }
}

/**
 * Builds the dynamic column set from the periods actually present in the data.
 * Years ascend; within a year the four actual quarters come first, then the
 * forecast quarters, then the full-year forecast.
 */
export function buildPeriodColumns(periods = []) {
  const seen = new Map()
  for (const period of periods || []) {
    if (!period || period.year == null) continue
    const candidate = {
      kind: periodKind(period.kind),
      year: Number(period.year),
      quarter: periodKind(period.kind) === 'fy' ? '' : String(period.quarter || '').toUpperCase(),
      valueType: periodKind(period.kind) === 'fy' ? 'forecast' : periodValueType(period.valueType),
    }
    if (candidate.kind === 'quarter' && !PERIOD_QUARTERS.includes(candidate.quarter)) continue
    const key = periodKeyOf(candidate)
    if (seen.has(key)) continue
    seen.set(key, {
      ...candidate,
      key,
      label: formatPeriodLabel(candidate),
      longLabel: formatPeriodLong(candidate),
    })
  }
  const columns = [...seen.values()].sort(comparePeriods)
  return {
    columns,
    quarters: columns.filter((column) => column.kind === 'quarter'),
    forecasts: columns.filter((column) => column.kind === 'fy'),
    years: [...new Set(columns.map((column) => column.year))].sort((a, b) => a - b),
  }
}

/** One record's amount for one dynamic column, or null when it is missing. */
export function periodAmount(periods = [], column) {
  if (!column) return null
  const key = periodKeyOf(column)
  const found = (periods || []).find((period) => periodKeyOf(period) === key)
  return found ? found.amount : null
}
