import express from 'express'
import { authenticate, requireAdmin } from '../auth.js'
import { cleanupExpired, listDeleted, purgeRecords, restoreRecords } from '../lib/recycleBin.js'

const router = express.Router()
router.use(authenticate, requireAdmin)

// Deleted records, newest first, with the time left in the 72-hour window.
router.get('/', async (req, res, next) => {
  try {
    const data = await listDeleted({
      search: req.query.search,
      module: req.query.module,
      from: req.query.from,
      to: req.query.to,
      page: req.query.page,
      pageSize: req.query.pageSize,
    })
    res.set('Cache-Control', 'no-store')
    res.json(data)
  } catch (error) {
    next(error)
  }
})

router.post('/bulk-restore', async (req, res, next) => {
  try {
    const result = await restoreRecords(req.body?.ids, req.user)
    res.json(result)
  } catch (error) {
    next(error)
  }
})

router.post('/:id/restore', async (req, res, next) => {
  try {
    const result = await restoreRecords([req.params.id], req.user)
    if (!result.restored) {
      return res.status(409).json({ error: result.failed[0]?.reason || 'This record could not be restored' })
    }
    res.json({ ok: true, ...result })
  } catch (error) {
    next(error)
  }
})

// Permanent deletion removes the stored snapshot only: the source row is
// already gone, so nothing else in the database changes.
router.delete('/:id', async (req, res, next) => {
  try {
    const result = await purgeRecords([req.params.id])
    if (!result.deleted) return res.status(404).json({ error: 'This record is no longer in the Recycle Bin' })
    res.json({ ok: true, ...result })
  } catch (error) {
    next(error)
  }
})

router.post('/purge-expired', async (req, res, next) => {
  try {
    const deleted = await cleanupExpired()
    res.json({ ok: true, deleted })
  } catch (error) {
    next(error)
  }
})

export default router
