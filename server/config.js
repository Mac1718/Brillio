import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()

const dataDir = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(root, 'data')
const uploadDir = process.env.UPLOAD_DIR ? path.resolve(process.env.UPLOAD_DIR) : path.join(dataDir, 'uploads')

for (const dir of [dataDir, uploadDir]) fs.mkdirSync(dir, { recursive: true })

const isProd = process.env.NODE_ENV === 'production'
const jwtSecret = process.env.JWT_SECRET || 'dev-only-insecure-secret-change-me'

// Company records must use one explicitly provisioned database in production.
// Falling back to a process-local SQLite file makes each deployment/instance
// appear to have a different company dataset even though accounts share roles.
if (isProd && !String(process.env.DATABASE_URL || '').trim()) {
  throw new Error('DATABASE_URL is required in production so all accounts use the shared company database')
}

if (isProd && /dev-only-insecure/.test(jwtSecret)) {
  console.warn('[brillo] JWT_SECRET is not set. Refusing to start in production with the development secret.')
  process.exit(1)
}

const parsedPort = Number(process.env.PORT)

// Storage backend. Blob storage is chosen automatically as soon as Azure
// storage configuration is present; STORAGE_DRIVER pins it explicitly.
const storageConnectionString = String(process.env.AZURE_STORAGE_CONNECTION_STRING || '').trim()
const storageAccount = String(process.env.AZURE_STORAGE_ACCOUNT || '').trim()
const requestedDriver = String(process.env.STORAGE_DRIVER || '').trim().toLowerCase()
const storageDriver = requestedDriver || (storageConnectionString || storageAccount ? 'azure' : 'local')

if (!['local', 'azure'].includes(storageDriver)) {
  throw new Error('STORAGE_DRIVER must be either "local" or "azure"')
}
if (storageDriver === 'azure' && !storageConnectionString && !storageAccount) {
  throw new Error('Azure storage needs AZURE_STORAGE_CONNECTION_STRING or AZURE_STORAGE_ACCOUNT')
}
if (isProd && storageDriver === 'local') {
  throw new Error('STORAGE_DRIVER=azure is required in production so uploaded company files survive restarts and redeploys')
}

export const config = {
  isProd,
  port: Number.isInteger(parsedPort) && parsedPort > 0 ? parsedPort : 4000,
  databaseUrl: process.env.DATABASE_URL || `sqlite:${path.join(dataDir, 'brillo.db')}`,
  dbSsl: process.env.DATABASE_SSL === 'true',
  dbPoolMax: Number(process.env.DB_POOL_MAX || 10),
  dbConnectRetries: Math.max(1, Number(process.env.DB_CONNECT_RETRIES || 10)),
  jwtSecret,
  jwtTtl: process.env.JWT_TTL || '12h',
  cookieName: 'brillo_session',
  cookieSecure: process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === 'true' : isProd,
  corsOrigin: process.env.CORS_ORIGIN || '',
  dataDir,
  uploadDir,
  maxUploadMb: Number(process.env.MAX_UPLOAD_MB || 25),
  publicDir: path.join(root, 'dist'),
  logLevel: process.env.LOG_LEVEL || 'info',
  storageDriver,
  azureStorageAccount: storageAccount,
  azureStorageConnectionString: storageConnectionString,
  azureStorageContainer: String(process.env.AZURE_STORAGE_CONTAINER || 'brillo-files').trim() || 'brillo-files',
  appInsightsConnectionString: String(process.env.APPLICATIONINSIGHTS_CONNECTION_STRING || '').trim(),
}
