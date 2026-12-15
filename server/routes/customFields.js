import express from 'express'
import { authenticate, requireRole } from '../auth.js'
import { query, tx } from '../db.js'
import { HttpError } from '../lib/http.js'
import {
  createCustomColumn,
  deactivateCustomColumn,
  listCustomColumns,
  shapeCustomColumn,
  updateCustomColumn,
} from '../lib/customFields.js'
import { writeAudit } from '../lib/audit.js'

const router = express.Router()
router.use(authenticate)

router.get('/', async (req, res, next) => {
  try {
    const module = String(req.query.module || 'assessments')
    if (req.user.role === 'engineer' && module !== 'hardware') {
      return res.status(403).json({ error: 'Engineers can access Hardware custom columns only' })
    }
    const columns = await listCustomColumns(module, { includeInactive: req.query.includeInactive === '1' })
    res.json({ items: columns })
  } catch (error) {
    next(error)
  }
})

router.post('/', requireRole('admin', 'engineer'), async (req, res, next) => {
  try {
    if (req.user.role === 'engineer' && String(req.body?.module || '') !== 'hardware') {
      return res.status(403).json({ error: 'Engineers can manage Hardware custom columns only' })
    }
    const column = await createCustomColumn(req.body, req.user)
    await tx((scoped) =>
      writeAudit(scoped, {
        module: 'custom-columns',
        recordId: column.id,
        action: 'column-create',
        label: column.label,
        user: req.user,
        changes: [{ field: 'label', label: 'Column name', from: null, to: column.label }],
      }),
    )
    res.status(201).json({ item: column })
  } catch (error) {
    next(error)
  }
})

router.patch('/:id', requireRole('admin', 'engineer'), async (req, res, next) => {
  try {
    // Columns belong to a module, so they are looked up by id rather than
    // through one module's list: SAM columns are editable too.
    const beforeRows = await query('SELECT * FROM custom_columns WHERE id = ?', [req.params.id])
    if (!beforeRows.length) throw new HttpError(404, 'Custom column not found')
    const before = shapeCustomColumn(beforeRows[0])
    if (req.user.role === 'engineer' && before.module !== 'hardware') {
      return res.status(403).json({ error: 'Engineers can manage Hardware custom columns only' })
    }
    const column = await updateCustomColumn(req.params.id, req.body, req.user)
    const changes = []
    if (before.label !== column.label) changes.push({ field: 'label', label: 'Column name', from: before.label, to: column.label })
    if (before.required !== column.required) changes.push({ field: 'required', label: 'Mandatory', from: before.required, to: column.required })
    await tx((scoped) =>
      writeAudit(scoped, {
        module: 'custom-columns',
        recordId: column.id,
        action: 'column-update',
        label: column.label,
        user: req.user,
        changes,
      }),
    )
    res.json({ item: column })
  } catch (error) {
    next(error)
  }
})

router.delete('/:id', requireRole('admin', 'engineer'), async (req, res, next) => {
  try {
    const rows = await query('SELECT module FROM custom_columns WHERE id = ?', [req.params.id])
    if (req.user.role === 'engineer' && rows[0]?.module !== 'hardware') {
      return res.status(403).json({ error: 'Engineers can manage Hardware custom columns only' })
    }
    const column = await deactivateCustomColumn(req.params.id, req.user)
    await tx((scoped) =>
      writeAudit(scoped, {
        module: 'custom-columns',
        recordId: column.id,
        action: 'column-delete',
        label: column.label,
        user: req.user,
        changes: [],
      }),
    )
    res.json({ ok: true, item: column })
  } catch (error) {
    next(error)
  }
})

export { shapeCustomColumn }
export default router
