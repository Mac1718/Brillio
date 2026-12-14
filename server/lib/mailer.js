import nodemailer from 'nodemailer'

let cachedTransporter = null
let cachedConfigKey = null

function smtpConfig() {
  return {
    host: String(process.env.SMTP_HOST || '').trim(),
    port: Number(process.env.SMTP_PORT || 587),
    secure: String(process.env.SMTP_SECURE || '').toLowerCase() === 'true',
    user: String(process.env.SMTP_USER || '').trim(),
    pass: String(process.env.SMTP_PASS || ''),
    from: String(process.env.SMTP_FROM || '').trim(),
  }
}

export function isEmailConfigured() {
  const cfg = smtpConfig()
  // A username without its password cannot authenticate, so it is not ready.
  return Boolean(cfg.host && cfg.from && (!cfg.user || cfg.pass))
}

export function getTransporter() {
  const cfg = smtpConfig()
  const key = JSON.stringify(cfg)
  if (cachedTransporter && cachedConfigKey === key) return cachedTransporter
  if (!cfg.host) return null
  cachedTransporter = nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    auth: cfg.user ? { user: cfg.user, pass: cfg.pass } : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  })
  cachedConfigKey = key
  return cachedTransporter
}

/**
 * Send one email. Never throws: returns { ok, error } so a mail failure can be
 * recorded without aborting the financial transaction that triggered it.
 */
export async function sendEmail({ to, subject, text, html }) {
  const cfg = smtpConfig()
  const transporter = getTransporter()
  if (!transporter) {
    return { ok: false, error: 'Email is not configured (SMTP_HOST/SMTP_FROM missing)' }
  }
  const recipients = Array.isArray(to) ? to : [to]
  const list = recipients.filter(Boolean)
  if (!list.length) return { ok: false, error: 'No recipients' }
  // One retry covers a brief network or SMTP hiccup; the caller records the
  // final status so a failure is visible without undoing the transaction.
  let lastError = ''
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const info = await transporter.sendMail({
        from: cfg.from,
        to: list.join(', '),
        subject,
        text,
        html,
      })
      return { ok: true, messageId: info.messageId }
    } catch (error) {
      lastError = String(error?.message || error)
      if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 800))
    }
  }
  return { ok: false, error: lastError }
}