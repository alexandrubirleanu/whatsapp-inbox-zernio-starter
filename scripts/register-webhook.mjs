#!/usr/bin/env node
// Registra su Zernio il webhook che punta a questa app, così ricevi in tempo reale i messaggi
// WhatsApp in arrivo e gli aggiornamenti di stato (consegnato/letto/fallito).
//
// Uso (dopo aver impostato le env, o passandole inline):
//   npm run register-webhook
// oppure:
//   PUBLIC_URL=https://tuo-dominio.it ZERNIO_API_KEY=... ZERNIO_WEBHOOK_SECRET=... npm run register-webhook
//
// Endpoint Zernio: POST /v1/webhooks/settings  (vedi docs/ZERNIO.md e docs/zernio-api-reference.md).

const API_BASE = 'https://zernio.com/api'

const apiKey = process.env.ZERNIO_API_KEY
const publicUrl = process.env.PUBLIC_URL
const secret = process.env.ZERNIO_WEBHOOK_SECRET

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
if (!secret) {
  console.error('❌ ZERNIO_WEBHOOK_SECRET mancante. Generane uno con:  openssl rand -hex 32')
  process.exit(1)
}

const webhookUrl = `${publicUrl.replace(/\/+$/, '')}/webhooks/zernio`

const res = await fetch(`${API_BASE}/v1/webhooks/settings`, {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    name: 'WhatsApp Inbox',
    url: webhookUrl,
    secret,
    events: EVENTS,
    isActive: true,
  }),
})

const text = await res.text()

if (!res.ok) {
  console.error(`❌ Registrazione webhook fallita (HTTP ${res.status}):`)
  console.error(text)
  console.error('\nSe l\'errore dice che esiste già un webhook, aggiornalo dal dashboard Zernio o via PUT /v1/webhooks/settings.')
  process.exit(1)
}

console.log('✅ Webhook registrato su Zernio.')
console.log('   URL:   ', webhookUrl)
console.log('   Eventi:', EVENTS.join(', '))
console.log('\nRisposta Zernio:')
console.log(text)
