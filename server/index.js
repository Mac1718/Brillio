import express from 'express'
import cookieParser from 'cookie-parser'
import helmet from 'helmet'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { config } from './config.js'
import { initDb, closeDb } from './db.js'
import { migrate } from './migrations.js'
import { hashPassword } from './auth.js'
import { authenticate } from './auth.js'
import { HttpError } from './lib/http.js'
import { one, query } from './db.js'
import authRoutes from './routes/auth.js'
import userRoutes from './routes/users.js'
import assessmentRoutes from './routes/assessments.js'
import vendorRoutes from './routes/vendors.js'
import analyticsRoutes from './routes/analytics.js'
import datasetRoutes from './routes/dataset.js'
import softwareRoutes from './routes/software.js'
import adminRoutes from './routes/admin.js'
import recycleBinRoutes from './routes/recycleBin.js'
import exportRoutes from './routes/exports.js'
import excelRoutes from './routes/excel.js'
import financialRoutes from './routes/financial.js'
import budgetRoutes from './routes/budget.js'
import customFieldRoutes from './routes/customFields.js'
import auditRoutes from './routes/audit.js'
import filesRoutes from './routes/files.js'
import hardwareRoutes from './routes/hardware.js'
import { cleanupExpired } from './lib/recycleBin.js'
import { checkStorage } from './lib/storage.js'

// Application Insights is optional and never blocks startup: it turns on when a
// connection string is present and a monitoring failure only logs a warning.
if (config.appInsightsConnectionString) {
  try {
    const { useAzureMonitor } = await import('applicationinsights')
    // The OpenTelemetry HTTP instrumentation is switched off: request logging is
    // already done here as structured JSON, and disabling it keeps headers and
    // cookies out of telemetry entirely.
    useAzureMonitor({
      azureMonitorOptions: { connectionString: config.appInsightsConnectionString },
      instrumentationOptions: { http: { enabled: false } },
    })
    console.log('[brillo] Application Insights telemetry enabled')
  } catch (error) {
    console.warn('[brillo] Application Insights could not start:', error.message)
  }
}

const app = express()

app.disable('x-powered-by')
app.set('trust proxy', 1)

// CSP is left to the deployment platform: the SPA loads a webfont stylesheet.
app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false }))
app.use(express.json({ limit: '2mb' }))
app.use(express.urlencoded({ extended: false }))
app.use(cookieParser())

if (config.corsOrigin) {
  const allowed = config.corsOrigin.split(',').map((origin) => origin.trim())
  app.use((req, res, next) => {
    const origin = req.headers.origin
    if (origin && allowed.includes(origin)) {
      res.set('Access-Control-Allow-Origin', origin)
      res.set('Access-Control-Allow-Credentials', 'true')
      res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization')
      res.set('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS')
    }
    if (req.method === 'OPTIONS') return res.sendStatus(204)
    next()
  })
}

app.use((req, res, next) => {
  const started = Date.now()
  const requestId = crypto.randomUUID()
  res.set('X-Request-Id', requestId)
  res.locals.requestId = requestId
  res.on('finish', () => {
    if (config.logLevel === 'silent') return
    const durationMs = Date.now() - started
    // Structured lines are what Azure App Service log streaming, Log Analytics
    // and Application Insights read best.
    const line = config.isProd
      ? JSON.stringify({
          time: new Date().toISOString(),
          level: res.statusCode >= 500 ? 'error' : 'info',
          method: req.method,
          path: req.originalUrl,
          status: res.statusCode,
          durationMs,
          requestId,
        })
      : `${new Date().toISOString()} ${req.method} ${req.originalUrl} ${res.statusCode} ${durationMs}ms ${requestId}`
    if (res.statusCode >= 500) console.error(line)
    else if (config.logLevel !== 'error') console.log(line)
  })
  next()
})

// Liveness probe: cheap, database only, used by the App Service health check.
app.get('/api/health', async (req, res) => {
  try {
    await one('SELECT 1 AS ok')
    res.json({ status: 'ok', time: new Date().toISOString() })
  } catch {
    res.status(503).json({ status: 'degraded' })
  }
})

// Readiness probe: also proves the configured file storage is reachable, so a
// bad Blob configuration is visible before users upload anything.
app.get('/api/health/ready', async (req, res) => {
  let database = true
  try {
    await one('SELECT 1 AS ok')
  } catch {
    database = false
  }
  const storage = await checkStorage()
  const ok = database && storage.ok
  res.status(ok ? 200 : 503).json({
    status: ok ? 'ok' : 'degraded',
    database,
    storage,
    time: new Date().toISOString(),
  })
})

