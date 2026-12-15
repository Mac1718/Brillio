import express from 'express'
import crypto from 'node:crypto'
import { one, query, tx, getDialect } from '../db.js'
import { authenticate, requireAdmin, verifyPassword, hashPassword } from '../auth.js'
import { sendEmail, isEmailConfigured } from '../lib/mailer.js'
import { HttpError } from '../lib/http.js'
import { financialYearLabel, assessmentFinancialYear, computeSummary, totalAllocations, listFinancialYears, getConfig, normalizeBudgetType } from '../lib/budget.js'
import { totalFinancialYearSpend } from '../lib/fySpend.js'

const router = express.Router()
router.use(authenticate)

const num = (value) => (value == null || value === '' || !Number.isFinite(Number(value)) ? 0 : Number(value))
const round = (value) => Math.round(value * 100) / 100
const money = (value) => round(num(value))


async function activeManagers() {
  return query("SELECT id, name, email FROM users WHERE role = 'manager' AND is_active = 1")
}

async function reauth(req, body) {
  const email = String(body?.email || body?.auth?.email || req.user.email || '').trim().toLowerCase()
  const password = String(body?.password || body?.auth?.password || '')
  if (!email || !password) throw new HttpError(422, 'Reauthentication requires your email and password')
  if (email !== String(req.user.email || '').trim().toLowerCase()) {
    throw new HttpError(403, 'Reauthentication email must match the signed-in account')
  }
  const user = await one('SELECT * FROM users WHERE email = ?', [email])
  if (!user || !Number(user.is_active)) throw new HttpError(401, 'Account is not active')
  const ok = await verifyPassword(password, user.password_hash)
  if (!ok) throw new HttpError(401, 'Incorrect password')
  if (user.role !== 'admin') throw new HttpError(403, 'Only administrators can change the annual budget')
  return user
}

async function notifyManagers(transactionId, subject, body) {
  const managers = await activeManagers()
  const now = new Date().toISOString()
  if (!managers.length) return { sent: 0, failed: 0, skipped: 0 }
  let sent = 0
  let failed = 0
  let skipped = 0
  for (const manager of managers) {
    if (!isEmailConfigured()) {
      await query(
        'INSERT INTO budget_notifications (id, transaction_id, recipient_email, status, error, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        [crypto.randomUUID(), transactionId, manager.email, 'skipped', 'Email not configured', now],
      )
      skipped += 1
      continue
    }
    const result = await sendEmail({ to: manager.email, subject, text: body })
    await query(
      'INSERT INTO budget_notifications (id, transaction_id, recipient_email, status, error, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [crypto.randomUUID(), transactionId, manager.email, result.ok ? 'sent' : 'failed', result.ok ? null : result.error, now],
    )
    if (result.ok) sent += 1
    else failed += 1
  }
  return { sent, failed, skipped }
}

async function lockedFinancialPosition(scoped, financialYear, costType) {
  const suffix = getDialect() === 'postgres' ? ' FOR UPDATE' : ''
  const configs = await scoped.query(`SELECT * FROM annual_budgets WHERE financial_year = ? AND cost_type = ?${suffix}`, [financialYear, costType])
  const config = configs[0]
  if (!config) return null
  const startYear = Number(String(financialYear).match(/FY\s*(\d{4})/)?.[1])
  const allocations = await totalFinancialYearSpend(startYear, costType)
  const initial = num(config.initial_amount)
  const additions = num(config.additions)
  const deductions = num(config.deductions)
  return {
    config,
    costType,
    available: money(initial + additions - deductions - allocations),
  }
}

