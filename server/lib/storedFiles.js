import crypto from 'node:crypto'
import { one, query } from '../db.js'
import { HttpError } from './http.js'
import { deleteObject, getObject, putObject } from './storage.js'

/**
 * The `stored_files` table is the register of every file the application keeps:
 * which module it belongs to, which record it documents, the original name the
 * user uploaded, and the opaque storage key. Binary content never goes into
 * PostgreSQL — only this metadata does.
 */

const displayName = (name) =>
  String(name || 'file')
    // Header injection and control characters have no place in a filename.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .slice(0, 240) || 'file'

export function shapeStoredFile(row) {
  return {
    id: row.id,
    module: row.module,
    recordId: row.record_id || null,
    kind: row.kind,
    originalName: row.original_name,
    provider: row.provider,
    contentType: row.content_type || 'application/octet-stream',
    sizeBytes: Number(row.size_bytes || 0),
    checksum: row.checksum || null,
    createdAt: row.created_at,
  }
}

/**
 * Store a buffer and register it. On a database failure the object is removed
 * again, so a failed request never leaves an orphaned file behind.
 */
export async function saveUpload({ module, recordId = null, kind = 'upload', file, user }) {
  if (!file?.buffer?.length) throw new Error('No file content was uploaded')
  const stored = await putObject({
    module,
    recordId,
    buffer: file.buffer,
    originalName: file.originalname,
  })
  const record = {
    id: crypto.randomUUID(),
    module: String(module || 'files'),
    recordId: recordId ? String(recordId) : null,
    kind: String(kind || 'upload'),
    originalName: displayName(file.originalname || stored.originalName),
    storageKey: stored.key,
    provider: stored.provider,
    contentType: stored.contentType,
    sizeBytes: stored.size,
    checksum: stored.checksum,
    createdBy: user?.id || null,
    createdAt: new Date().toISOString(),
  }
  try {
    await query(
      `INSERT INTO stored_files
         (id, module, record_id, kind, original_name, storage_key, provider, content_type, size_bytes, checksum, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        record.id,
        record.module,
        record.recordId,
        record.kind,
        record.originalName,
        record.storageKey,
        record.provider,
        record.contentType,
        record.sizeBytes,
        record.checksum,
        record.createdBy,
        record.createdAt,
      ],
    )
  } catch (error) {
    await deleteObject(record.storageKey).catch(() => {})
    throw error
  }
  return record
}

/** Roll back a file whose surrounding database work failed. */
export async function discardUpload(record) {
  if (!record) return
  await deleteObject(record.storageKey).catch(() => {})
  await query('DELETE FROM stored_files WHERE id = ?', [record.id]).catch(() => {})
}

export async function getStoredFile(id) {
  const row = await one('SELECT * FROM stored_files WHERE id = ?', [String(id || '')])
  return row || null
}

export async function listStoredFiles({ module = '', kind = '', recordId = '', limit = 100 } = {}) {
  const where = []
  const params = []
  if (module) {
    where.push('module = ?')
    params.push(module)
  }
  if (kind) {
    where.push('kind = ?')
    params.push(kind)
  }
  if (recordId) {
    where.push('record_id = ?')
    params.push(recordId)
  }
  const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 500)
  const rows = await query(
    `SELECT * FROM stored_files ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC LIMIT ?`,
    [...params, safeLimit],
  )
  return rows
}

export async function openStoredFile(row) {
  return getObject(row.storage_key)
}

export async function deleteStoredFile(row) {
  try {
    await deleteObject(row.storage_key)
  } catch (error) {
    // Keep the register entry when the bytes could not be removed, so the
    // delete can be retried instead of leaving an unreachable object behind.
    throw new HttpError(502, 'The file could not be removed from storage. Nothing was deleted — try again.')
  }
  await query('DELETE FROM stored_files WHERE id = ?', [row.id])
}
