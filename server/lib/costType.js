/** Normalises the stored Cost Type into the two reporting buckets. */
export const COST_TYPE_LABELS = { CAPEX: 'CAPEX', OPEX: 'OPEX', UNCLASSIFIED: 'Unclassified' }

export function classifyCostType(value) {
  const text = String(value ?? '')
    .trim()
    .toUpperCase()
    .replace(/[\s_-]+/g, '')
  if (!text) return 'UNCLASSIFIED'
  if (/^(CAPEX|CAPITAL|CAPITALEXPENDITURE|CAPITALEXP|CAPEXSPEND)/.test(text)) return 'CAPEX'
  if (/^(OPEX|OPERATING|OPERATIONAL|OPERATINGEXPENSE|OPERATINGEXPENDITURE|OPERATIONALEXPENDITURE|REVENUE|OPEXSPEND)/.test(text)) return 'OPEX'
  return 'UNCLASSIFIED'
}
