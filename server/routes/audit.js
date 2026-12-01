import express from 'express'
import { authenticate, requireAdmin } from '../auth.js'
import { listAudit } from '../lib/audit.js'

const router = express.Router()
// The audit trail exposes who changed what, across the whole application. The
// navigation already restricts it to administrators, so the API must too:
// hiding the page in the browser is not an access control.
router.use(authenticate, requireAdmin)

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