function formatMoney(value) {
  return `₹${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

// GET /api/budget/email-status — tells the UI whether manager email can be sent.
router.get('/email-status', async (req, res, next) => {
  try {
    const managers = await activeManagers()
    res.json({ configured: isEmailConfigured(), managerCount: managers.length })
  } catch (error) {
    next(error)
  }
})

// GET /api/budget/years
router.get('/years', async (req, res, next) => {
  try {
    const years = await listFinancialYears()
    res.json({ items: years })
  } catch (error) {
    next(error)
  }
})

router.get('/exchange-rate', async (req, res, next) => {
  try {
    const row = await one("SELECT pair, rate, updated_by, updated_at FROM budget_exchange_rates WHERE pair = 'USD_INR'")
    res.set('Cache-Control', 'private, no-store')
    res.json({ pair: row?.pair || 'USD_INR', rate: Number(row?.rate || 82), updatedBy: row?.updated_by || null, updatedAt: row?.updated_at || null })
  } catch (error) {
    next(error)
  }
})

router.get('/exchange-rate/history', requireAdmin, async (_req, res, next) => {
  try {
    const rows = await query("SELECT * FROM budget_exchange_rate_history WHERE pair = 'USD_INR' ORDER BY created_at DESC LIMIT 100")
    res.json({ items: rows })
  } catch (error) {
    next(error)
  }
})

router.put('/exchange-rate', requireAdmin, async (req, res, next) => {
  try {
    const rate = Number(req.body?.rate)
    if (!Number.isFinite(rate) || rate <= 0 || rate > 100000) {
      return res.status(422).json({ error: 'Exchange rate must be a valid number greater than zero' })
    }
    const now = new Date().toISOString()
    let previousRate = null
    await tx(async (scoped) => {
      const suffix = getDialect() === 'postgres' ? ' FOR UPDATE' : ''
      const current = await scoped.query(`SELECT rate FROM budget_exchange_rates WHERE pair = 'USD_INR'${suffix}`)
      previousRate = Number(current[0]?.rate ?? 82)
      await scoped.query(
        `INSERT INTO budget_exchange_rates (pair, rate, updated_by, updated_at) VALUES ('USD_INR', ?, ?, ?)
         ON CONFLICT(pair) DO UPDATE SET rate = excluded.rate, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
        [rate, req.user.id, now],
      )
      await scoped.query(
        `INSERT INTO budget_exchange_rate_history
           (id, pair, previous_rate, new_rate, updated_by, updated_by_name, updated_by_role, source, created_at)
         VALUES (?, 'USD_INR', ?, ?, ?, ?, ?, 'Manual', ?)`,
        [crypto.randomUUID(), previousRate, rate, req.user.id, req.user.name, req.user.role, now],
      )
    })
    res.json({ pair: 'USD_INR', previousRate, rate, updatedBy: req.user.id, updatedAt: now })
  } catch (error) {
    next(error)
  }
})

// GET /api/budget/summary?financialYear=
router.get('/summary', async (req, res, next) => {
  try {
    const fy = financialYearLabel(req.query.financialYear || req.query.year || req.query.fy)
    if (!fy) return res.status(422).json({ error: 'A valid financial year is required' })
    const requestedType = String(req.query.costType || '').toUpperCase()
    const costType = ['CAPEX', 'OPEX'].includes(requestedType) ? requestedType : null
    const summary = await computeSummary(fy, costType)
    summary.costType = costType
    res.json(summary)
  } catch (error) {
    next(error)
  }
})

// GET /api/budget/transactions?financialYear=&type=&user=&from=&to=
router.get('/transactions', async (req, res, next) => {
  try {
    const fy = req.query.financialYear ? financialYearLabel(req.query.financialYear) : null
    const clauses = []
    const params = []
    if (fy) { clauses.push('financial_year = ?'); params.push(fy) }
    const transactionCostType = normalizeBudgetType(req.query.costType)
    if (transactionCostType) { clauses.push('cost_type = ?'); params.push(transactionCostType) }
    if (req.query.type) { clauses.push('type = ?'); params.push(String(req.query.type)) }
    if (req.query.user) { clauses.push('(LOWER(user_name) LIKE ? OR LOWER(user_id) = ?)'); params.push(`%${String(req.query.user).toLowerCase()}%`, String(req.query.user).toLowerCase()) }
    if (req.query.from) { clauses.push('created_at >= ?'); params.push(String(req.query.from)) }
    if (req.query.to) { clauses.push('created_at <= ?'); params.push(String(req.query.to)) }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    const rows = await query(`SELECT * FROM budget_transactions ${where} ORDER BY created_at DESC, id DESC`, params)
    res.json({ items: rows })
  } catch (error) {
    next(error)
  }
})

// GET /api/budget/notifications?transactionId=
router.get('/notifications', async (req, res, next) => {
  try {
    const clauses = []
    const params = []
    if (req.query.transactionId) { clauses.push('transaction_id = ?'); params.push(String(req.query.transactionId)) }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    const rows = await query(`SELECT * FROM budget_notifications ${where} ORDER BY created_at DESC`, params)
    res.json({ items: rows })
  } catch (error) {
    next(error)
  }
})

