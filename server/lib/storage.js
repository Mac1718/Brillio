import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { config } from '../config.js'

/**
 * File storage abstraction.
 *
 * Development and small single-host installs keep uploaded workbooks under
 * UPLOAD_DIR. Production uses Azure Blob Storage, reached with either a
 * connection string or the App Service managed identity. Callers only ever see
 * an opaque storage key, so no module needs to know where bytes live.
 *
 * Nothing here ever returns or logs a credential, and the storage account key
 * stays on the server.
 */

const UNSAFE = /[^A-Za-z0-9._-]+/g

const CONTENT_TYPES = {
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.xls': 'application/vnd.ms-excel',
  '.csv': 'text/csv',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.txt': 'text/plain',
  '.zip': 'application/zip',
  '.json': 'application/json',
}

export function mimeFor(fileName) {
  return CONTENT_TYPES[path.extname(String(fileName || '')).toLowerCase()] || 'application/octet-stream'
}

/** Original name kept for the user; only what is safe for a storage key. */
export function safeOriginalName(name) {
  const base = path
    .basename(String(name || 'file'))
    .normalize('NFC')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(UNSAFE, '_')
    .replace(/^[._]+/, '')
  return (base || 'file').slice(-120)
}

// Module and record segments are deliberately stricter than filenames: no
// dots, so a key can never contain a ".." path segment.
const segment = (value, fallback) =>
  String(value || fallback)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64) || fallback

/** `module/record/uuid-original-name` — unique, grouped and never guessable. */
export function storageKeyFor({ module, recordId, originalName }) {
  const folder = segment(module, 'files')
  const record = segment(recordId, 'unassigned')
  return `${folder}/${record}/${crypto.randomUUID()}-${safeOriginalName(originalName)}`
}

/* ------------------------------------------------------------------ local */

function localPathFor(key) {
  const relative = String(key || '')
    .split('/')
    .filter((part) => part && part !== '.' && part !== '..')
    .join(path.sep)
  const target = path.resolve(config.uploadDir, relative)
  const root = path.resolve(config.uploadDir)
  // Defence in depth: a key can never escape the upload directory.
  if (target !== root && !target.startsWith(root + path.sep)) {
    throw new Error('Invalid storage key')
  }
  return target
}

const localBackend = {
  name: 'local',

  async put(key, buffer) {
    const target = localPathFor(key)
    await fsp.mkdir(path.dirname(target), { recursive: true })
    // Write-then-rename so a crash never leaves a half-written file under the
    // final name, and a failed upload leaves no partial object behind.
    const temp = `${target}.${crypto.randomBytes(6).toString('hex')}.part`
    try {
      await fsp.writeFile(temp, buffer)
      await fsp.rename(temp, target)
    } catch (error) {
      await fsp.rm(temp, { force: true }).catch(() => {})
      throw error
    }
  },

  async read(key) {
    const target = localPathFor(key)
    let stat
    try {
      stat = await fsp.stat(target)
    } catch {
      return null
    }
    if (!stat.isFile()) return null
    return { stream: fs.createReadStream(target), contentLength: stat.size }
  },

  async remove(key) {
    await fsp.rm(localPathFor(key), { force: true })
  },

  async check() {
    await fsp.mkdir(config.uploadDir, { recursive: true })
    await fsp.access(config.uploadDir, fs.constants.W_OK)
    return config.uploadDir
  },
}

/* ------------------------------------------------------------------ azure */

let servicePromise = null
let containerEnsured = false

/** The container client, without creating anything. */
async function azureContainer() {
  if (!servicePromise) {
    servicePromise = (async () => {
      const { BlobServiceClient } = await import('@azure/storage-blob')
      if (config.azureStorageConnectionString) {
        return BlobServiceClient.fromConnectionString(config.azureStorageConnectionString)
      }
      const { DefaultAzureCredential } = await import('@azure/identity')
      return new BlobServiceClient(
        `https://${config.azureStorageAccount}.blob.core.windows.net`,
        new DefaultAzureCredential(),
      )
    })().catch((error) => {
      // Do not cache a failed client: the next request retries the connection.
      servicePromise = null
      throw error
    })
  }
  const service = await servicePromise
  return service.getContainerClient(config.azureStorageContainer)
}

/** Container for writes only: creation happens on the first upload, never in a probe. */
async function azureWritableContainer() {
  const container = await azureContainer()
  if (!containerEnsured) {
    await container.createIfNotExists()
    containerEnsured = true
  }
  return container
}

const azureBackend = {
  name: 'azure',

  async put(key, buffer) {
    const container = await azureWritableContainer()
    await container.getBlockBlobClient(key).uploadData(buffer, {
      blobHTTPHeaders: { blobContentType: mimeFor(key) },
    })
  },

  async read(key) {
    const container = await azureContainer()
    const blob = container.getBlobClient(key)
    // exists() answers false for a missing container too, so a fresh install
    // reports "not found" instead of a raw 404 from the SDK.
    if (!(await blob.exists())) return null
    const download = await blob.download(0)
    return { stream: download.readableStreamBody, contentLength: download.contentLength }
  },

  async remove(key) {
    const container = await azureContainer()
    try {
      await container.getBlobClient(key).deleteIfExists()
    } catch (error) {
      // Nothing to delete when the whole container is gone.
      if (error.code !== 'ContainerNotFound') throw error
    }
  },

  async check() {
    const container = await azureContainer()
    if (!(await container.exists())) {
      throw new Error(`container "${container.containerName}" does not exist`)
    }
    return container.containerName
  },
}

const backends = { local: localBackend, azure: azureBackend }
const backend = () => backends[config.storageDriver] || localBackend

/* ------------------------------------------------------------------- API */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Store one buffer. Returns the metadata the database needs; the caller then
 * writes the `stored_files` row in the same request. The key is generated once,
 * so retrying a failed write overwrites the same object rather than leaking one.
 */
export async function putObject({ module, recordId = null, buffer, originalName }) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error('Nothing to store')
  const key = storageKeyFor({ module, recordId, originalName })
  const store = backend()

  let lastError
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      await store.put(key, buffer)
      return {
        key,
        provider: store.name,
        size: buffer.length,
        contentType: mimeFor(originalName),
        originalName: safeOriginalName(originalName),
        checksum: crypto.createHash('sha256').update(buffer).digest('hex'),
      }
    } catch (error) {
      lastError = error
      // Blob commits are atomic and local writes are renamed into place, so
      // this only clears an interrupted attempt.
      await store.remove(key).catch(() => {})
      if (attempt < 3) await sleep(200 * attempt)
    }
  }
  throw lastError
}

/** A streaming read for downloads, or null when the object is gone. */
export async function getObject(key) {
  if (!key) return null
  return backend().read(key)
}

/** Delete one object. Throws when the backend refuses, so a row is not dropped on a failed delete. */
export async function deleteObject(key) {
  if (!key) return
  await backend().remove(key)
}

/** Used by the readiness probe; never throws. */
export async function checkStorage() {
  const driver = backend().name
  try {
    return { driver, ok: true, target: await backend().check() }
  } catch (error) {
    return { driver, ok: false, error: error.message }
  }
}
