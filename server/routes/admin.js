import express from 'express'
import { tx } from '../db.js'
import { authenticate, requireAdmin } from '../auth.js'
import { HttpError } from '../lib/http.js'
import { writeAudit } from '../lib/audit.js'
import { deleteObject } from '../lib/storage.js'

const router = express.Router()
router.use(authenticate, requireAdmin)

/**
 * Removes every business record while keeping user accounts, roles, schema and
 * configuration intact. The caller must type CLEAR, so a stray request cannot
 * wipe genuine company data.
 */
router.post('/clear-data', async (req, res, next) => {
  try {
    if (String(req.body?.confirm || '').trim().toUpperCase() !== 'CLEAR') {
      throw new HttpError(400, 'Type CLEAR to confirm permanent deletion of business records')
    }

    const { counts, storedFiles } = await tx(async (scoped) => {
      const countOf = async (table) => {
        const rows = await scoped.query(`SELECT COUNT(*) AS total FROM ${table}`)
        return Number(rows[0]?.total || 0)
      }
      const removed = {
        assessments: await countOf('assessments'),
        vendors: await countOf('vendors'),
        software: await countOf('software_assets'),
        imports: await countOf('imports'),
      }
      // Every registered file is removed from storage after the transaction
      // commits. The legacy imports.stored_path column is included so files
      // saved before the stored_files register existed are cleaned up too.
      const files = [
        ...(await scoped.query('SELECT storage_key FROM stored_files')).map((row) => row.storage_key),
        ...(await scoped.query('SELECT stored_path FROM imports')).map((row) => row.stored_path),
      ].filter(Boolean)
      // Year-wise periods and custom values are keyed by record id, not by a
      // foreign key. Remove them with the records so a later import cannot see
      // stale FY'26 F values that no longer belong to any assessment.
      await scoped.query('DELETE FROM assessment_periods')
      await scoped.query('DELETE FROM custom_values WHERE record_id IN (SELECT id FROM assessments)')
      await scoped.query("DELETE FROM recycle_bin WHERE module = 'assessments'")
      await scoped.query('DELETE FROM stored_files')
      await scoped.query('DELETE FROM import_sheets')
      await scoped.query('DELETE FROM imports')
      await scoped.query('DELETE FROM software_assets')
      await scoped.query('DELETE FROM assessments')
      await scoped.query('DELETE FROM vendors')
      // A destructive operation must be traceable even though it removes rows:
      // the audit entry survives because it holds no foreign key.
      await writeAudit(scoped, {
        module: 'admin',
        recordId: null,
        action: 'clear-data',
        label: `Cleared ${removed.assessments} assessment(s), ${removed.vendors} vendor(s), ${removed.software} software record(s), ${removed.imports} import(s)`,
        user: req.user,
        changes: Object.entries(removed).map(([field, total]) => ({ field, label: field, from: total, to: 0 })),
      })
      return { counts: removed, storedFiles: files }
    })

    // Stored workbooks belong to the removed imports; drop them after commit.
    // A missing object never fails the clear operation.
    for (const key of new Set(storedFiles)) {
      await deleteObject(key).catch((error) =>
        console.warn('[brillo] could not delete stored object during clear-data:', error.message),
      )
    }

    res.json({ ok: true, removed: counts })
  } catch (error) {
    next(error)
  }
})

export default router
