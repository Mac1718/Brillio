import express from 'express'
import { authenticate } from '../auth.js'
import { listAudit } from '../lib/audit.js'

const router = express.Router()
router.use(authenticate)

/** GET /api/audit?module=&action=&recordId=&limit=&offset= */
router.get('/', async (req, res, next) => {
  try {
    const data = await listAudit({
      module: req.query.module ? String(req.query.module) : null,
      action: req.query.action ? String(req.query.action) : null,
      recordId: req.query.recordId ? String(req.query.recordId) : null,
      limit: req.query.limit,
      offset: req.query.offset,
    })
    res.json(data)
  } catch (error) {
    next(error)
  }
})

export default router
