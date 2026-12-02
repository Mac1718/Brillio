/**
 * Storage abstraction tests.
 *
 * These exercise the local driver only, in a throwaway directory. The Azure
 * driver uses the same interface and is covered by the deployment guide's
 * staging checklist, because talking to Blob Storage needs a real account.
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brillo-storage-'))
process.env.DATA_DIR = dataDir
process.env.UPLOAD_DIR = path.join(dataDir, 'uploads')
process.env.STORAGE_DRIVER = 'local'
process.env.NODE_ENV = 'development'

const { putObject, getObject, deleteObject, checkStorage, safeOriginalName, storageKeyFor, mimeFor } =
  await import('../server/lib/storage.js')

const readStream = async (stream) => {
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)
  return Buffer.concat(chunks)
}

after(() => fs.rmSync(dataDir, { recursive: true, force: true }))

test('put, read and delete an object through the storage interface', async () => {
  const body = Buffer.from('column,value\nasset,1\n')
  const stored = await putObject({
    module: 'assessments',
    recordId: 'rec-1',
    buffer: body,
    originalName: 'Register July.xlsx',
  })
  assert.equal(stored.provider, 'local')
  assert.equal(stored.size, body.length)
  assert.match(stored.key, /^assessments\/rec-1\/[0-9a-f-]{36}-Register_July\.xlsx$/)
  assert.equal(stored.checksum.length, 64)

  const object = await getObject(stored.key)
  assert.ok(object)
  assert.equal(object.contentLength, body.length)
  assert.equal((await readStream(object.stream)).toString(), body.toString())

  await deleteObject(stored.key)
  assert.equal(await getObject(stored.key), null)
})

test('the same original filename never overwrites an earlier upload', async () => {
  const first = await putObject({ module: 'software', recordId: null, buffer: Buffer.from('a'), originalName: 'same.xlsx' })
  const second = await putObject({ module: 'software', recordId: null, buffer: Buffer.from('b'), originalName: 'same.xlsx' })
  assert.notEqual(first.key, second.key)
  assert.match(second.key, /^software\/unassigned\//)
  assert.equal((await readStream((await getObject(first.key)).stream)).toString(), 'a')
  assert.equal((await readStream((await getObject(second.key)).stream)).toString(), 'b')
})

test('storage keys cannot escape the upload directory', async () => {
  const stored = await putObject({
    module: '../../etc',
    recordId: '../..',
    buffer: Buffer.from('x'),
    originalName: '../../../etc/passwd',
  })
  assert.ok(!stored.key.includes('..'), `unexpected key ${stored.key}`)
  assert.equal(await getObject('../../etc/passwd'), null)
  assert.equal(await getObject('/etc/passwd'), null)
})

test('filenames are cleaned but readable', () => {
  assert.equal(safeOriginalName('Asset Register (final).xlsx'), 'Asset_Register_final_.xlsx')
  assert.equal(safeOriginalName('../../evil.xlsx'), 'evil.xlsx')
  assert.equal(safeOriginalName('bad\r\nname.xlsx'), 'badname.xlsx')
  assert.equal(safeOriginalName(''), 'file')
  assert.equal(storageKeyFor({ module: 'assessments', recordId: 'r1', originalName: '' }).split('/').length, 3)
  assert.equal(mimeFor('x.xlsx'), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  assert.equal(mimeFor('x.unknown'), 'application/octet-stream')
})

test('readiness check reports the local target', async () => {
  const status = await checkStorage()
  assert.equal(status.ok, true)
  assert.equal(status.driver, 'local')
  assert.ok(fs.existsSync(status.target))
})
