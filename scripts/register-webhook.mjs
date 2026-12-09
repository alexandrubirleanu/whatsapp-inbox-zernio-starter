#!/usr/bin/env node
// Registra su Zernio il webhook che punta a questa app, così ricevi in tempo reale i messaggi
// WhatsApp in arrivo e gli aggiornamenti di stato (consegnato/letto/fallito).
//
// Uso (dopo aver impostato le env, o passandole inline):
//   npm run register-webhook
// oppure:
//   PUBLIC_URL=https://tuo-dominio.it ZERNIO_API_KEY=... npm run register-webhook
//
// Endpoint Zernio v2: POST /v2/webhooks (createWebhook, vedi docs/ZERNIO.md e docs/zernio-api-reference.md).
//
// DIFFERENZE rispetto ai webhook v1 (verificate sullo spec OpenAPI v2):
//  - il SECRET lo genera Zernio (`whsec_...`) e lo restituisce nella risposta: non si può più scegliere
//    il proprio. Va copiato in ZERNIO_WEBHOOK_SECRET. Lo script NON lo stampa a meno di --print-secret.
//  - i webhook creati con v2 hanno payloadVersion 2 e firma Standard Webhooks (header webhook-id,
//    webhook-timestamp, webhook-signature). Il ricevitore (server/zernio/verifyWebhook.ts) verifica
//    entrambi gli schemi (v1 invariato).
//  - lo spec v2 documenta come eventi v2 `post.*`, `job.*`, `automation.run.*`, `ad_change.*`; gli eventi
//    `message.*` sono documentati solo per i webhook "older" (v1). Se l'API rifiuta questi eventi, lo script
//    mostra l'errore: in quel caso crea il webhook dal dashboard Zernio (resta payloadVersion 1).
//  - il formato del payload v2 degli eventi message.* NON è documentato: server/routes/webhooks/zernio.ts
//    interpreta il formato v1. Verifica con un webhook di prova prima di andare in produzione.

import crypto from 'node:crypto'

const API_BASE = 'https://api.zernio.com/v2'

const apiKey = process.env.ZERNIO_API_KEY
const publicUrl = process.env.PUBLIC_URL
const printSecret = process.argv.includes('--print-secret')

// Gli eventi che questa app gestisce (server/routes/webhooks/zernio.ts).
const EVENTS = ['message.received', 'message.delivered', 'message.read', 'message.failed']

if (!apiKey) {
  console.error('❌ ZERNIO_API_KEY mancante. Impostala (dashboard Zernio → API keys).')
  process.exit(1)
}
if (!publicUrl) {
  console.error('❌ PUBLIC_URL mancante. Es: PUBLIC_URL=https://tuo-dominio.it')
  process.exit(1)
}

const webhookUrl = `${publicUrl.replace(/\/+$/, '')}/webhooks/zernio`

const res = await fetch(`${API_BASE}/webhooks`, {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
    // Obbligatoria su createWebhook: chiave nuova per ogni nuova registrazione. Se ritenti la STESSA
    // registrazione dopo una risposta persa, riesegui lo script con IDEMPOTENCY_KEY=<stessa chiave>.
    'idempotency-key': process.env.IDEMPOTENCY_KEY ?? crypto.randomUUID(),
  },
  body: JSON.stringify({
    name: 'WhatsApp Inbox',
    url: webhookUrl,
    events: EVENTS,
    isActive: true,
  }),
})

const text = await res.text()

if (!res.ok) {
  let detail = text
  try {
    const { error } = JSON.parse(text)
    detail = `${error?.code}: ${error?.message} (requestId ${error?.requestId}, retryable ${error?.retryable})`
  } catch {
    // body non JSON: mostralo com'è
  }
  console.error(`❌ Registrazione webhook fallita (HTTP ${res.status}):`)
  console.error(detail)
  console.error("\nSe esiste già un webhook per questo URL, modificalo dal dashboard Zernio o con PATCH /v2/webhooks/{webhookId}.")
  process.exit(1)
}

const webhook = JSON.parse(text)
const { secret, ...safe } = webhook

console.log('✅ Webhook registrato su Zernio.')
console.log('   ID:           ', webhook.id)
console.log('   URL:          ', webhookUrl)
console.log('   Eventi:       ', EVENTS.join(', '))
console.log('   payloadVersion:', webhook.payloadVersion)
console.log('\nIl secret di firma è stato generato da Zernio. Copialo in ZERNIO_WEBHOOK_SECRET (env di produzione).')
if (printSecret) {
  console.log('   secret:', secret)
} else {
  console.log('   (non stampato: rilancia con --print-secret, oppure leggilo dal dashboard / GET /v2/webhooks/{id}/credentials)')
}
console.log('\nRisposta Zernio (senza secret):')
console.log(JSON.stringify(safe, null, 2))