app.use('/api/auth', authRoutes)
// Engineer sessions are restricted at the API boundary, independently of the
// SPA navigation. Authentication/profile endpoints stay available; business
// APIs are limited to Hardware and Hardware custom-column management.
app.use('/api', (req, res, next) => {
  const businessApi = [
    '/users', '/assessments', '/vendors', '/analytics', '/dataset', '/software', '/admin', '/hardware',
    '/recycle-bin', '/exports', '/excel', '/financial', '/budget', '/custom-fields', '/audit', '/files',
  ]
  if (!businessApi.some((prefix) => req.path === prefix || req.path.startsWith(`${prefix}/`))) return next()
  return authenticate(req, res, () => {
    if (req.user.role !== 'engineer') return next()
    if (req.path === '/hardware' || req.path.startsWith('/hardware/')) return next()
    if (req.path === '/custom-fields' || req.path.startsWith('/custom-fields/')) {
      if (req.method === 'GET' && String(req.query.module || '') === 'hardware') return next()
      if (req.method === 'POST' && String(req.body?.module || '') === 'hardware') return next()
      if (['PATCH', 'DELETE'].includes(req.method)) return next()
    }
    return res.status(403).json({ error: 'Engineers can access Hardware & Components only' })
  })
})
app.use('/api/users', userRoutes)
app.use('/api/assessments', assessmentRoutes)
app.use('/api/vendors', vendorRoutes)
app.use('/api/analytics', analyticsRoutes)
app.use('/api/dataset', datasetRoutes)
app.use('/api/software', softwareRoutes)
app.use('/api/admin', adminRoutes)
app.use('/api/recycle-bin', recycleBinRoutes)
app.use('/api/exports', exportRoutes)
app.use('/api/excel', excelRoutes)
app.use('/api/financial', financialRoutes)
app.use('/api/budget', budgetRoutes)
app.use('/api/custom-fields', customFieldRoutes)
app.use('/api/audit', auditRoutes)
app.use('/api/files', filesRoutes)
app.use('/api/hardware', hardwareRoutes)

app.use('/api', (req, res) => {
  res.status(404).json({ error: `No API route for ${req.method} ${req.originalUrl}` })
})

const indexHtml = path.join(config.publicDir, 'index.html')
if (fs.existsSync(indexHtml)) {
  app.use(express.static(config.publicDir, { index: false, maxAge: config.isProd ? '1h' : 0 }))
  app.get('*', (req, res) => res.sendFile(indexHtml))
} else {
  app.get('/', (req, res) => {
    res.status(200).json({ service: 'brillo IT assessment API', ui: 'Run "npm run build" to serve the dashboard from this process.' })
  })
}

app.use((error, req, res, next) => {
  if (error instanceof HttpError) {
    return res.status(error.status).json({ error: error.message, ...(error.details ? { details: error.details } : {}) })
  }
  if (error?.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ error: `The file is larger than ${config.maxUploadMb} MB` })
  }
  if (error?.code === 'LIMIT_FILE_COUNT' || error?.code === 'LIMIT_UNEXPECTED_FILE') {
    return res.status(400).json({ error: 'Upload one file at a time' })
  }
  if (error?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Request body is not valid JSON' })
  }
  if (error?.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Request body is too large' })
  }
  const requestId = res.locals.requestId
  console.error('[brillo] unhandled request error', {
    requestId,
    method: req.method,
    path: req.originalUrl,
    error: error?.message,
    stack: error?.stack,
  })
  res.status(500).json({
    error: 'The request could not be completed because of a server error.',
    requestId,
  })
})

/**
 * First-administrator provisioning. Credentials come only from the deployment
 * environment (never source code), and this runs only while the users table is
 * still empty. Every later account must be created by an admin.
 */
async function ensureBootstrapAdmin() {
  const email = (process.env.BOOTSTRAP_ADMIN_EMAIL || '').trim().toLowerCase()
  const password = process.env.BOOTSTRAP_ADMIN_PASSWORD || ''
  if (!email || !password) return
  const count = await one('SELECT COUNT(*) AS total FROM users')
  if (Number(count?.total || 0) > 0) return
  const existing = await one('SELECT id FROM users WHERE email = ?', [email])
  if (existing) return
  const now = new Date().toISOString()
  await query(
    `INSERT INTO users (id, name, email, password_hash, role, is_active, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'admin', 1, ?, ?)`,
    [crypto.randomUUID(), process.env.BOOTSTRAP_ADMIN_NAME || 'Administrator', email, await hashPassword(password), now, now],
  )
  console.log('[brillo] created the initial administrator from environment variables')
}

async function start() {
  await initDb()
  await migrate()
  await ensureBootstrapAdmin()

  // Recycle-bin expiry runs on the server, never in the browser. Expired
  // snapshots are only removed once their full 72 hours have elapsed.
  const sweep = async () => {
    try {
      const removed = await cleanupExpired()
      if (removed) console.log(`[brillo] permanently removed ${removed} expired recycle bin record(s)`)
    } catch (error) {
      console.error('[brillo] recycle bin cleanup failed', error)
    }
  }
  await sweep()
  const cleanupTimer = setInterval(sweep, 10 * 60 * 1000)
  cleanupTimer.unref?.()

  const server = app.listen(config.port, process.env.HOST || '0.0.0.0', () => {
    console.log(`[brillo] API listening on http://localhost:${config.port} (${config.isProd ? 'production' : 'development'})`)
    console.log(
      config.storageDriver === 'azure'
        ? `[brillo] file storage: Azure Blob (container ${config.azureStorageContainer})`
        : `[brillo] file storage: local disk (${config.uploadDir})`,
    )
  })

  const shutdown = async (signal) => {
    console.log(`[brillo] ${signal} received, shutting down`)
    server.close(async () => {
      await closeDb()
      process.exit(0)
    })
  }
  process.on('SIGINT', () => shutdown('SIGINT'))
  process.on('SIGTERM', () => shutdown('SIGTERM'))
}

start().catch((error) => {
  console.error('[brillo] failed to start', error)
  process.exit(1)
})

export default app
