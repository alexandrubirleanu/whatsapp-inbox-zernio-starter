import { useState } from 'react'
import type { FormEvent } from 'react'
import { APP_NAME, APP_TAGLINE } from '../brand'

function useLinkError(): boolean {
  const [hasError] = useState(() => new URLSearchParams(window.location.search).get('error') === 'invalid_link')
  return hasError
}

export default function Login() {
  const [email, setEmail] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [sent, setSent] = useState(false)
  const hasLinkError = useLinkError()

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!email || submitting) return

    setSubmitting(true)
    try {
      await fetch('/api/auth/request-link', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      })
    } finally {
      setSubmitting(false)
      setSent(true)
    }
  }

  return (
    <main
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'var(--ui-foam)',
        padding: '1.5rem',
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: 420,
          background: 'var(--ui-white)',
          border: 'var(--ui-border-hairline)',
          borderRadius: 'var(--ui-radius-card)',
          boxShadow: 'var(--ui-shadow-soft)',
          padding: '2.5rem',
        }}
      >
        <img src="/brand/mark.svg" alt={APP_NAME} style={{ height: 40, marginBottom: '1.5rem' }} />
        <h1 style={{ fontSize: '1.75rem', marginBottom: '0.35rem' }}>{APP_NAME}</h1>
        <p className="ui-kicker" style={{ marginTop: 0, marginBottom: '2rem' }}>
          {APP_TAGLINE}
        </p>

        {hasLinkError && !sent && (
          <p
            style={{
              color: 'var(--ui-danger-text)',
              background: '#fef3f2',
              border: '1px solid #fecdca',
              borderRadius: 'var(--ui-radius-card)',
              padding: '0.75rem 1rem',
              marginBottom: '1.5rem',
              fontSize: '0.9rem',
            }}
          >
            Il link non è più valido (scaduto, già usato, o già cliccato in un&apos;altra scheda). Richiedine uno nuovo qui sotto.
          </p>
        )}
        {sent ? (
          <p style={{ color: 'var(--ui-forest-dark)' }}>
            Controlla la tua email: se l&apos;indirizzo è registrato, hai ricevuto un link di accesso.
          </p>
        ) : (
          <form onSubmit={handleSubmit}>
            <label htmlFor="email" style={{ display: 'block', marginBottom: '0.5rem', fontSize: '0.9rem', color: 'var(--ui-steel)' }}>
              Email
            </label>
            <input
              id="email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="nome@esempio.it"
              className="ui-input"
              style={{ marginBottom: '1rem' }}
            />
            <button type="submit" disabled={submitting} className="ui-btn ui-btn-primary" style={{ width: '100%', opacity: submitting ? 0.7 : 1 }}>
              {submitting ? 'Invio in corso…' : 'Invia link di accesso'}
            </button>
          </form>
        )}
      </div>
    </main>
  )
}
