import type { Request } from 'express'

// Nome dell'app mostrato nelle email (login, notifiche). Configurabile via env per il
// whitelabel; il default è neutro. Il nome mostrato nella UI web vive in client/src/brand.ts.
export const APP_NAME = process.env.APP_NAME?.trim() || 'WhatsApp Inbox'

// URL pubblico dell'app, usato per costruire link assoluti (magic link nelle email).
// Ordine: PUBLIC_URL (env) → derivato dagli header della richiesta (dietro proxy/Railway) →
// localhost in sviluppo. Impostare PUBLIC_URL in produzione è la scelta più affidabile.
export function getBaseUrl(req?: Request): string {
  const fromEnv = process.env.PUBLIC_URL?.trim()
  if (fromEnv) return fromEnv.replace(/\/+$/, '')

  if (req) {
    const forwardedProto = (req.headers['x-forwarded-proto'] as string | undefined)?.split(',')[0]?.trim()
    const proto = forwardedProto || req.protocol || 'http'
    const host = (req.headers['x-forwarded-host'] as string | undefined) || req.get('host')
    if (host) return `${proto}://${host}`
  }

  return process.env.NODE_ENV === 'production' ? '' : 'http://localhost:3001'
}
