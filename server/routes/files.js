import express from 'express'
import { authenticate, requireAdmin, requireRole } from '../auth.js'
import { HttpError } from '../lib/http.js'
import { deleteStoredFile, getStoredFile, listStoredFiles, openStoredFile, shapeStoredFile } from '../lib/storedFiles.js'

const router = express.Router()
router.use(authenticate)

// Uploaded workbooks are the raw source behind every register, so only the
// roles that can already import or administer data may list and fetch them.
router.use(requireRole('admin', 'manager'))

/** List file metadata (never the bytes, never a credential). */
router.get('/', async (req, res, next) => {
  try {
    const rows = await listStoredFiles({
      module: String(req.query.module || ''),
      kind: String(req.query.kind || ''),
      recordId: String(req.query.recordId || ''),
      limit: req.query.limit,
    })
    res.set('Cache-Control', 'private, no-store')
    res.json({ items: rows.map(shapeStoredFile) })
  } catch (error) {
    next(error)
  }
})

/**
 * Download one stored file. The original filename is preserved on the response,
 * and the bytes are streamed from the storage backend so large workbooks never
 * have to fit in server memory.
 */
router.get('/:id', async (req, res, next) => {
  try {
    const row = await getStoredFile(req.params.id)
    if (!row) throw new HttpError(404, 'File not found')

    const object = await openStoredFile(row)
    if (!object?.stream) throw new HttpError(404, 'The stored file is no longer available')

    const ascii = row.original_name.replace(/[^\x20-\x7e]+/g, '_').replace(/["\\]/g, '_')
    res.set('Content-Type', row.content_type || 'application/octet-stream')
    res.set('Cache-Control', 'private, no-store')
    res.set('X-Content-Type-Options', 'nosniff')
    res.set(
      'Content-Disposition',
      `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(row.original_name)}`,
    )
    if (object.contentLength != null) res.set('Content-Length', String(object.contentLength))

    object.stream.on('error', (error) => {
      if (!res.headersSent) next(error)
      else res.destroy(error)
    })
    // A browser that cancels a download must not leave the storage stream
    // downloading the rest of a large workbook in the background.
    res.on('close', () => object.stream.destroy())
    object.stream.pipe(res)
  } catch (error) {
    next(error)
  }
})

/** Permanently remove one file (metadata and bytes). Administrators only. */
router.delete('/:id', requireAdmin, async (req, res, next) => {
  try {
    const row = await getStoredFile(req.params.id)
    if (!row) throw new HttpError(404, 'File not found')
    await deleteStoredFile(row)
    res.json({ ok: true })
  } catch (error) {
    next(error)
  }
})

export default router
