import crypto from 'node:crypto'

// Due schemi di firma, scelti in base agli header presenti:
//  - webhook v1 (payloadVersion 1: registrati con la API v1 o dal dashboard): HMAC-SHA256 hex del raw
//    body, header X-Zernio-Signature (alias legacy X-Late-Signature). INVARIATO.
//  - webhook creati con la API v2 (payloadVersion 2): Standard Webhooks. Header webhook-id,
//    webhook-timestamp, webhook-signature ("v1,<base64>", anche più firme separate da spazio);
//    firma = HMAC-SHA256 base64 di `${id}.${timestamp}.${rawBody}`, con chiave = base64 decodificato
//    del secret `whsec_...` (v2 lo genera lato server e lo restituisce una volta alla creazione).
// Il secret è quello impostato in fase di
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

  if (headers['webhook-signature'] !== undefined) {
    return verifyStandardWebhook(rawBody, headers, secret)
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

const STANDARD_WEBHOOK_TOLERANCE_SECONDS = 5 * 60

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

// Standard Webhooks (https://www.standardwebhooks.com): usato dai webhook creati con la API Zernio v2.
function verifyStandardWebhook(
  rawBody: string,
  headers: Record<string, string | string[] | undefined>,
  secret: string,
): boolean {
  const id = headerValue(headers['webhook-id'])
  const timestamp = headerValue(headers['webhook-timestamp'])
  const signatures = headerValue(headers['webhook-signature'])

  if (!id || !timestamp || !signatures) {
    return false
  }

  const timestampSeconds = Number(timestamp)
  if (!Number.isFinite(timestampSeconds)) {
    return false
  }
  if (Math.abs(Date.now() / 1000 - timestampSeconds) > STANDARD_WEBHOOK_TOLERANCE_SECONDS) {
    return false
  }

  const key = Buffer.from(secret.startsWith('whsec_') ? secret.slice('whsec_'.length) : secret, 'base64')
  const computed = crypto.createHmac('sha256', key).update(`${id}.${timestamp}.${rawBody}`).digest()

  return signatures.split(' ').some((candidate) => {
    const [version, value] = candidate.split(',')
    if (version !== 'v1' || !value) return false
    const given = Buffer.from(value, 'base64')
    return given.length === computed.length && crypto.timingSafeEqual(given, computed)
  })
}
