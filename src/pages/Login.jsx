import { useEffect, useRef, useState } from 'react'
import { AlertCircle, ArrowRight, Eye, EyeOff, Lock, Mail, ShieldCheck } from 'lucide-react'
import { useAuth } from '../auth/AuthContext'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

function BrandWordmark({ className = '' }) {
  return (
    <span className={`brand-wordmark ${className}`} aria-label="brillo">
      bri
      <span className="brand-ll">
        ll
        <span className="brand-dots" aria-hidden="true"><i /><i /></span>
      </span>
      o
    </span>
  )
}

export default function Login() {
  const { login } = useAuth()
  const [form, setForm] = useState({ email: '', password: '' })
  const [showPassword, setShowPassword] = useState(false)
  const [errors, setErrors] = useState({})
  const [formError, setFormError] = useState('')
  const [busy, setBusy] = useState(false)
  const videoRef = useRef(null)

  // Muted looping background video. If it cannot play (unsupported codec,
  // autoplay blocked, offline), the still poster underneath stays visible.
  useEffect(() => {
    const video = videoRef.current
    if (!video) return undefined

    const tryPlay = () => {
      if (document.visibilityState === 'hidden') return
      const attempt = video.play()
      if (attempt?.catch) attempt.catch(() => {})
    }
    // Retry once the file is buffered, on the first user gesture (covers
    // browsers that refuse autoplay) and when the tab becomes visible again.
    tryPlay()
    video.addEventListener('canplay', tryPlay)
    document.addEventListener('visibilitychange', tryPlay)
    document.addEventListener('pointerdown', tryPlay, { once: true })
    document.addEventListener('keydown', tryPlay, { once: true })

    // Browsers without an H.264 decoder fail silently instead of firing
    // `error`, which would leave a blank band. Fall back to the still frame.
    const decodeCheck = window.setTimeout(() => {
      if (!video.videoWidth) video.classList.add('is-hidden')
    }, 7000)

    return () => {
      window.clearTimeout(decodeCheck)
      video.removeEventListener('canplay', tryPlay)
      document.removeEventListener('visibilitychange', tryPlay)
      document.removeEventListener('pointerdown', tryPlay)
      document.removeEventListener('keydown', tryPlay)
      video.pause()
    }
  }, [])

  const set = (key) => (event) => {
    setForm((prev) => ({ ...prev, [key]: event.target.value }))
    setErrors((prev) => ({ ...prev, [key]: undefined }))
    setFormError('')
  }

  const submit = async (event) => {
    event.preventDefault()
    const nextErrors = {}
    if (!form.email.trim()) nextErrors.email = 'Email is required'
    else if (!EMAIL_RE.test(form.email.trim())) nextErrors.email = 'Enter a valid email address'
    if (!form.password) nextErrors.password = 'Password is required'
    setErrors(nextErrors)
    if (Object.keys(nextErrors).length) return

    setBusy(true)
    setFormError('')
    try {
      await login(form.email.trim(), form.password)
    } catch (error) {
      if (error.fields) setErrors(error.fields)
      setFormError(error.message || 'Could not sign in. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="login-shell">
      <div className="login-photo" aria-hidden="true" />
      <video
        ref={videoRef}
        className="login-video"
        aria-hidden="true"
        tabIndex={-1}
        autoPlay
        loop
        muted
        playsInline
        preload="auto"
        poster="/login/williams-f1.webp"
        onError={(event) => { event.currentTarget.classList.add('is-hidden') }}
      >
        <source src="/login/williams-racing-2025.mp4" type="video/mp4" />
      </video>
      <div className="login-shade" aria-hidden="true" />
      <div className="login-veil" aria-hidden="true">
        <span className="login-speedlines" />
        <span className="login-speedlines login-speedlines-b" />
        <span className="login-glow login-glow-a" />
        <span className="login-glow login-glow-b" />
      </div>

      <header className="login-top">
        <div className="login-brand">
          <BrandWordmark className="login-wordmark" />
          <span className="login-brand-divider" aria-hidden="true" />
          <span className="login-top-meta">IT Assessment Management</span>
        </div>
        <span className="login-telemetry" aria-hidden="true">
          <i className="login-tel-dot" />
          Secure access
          <span className="login-tel-sep" />
          Encrypted session
        </span>
      </header>

      <main className="login-main">
        <div className="login-col">
        <section className="login-card" aria-labelledby="login-title">
          <span className="login-eyebrow">
            <ShieldCheck size={13} strokeWidth={1.9} />
            Secure Access
          </span>

          <h1 id="login-title" className="login-title">Welcome Back</h1>
          <p className="login-sub">
            Sign in with your work account to open your assessment workspace.
          </p>

          <form className="login-form" onSubmit={submit} noValidate aria-busy={busy}>
            <label className="login-field" htmlFor="login-email">
              <span className="login-label">Work email</span>
              <span className={`login-input-wrap ${errors.email ? 'invalid' : ''}`}>
                <Mail size={16} className="login-input-icon" aria-hidden="true" />
                <input
                  id="login-email"
                  className="login-input"
                  type="email"
                  value={form.email}
                  onChange={set('email')}
                  placeholder="you@company.com"
                  autoComplete="email"
                  autoFocus
                  aria-invalid={errors.email ? 'true' : undefined}
                  aria-describedby={errors.email ? 'login-email-error' : undefined}
                />
              </span>
              {errors.email ? (
                <span className="login-field-error" id="login-email-error">{errors.email}</span>
              ) : null}
            </label>

            <label className="login-field" htmlFor="login-password">
              <span className="login-label">Password</span>
              <span className={`login-input-wrap ${errors.password ? 'invalid' : ''}`}>
                <Lock size={16} className="login-input-icon" aria-hidden="true" />
                <input
                  id="login-password"
                  className="login-input login-input-password"
                  type={showPassword ? 'text' : 'password'}
                  value={form.password}
                  onChange={set('password')}
                  placeholder="Enter your password"
                  autoComplete="current-password"
                  aria-invalid={errors.password ? 'true' : undefined}
                  aria-describedby={errors.password ? 'login-password-error' : undefined}
                />
                <button
                  type="button"
                  className="login-reveal"
                  onClick={() => setShowPassword((value) => !value)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  aria-pressed={showPassword}
                  title={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </span>
              {errors.password ? (
                <span className="login-field-error" id="login-password-error">{errors.password}</span>
              ) : null}
            </label>

            {formError ? (
              <div className="login-error" role="alert">
                <AlertCircle size={15} strokeWidth={2} aria-hidden="true" />
                <span>{formError}</span>
              </div>
            ) : null}

            <button type="submit" className="login-submit" disabled={busy}>
              {busy ? (
                <>
                  <span className="login-spinner" aria-hidden="true" />
                  Signing in…
                </>
              ) : (
                <>
                  Login
                  <ArrowRight size={16} strokeWidth={2} />
                </>
              )}
            </button>
          </form>

          <p className="login-note">
            Accounts are created by an administrator. Contact your IT team if you need access.
          </p>
        </section>

        <p className="login-assurance">
          <ShieldCheck size={13} strokeWidth={1.9} aria-hidden="true" />
          Role-based access · Secure sessions · Hashed passwords
        </p>
        </div>
      </main>

      <footer className="login-footer">
        <span>© {new Date().getFullYear()} brillo</span>
        <span className="login-footer-sep" aria-hidden="true" />
        <span>Enterprise IT Assessment Platform</span>
      </footer>
    </div>
  )
}