// POST /api/budget/configure
router.post('/configure', requireAdmin, async (req, res, next) => {
  try {
    const body = req.body || {}
    const fy = financialYearLabel(body.financialYear || body.year || body.fy)
    if (!fy) return res.status(422).json({ error: 'A valid financial year is required' })
    const amount = num(body.initialAmount ?? body.amount)
    const costType = normalizeBudgetType(body.costType, 'CAPEX')
    if (!Number.isFinite(Number(body.initialAmount ?? body.amount)) || amount < 0) return res.status(422).json({ error: 'Initial budget must be a valid non-negative number' })
    const user = await reauth(req, body)
    const now = new Date().toISOString()
    const existing = await getConfig(fy, costType)
    const prevInitial = existing ? money(existing.initial_amount) : 0
    const difference = money(amount - prevInitial)

    await tx(async (scoped) => {
      if (existing) {
        await scoped.query('UPDATE annual_budgets SET initial_amount = ?, updated_at = ?, configured_by = ? WHERE financial_year = ? AND cost_type = ?', [amount, now, user.id, fy, costType])
      } else {
        await scoped.query(
          'INSERT INTO annual_budgets (id, financial_year, cost_type, initial_amount, additions, deductions, currency, configured_by, configured_at, updated_at) VALUES (?, ?, ?, ?, 0, 0, ?, ?, ?, ?)',
          [crypto.randomUUID(), fy, costType, amount, body.currency || 'INR', user.id, now, now],
        )
      }
      const txId = crypto.randomUUID()
      await scoped.query(
        `INSERT INTO budget_transactions
           (id, financial_year, cost_type, type, amount, previous_value, new_value, difference, reason, reference, description, source, user_id, user_name, user_role, related_project, related_department, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          txId, fy, costType, existing ? 'budget_change' : 'configuration', difference, prevInitial, amount, difference,
          body.reason || (existing ? 'Annual budget updated' : 'Initial annual budget configured'),
          body.reference || null, body.description || null, 'Configuration',
          user.id, user.name, user.role, body.relatedProject || null, body.relatedDepartment || null, now,
        ],
      )
      // store txId for notification (best-effort outside tx)
      req._budgetTxId = txId
    })

    const txId = req._budgetTxId
    const summary = await computeSummary(fy, costType)
    const changeType = !existing ? 'Initial Configuration' : difference >= 0 ? 'Budget Increase' : 'Budget Decrease'
    const subject = `Brillio – Annual Budget Updated | ${fy}`
    const text = `Hello Manager,\n\nThe Annual Budget Control Center has been updated.\n\nChange Details:\n\nFinancial Year: ${fy}\n\nPrevious Annual Budget: ${formatMoney(prevInitial)}\n\nUpdated Annual Budget: ${formatMoney(amount)}\n\nChange Type: ${changeType}\n\nAmount Changed: ${difference >= 0 ? '+' : ''}${formatMoney(difference)}\n\nUpdated Available Budget: ${formatMoney(summary.availableBudget)}\n\nReason: ${body.reason || (existing ? 'Annual budget updated' : 'Initial annual budget configured')}\n\nModified By: ${user.name}\n\nDate & Time: ${now}\n\nPlease review the updated budget in the Brillio IT Asset Management application.\n\nRegards,\nBrillio IT Asset Management System`
    const notifyResult = await notifyManagers(txId, subject, text)

    res.json({ ok: true, transactionId: txId, summary, notifications: notifyResult })
  } catch (error) {
    next(error)
  }
})

// POST /api/budget/funds/add
router.post('/funds/add', requireAdmin, async (req, res, next) => {
  try {
    const body = req.body || {}
    const fy = financialYearLabel(body.financialYear || body.year || body.fy)
    if (!fy) return res.status(422).json({ error: 'A valid financial year is required' })
    const amount = num(body.amount)
    const costType = normalizeBudgetType(body.costType, 'CAPEX')
    if (!Number.isFinite(Number(body.amount)) || amount <= 0) return res.status(422).json({ error: 'Amount must be a valid number greater than zero' })
    const user = await reauth(req, body)
    const now = new Date().toISOString()
    let txId
    await tx(async (scoped) => {
      const position = await lockedFinancialPosition(scoped, fy, costType)
      if (!position) throw new HttpError(404, 'Configure the annual budget for this financial year first')
      const prevAvailable = position.available
      const newAdditions = money(num(position.config.additions) + amount)
      await scoped.query('UPDATE annual_budgets SET additions = ?, updated_at = ? WHERE financial_year = ? AND cost_type = ?', [newAdditions, now, fy, costType])
      txId = crypto.randomUUID()
      await scoped.query(
        `INSERT INTO budget_transactions
           (id, financial_year, cost_type, type, amount, previous_value, new_value, difference, reason, reference, description, source, user_id, user_name, user_role, related_project, related_department, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          txId, fy, costType, 'addition', amount, prevAvailable, money(prevAvailable + amount), amount,
          body.reason || 'Additional funds added', body.reference || null, body.description || null, 'Manual',
          user.id, user.name, user.role, body.relatedProject || null, body.relatedDepartment || null, now,
        ],
      )
    })

    const summary = await computeSummary(fy, costType)
    const subject = `Brillio – Annual Budget Updated | ${fy}`
    const text = `Hello Manager,\n\nThe Annual Budget Control Center has been updated.\n\nChange Details:\n\nFinancial Year: ${fy}\n\nChange Type: Funds Added\n\nAmount Changed: +${formatMoney(amount)}\n\nReason: ${body.reason || 'Additional funds added'}\n\nUpdated Available Budget: ${formatMoney(summary.availableBudget)}\n\nModified By: ${user.name}\n\nDate & Time: ${now}\n\nPlease review the updated budget in the Brillio IT Asset Management application.\n\nRegards,\nBrillio IT Asset Management System`
    const notifyResult = await notifyManagers(txId, subject, text)
    res.json({ ok: true, transactionId: txId, summary, notifications: notifyResult })
  } catch (error) {
    next(error)
  }
})

