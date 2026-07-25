import crypto from 'node:crypto'

// Firma Zernio: HMAC-SHA256 hex del raw body, header X-Zernio-Signature
// (alias legacy X-Late-Signature). Il secret è quello impostato in fase di
// creazione del webhook lato dashboard Zernio ed è configurato come env var
// ZERNIO_WEBHOOK_SECRET su Railway in produzione. Se dovesse mancare: in
// produzione la verifica fallisce chiusa (return false, richiesta rifiutata)
// per non processare mai payload non autenticati; fuori produzione (dev
// locale senza il secret configurato) fallisce aperta con un warning, per
// non bloccare lo sviluppo.
export function verifyZernioWebhook(rawBody: string, headers: Record<string, string | string[] | undefined>): boolean {
  const secret = process.env.ZERNIO_WEBHOOK_SECRET

  if (!secret) {
    if (process.env.NODE_ENV === 'production') {
      console.error(
        '[zernio webhook] ZERNIO_WEBHOOK_SECRET non impostata in produzione: richiesta rifiutata (fail-closed). Aggiungere il secret configurato nel dashboard Zernio (Webhooks → il tuo endpoint) come env var Railway.',
      )
      return false
    }

    console.warn(
      '[zernio webhook] ZERNIO_WEBHOOK_SECRET non impostata: verifica firma saltata, payload processato senza controllo di autenticità. Aggiungere il secret configurato nel dashboard Zernio (Webhooks → il tuo endpoint) come env var Railway.',
    )
    return true
  }

  const signatureHeader = headers['x-zernio-signature'] ?? headers['x-late-signature']
  const signature = Array.isArray(signatureHeader) ? signatureHeader[0] : signatureHeader

  if (!signature) {
    return false
  }

  const computedSignature = crypto.createHmac('sha256', secret).update(rawBody).digest('hex')

  const signatureBuffer = Buffer.from(signature)
  const computedBuffer = Buffer.from(computedSignature)

  if (signatureBuffer.length !== computedBuffer.length) {
    return false
  }

  return crypto.timingSafeEqual(signatureBuffer, computedBuffer)
}
