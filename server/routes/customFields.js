import express from 'express'
import { authenticate, requireWrite } from '../auth.js'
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
    const columns = await listCustomColumns(module, { includeInactive: req.query.includeInactive === '1' })
    res.json({ items: columns })
  } catch (error) {
    next(error)
  }
})

router.post('/', requireWrite, async (req, res, next) => {
  try {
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

router.patch('/:id', requireWrite, async (req, res, next) => {
  try {
    // Columns belong to a module, so they are looked up by id rather than
    // through one module's list: SAM columns are editable too.
    const beforeRows = await query('SELECT * FROM custom_columns WHERE id = ?', [req.params.id])
    if (!beforeRows.length) throw new HttpError(404, 'Custom column not found')
    const before = shapeCustomColumn(beforeRows[0])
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

router.delete('/:id', requireWrite, async (req, res, next) => {
  try {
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
