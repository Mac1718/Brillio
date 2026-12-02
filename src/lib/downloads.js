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

export async function downloadBlob(path, { method = 'GET', body, fallback = 'download' } = {}) {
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
  const filename = filenameFrom(response.headers.get('Content-Disposition'), fallback)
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
export function downloadBudgetExcel(scope, { ids = [], search = '' } = {}) {
  const params = new URLSearchParams({ scope })
  if (scope === 'selected') params.set('ids', ids.join(','))
  if (scope === 'filtered' && search) params.set('search', search)
  return downloadBlob(`/assessments/export?${params.toString()}`, { fallback: 'Budget.xlsx' })
}

export function downloadBudgetColumn(columnKey, { ids = [], search = '' } = {}) {
  const params = new URLSearchParams({ download: 'column', columnKey })
  if (ids.length) params.set('ids', ids.join(','))
  if (search) params.set('search', search)
  return downloadBlob(`/assessments/source?${params.toString()}`, { fallback: 'Budget-column.xlsx' })
}