// POST /api/budget/funds/deduct
router.post('/funds/deduct', requireAdmin, async (req, res, next) => {
  try {
    const body = req.body || {}
    const fy = financialYearLabel(body.financialYear || body.year || body.fy)
    if (!fy) return res.status(422).json({ error: 'A valid financial year is required' })
    const amount = num(body.amount)
    const costType = normalizeBudgetType(body.costType, 'CAPEX')
    if (!Number.isFinite(Number(body.amount)) || amount <= 0) return res.status(422).json({ error: 'Amount must be a valid number greater than zero' })
    const user = await reauth(req, body)
    const now = new Date().toISOString()
    let txId
    await tx(async (scoped) => {
      const position = await lockedFinancialPosition(scoped, fy, costType)
      if (!position) throw new HttpError(404, 'Configure the annual budget for this financial year first')
      if (amount > position.available) throw new HttpError(422, 'Deduction exceeds the available budget')
      const prevAvailable = position.available
      const newDeductions = money(num(position.config.deductions) + amount)
      await scoped.query('UPDATE annual_budgets SET deductions = ?, updated_at = ? WHERE financial_year = ? AND cost_type = ?', [newDeductions, now, fy, costType])
      txId = crypto.randomUUID()
      await scoped.query(
        `INSERT INTO budget_transactions
           (id, financial_year, cost_type, type, amount, previous_value, new_value, difference, reason, reference, description, source, user_id, user_name, user_role, related_project, related_department, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          txId, fy, costType, 'deduction', -amount, prevAvailable, money(prevAvailable - amount), -amount,
          body.reason || 'Funds deducted', body.reference || null, body.description || null, 'Manual',
          user.id, user.name, user.role, body.relatedProject || null, body.relatedDepartment || null, now,
        ],
      )
    })

    const summary = await computeSummary(fy, costType)
    const subject = `Brillio – Annual Budget Updated | ${fy}`
    const text = `Hello Manager,\n\nThe Annual Budget Control Center has been updated.\n\nChange Details:\n\nFinancial Year: ${fy}\n\nChange Type: Funds Deducted\n\nAmount Changed: -${formatMoney(amount)}\n\nReason: ${body.reason || 'Funds deducted'}\n\nUpdated Available Budget: ${formatMoney(summary.availableBudget)}\n\nModified By: ${user.name}\n\nDate & Time: ${now}\n\nPlease review the updated budget in the Brillio IT Asset Management application.\n\nRegards,\nBrillio IT Asset Management System`
    const notifyResult = await notifyManagers(txId, subject, text)
    res.json({ ok: true, transactionId: txId, summary, notifications: notifyResult })
  } catch (error) {
    next(error)
  }
})

// GET /api/budget/export (transactions audit export) as xlsx
router.get('/export', async (req, res, next) => {
  try {
    const fy = req.query.financialYear ? financialYearLabel(req.query.financialYear) : null
    const clauses = []
    const params = []
    if (fy) { clauses.push('financial_year = ?'); params.push(fy) }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    const rows = await query(`SELECT * FROM budget_transactions ${where} ORDER BY created_at DESC`, params)
    const XLSX = await import('xlsx')
    const data = rows.map((row) => ({
      'Transaction ID': row.id,
      'Financial Year': row.financial_year,
      Type: row.type,
      Amount: row.amount,
      'Previous Value': row.previous_value,
      'New Value': row.new_value,
      Difference: row.difference,
      Reason: row.reason,
      Reference: row.reference,
      Description: row.description,
      Source: row.source,
      'Modified By': row.user_name,
      Role: row.user_role,
      'Related Project': row.related_project,
      'Related Department': row.related_department,
      'Date & Time': row.created_at,
    }))
    const worksheet = XLSX.utils.json_to_sheet(data)
    const workbook = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Audit')
    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' })
    res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    res.set('Content-Disposition', `attachment; filename="budget_audit_${new Date().toISOString().slice(0, 10)}.xlsx"`)
    res.send(buffer)
  } catch (error) {
    next(error)
  }
})

export default router
export { financialYearLabel, assessmentFinancialYear, computeSummary, totalAllocations }
