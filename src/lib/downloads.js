/**
 * Authenticated file downloads.
 *
 * Every PDF and ZIP comes from the API with the session cookie, so a record
 * the user may not read can never be downloaded by guessing a URL. The
 * filename is taken from the response headers, falling back to a sensible
 * name when a proxy strips them.
 */
function filenameFrom(disposition, fallback) {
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

export async function downloadBlob(path, { method = 'GET', body, fallback = 'download', filenameOverride } = {}) {
  const options = { method, credentials: 'include', headers: {} }
  if (body !== undefined) {
    options.headers['Content-Type'] = 'application/json'
    options.body = JSON.stringify(body)
  }

  const response = await fetch(`/api${path}`, options)
  if (!response.ok) {
    let message = `Download failed (${response.status})`
    try {
      const payload = await response.json()
      if (payload?.error) message = payload.error
    } catch {
      /* not JSON */
    }
    throw new Error(message)
  }

  const blob = await response.blob()
  const filename = filenameOverride || filenameFrom(response.headers.get('Content-Disposition'), fallback)
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 5000)

  return {
    filename,
    bytes: blob.size,
    count: Number(response.headers.get('X-Record-Count') || 0),
  }
}

export const downloadRecordPdf = (module, id, fallback) =>
  downloadBlob(`/${module}/${id}/pdf`, { fallback })

export const downloadRecordExcel = (module, id, fallback) =>
  downloadBlob(`/${module}/${id}/excel`, { fallback })

export const downloadSelectionZip = (module, ids, fallback) =>
  downloadBlob('/exports/zip', { method: 'POST', body: { module, ids }, fallback })

/**
 * Excel export of the Budget register. The workbook is built on the server from
 * the stored rows, so the file always matches the database rather than the
 * rows a browser tab happens to be holding.
 */
const hasBudgetFilters = (filters = {}) => Object.values(filters).some((filter) => String(filter?.value || '').trim() || String(filter?.valueTo || '').trim())
const addBudgetFilters = (params, filters) => {
  if (hasBudgetFilters(filters)) params.set('columnFilters', JSON.stringify(filters))
}

export function downloadBudgetExcel(scope, { ids = [], search = '', columnFilters = {}, costType = '' } = {}) {
  const params = new URLSearchParams({ download: 'all', format: 'xlsx' })
  if (costType) params.set('costType', costType)
  if (scope === 'selected') {
    if (!ids.length) throw new Error('Select at least one Budget record to export')
    params.set('ids', ids.join(','))
  }
  if (scope === 'filtered') {
    if (!search && !hasBudgetFilters(columnFilters)) throw new Error('Apply a search or column filter to export filtered Budget records')
    if (search) params.set('search', search)
    addBudgetFilters(params, columnFilters)
  }
  return downloadBlob(`/assessments/source?${params.toString()}`, { fallback: 'Application_Budget_Data.xlsx' })
}

export function downloadBudgetSource(format, { search = '', columnFilters = {}, costType = '' } = {}) {
  const params = new URLSearchParams({ download: 'all', format })
  if (costType) params.set('costType', costType)
  if (search) params.set('search', search)
  addBudgetFilters(params, columnFilters)
  return downloadBlob(`/assessments/source?${params.toString()}`, { fallback: `Application_Budget_Data.${format}` })
}

export function downloadBudgetRecord(recordId, format, projectId) {
  const params = new URLSearchParams({ download: 'all', format, ids: recordId })
  const identifier = String(projectId || recordId).trim().replace(/[^a-z0-9_-]+/gi, '_') || 'Record'
  const filename = `Budget_Record_${identifier}.${format}`
  return downloadBlob(`/assessments/source?${params.toString()}`, { fallback: filename, filenameOverride: filename })
}

export function downloadSoftwareRecords(format, filters = {}, columnKeys = null, ids = null) {
  const params = new URLSearchParams({ format })
  Object.entries(filters).forEach(([key, value]) => {
    if (value) params.set(key, value)
  })
  if (columnKeys?.length) params.set('columnKeys', columnKeys.join(','))
  if (ids?.length) params.set('ids', ids.join(','))
  return downloadBlob(`/software/export?${params.toString()}`, { fallback: `SAM_Software_Records.${format}` })
}

export function downloadSoftwareColumns(columnKeys, format = 'xlsx', filters = {}) {
  const keys = [...new Set(columnKeys.filter((key) => typeof key === 'string' && key))]
  if (!keys.length) throw new Error('Select at least one SAM column to download')
  return downloadSoftwareRecords(format, filters, keys)
}

/**
 * Hardware exports. The server builds the workbook or PDF from the register, so
 * the file always matches the stored records and never contains Budget or SAM
 * rows. `scope=all` ignores the current filters.
 */
export function downloadHardwareRecords(format, filters = {}, columnKeys = null, { ids = [], scope = 'filtered' } = {}) {
  const params = new URLSearchParams({ format, scope: ids.length ? 'selection' : scope })
  Object.entries(filters).forEach(([key, value]) => {
    if (value !== '' && value != null) params.set(key, String(value))
  })
  if (columnKeys?.length) params.set('columnKeys', columnKeys.join(','))
  if (ids.length) params.set('ids', ids.join(','))
  return downloadBlob(`/hardware/export?${params.toString()}`, {
    fallback: `Hardware_Records.${format}`,
  })
}

export function downloadHardwareColumns(columnKeys, format = 'xlsx', filters = {}) {
  const keys = [...new Set(columnKeys.filter((key) => typeof key === 'string' && key))]
  if (!keys.length) throw new Error('Select at least one Hardware column to download')
  return downloadHardwareRecords(format, filters, keys)
}

export function downloadHardwareRecord(recordId, format = 'pdf') {
  return downloadBlob(`/hardware/${recordId}/${format === 'xlsx' ? 'excel' : 'pdf'}`, {
    fallback: `Hardware_Record.${format === 'xlsx' ? 'xlsx' : 'pdf'}`,
  })
}

export function downloadBudgetColumn(columnKey, { ids = [], search = '', columnFilters = {} } = {}) {
  return downloadBudgetColumns([columnKey], { ids, search, columnFilters })
}

export function downloadBudgetColumns(columnKeys, { ids = [], search = '', columnFilters = {}, costType = '' } = {}) {
  const keys = [...new Set(columnKeys.filter((key) => typeof key === 'string' && key))]
  if (!keys.length) throw new Error('Select at least one Budget column to download')
  const params = new URLSearchParams({ download: 'column', columnKeys: keys.join(',') })
  if (costType) params.set('costType', costType)
  if (ids.length) params.set('ids', ids.join(','))
  if (search) params.set('search', search)
  addBudgetFilters(params, columnFilters)
  return downloadBlob(`/assessments/source?${params.toString()}`, { fallback: 'Budget-selected-columns.xlsx' })
}
