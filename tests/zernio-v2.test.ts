// Test del livello Zernio v2 con fetch finto: nessuna chiamata reale all'API.
// Esegui con: npm test
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { afterEach, beforeEach, describe, it } from 'node:test'

import { openConversation, sendTemplateIntoThread, sendWhatsappMessage } from '../server/zernio/client'
import { ZernioApiError, zernioList } from '../server/zernio/http'
import { normalizeWebhookEvent } from '../server/zernio/webhookPayload'
import { sendIdempotencyKey } from '../server/routes/api/conversations'
import { listPhoneNumbers } from '../server/zernio/phoneNumbers'
import { createTemplate, deleteTemplate, listTemplates } from '../server/zernio/templates'
import { verifyZernioWebhook } from '../server/zernio/verifyWebhook'
import { describeZernioSendError } from '../server/lib/zernioErrors'

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown }

const realFetch = globalThis.fetch
let calls: Call[] = []
let responder: (call: Call) => { status?: number; json: unknown; headers?: Record<string, string> }

beforeEach(() => {
  calls = []
  process.env.ZERNIO_API_KEY = 'test-key'
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const call: Call = {
      url: String(input),
      method: init?.method ?? 'GET',
      headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v])),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    }
    calls.push(call)
    const r = responder(call)
    return new Response(JSON.stringify(r.json), { status: r.status ?? 200, headers: r.headers })
  }) as typeof fetch
})

afterEach(() => {
  globalThis.fetch = realFetch
})

describe('pagination', () => {
  it('follows nextCursor until hasMore is false, same query', async () => {
    responder = (call) =>
      call.url.includes('cursor=C1')
        ? { json: { data: [{ id: 'b' }], pagination: { nextCursor: null, hasMore: false } } }
        : { json: { data: [{ id: 'a' }], pagination: { nextCursor: 'C1', hasMore: true } } }
    const { items } = await zernioList<{ id: string }>('/accounts', 'x', { platform: 'whatsapp' })
    assert.deepEqual(items.map((i) => i.id), ['a', 'b'])
    assert.equal(calls.length, 2)
    assert.ok(calls.every((c) => c.url.startsWith('https://api.zernio.com/v2/accounts?') && c.url.includes('platform=whatsapp') && c.url.includes('limit=100')))
    assert.ok(!calls[0].url.includes('cursor='))
  })
})

describe('sendWhatsappMessage', () => {
  it('posts to /v2/messages with a conversationId, no accountId, and an idempotency-key', async () => {
    responder = () => ({ json: { conversationId: 'c1', messageId: 'm1' } })
    const id = await sendWhatsappMessage({ zernioConversationId: 'c1', fromZernioProfileId: 'acc', text: 'ciao' })
    assert.equal(id, 'm1')
    assert.equal(calls[0].url, 'https://api.zernio.com/v2/messages')
    assert.deepEqual(calls[0].body, { conversationId: 'c1', message: 'ciao' })
    assert.ok(calls[0].headers['idempotency-key'])
  })

  it('uses a new key per send but the same key on the 429 retry', async () => {
    let n = 0
    responder = () => (n++ === 0 ? { status: 429, json: { error: { code: 'rate_limited', message: 'slow', retryable: true } }, headers: { 'Retry-After': '0' } } : { json: { messageId: 'm2' } })
    await sendWhatsappMessage({ zernioConversationId: 'c1', fromZernioProfileId: 'acc', text: 'a' })
    assert.equal(calls.length, 2)
    assert.equal(calls[0].headers['idempotency-key'], calls[1].headers['idempotency-key'])
    responder = () => ({ json: { messageId: 'm3' } })
    await sendWhatsappMessage({ zernioConversationId: 'c1', fromZernioProfileId: 'acc', text: 'a' })
    assert.notEqual(calls[1].headers['idempotency-key'], calls[2].headers['idempotency-key'])
  })

  it('exposes the v2 error envelope and keeps the message format zernioErrors parses', async () => {
    responder = () => ({ status: 400, json: { error: { code: 'template_required', message: 'needs template', retryable: false, requestId: 'req_1' } } })
    await assert.rejects(
      () => sendWhatsappMessage({ zernioConversationId: 'c1', fromZernioProfileId: 'acc', text: 'a' }),
      (e: unknown) => {
        assert.ok(e instanceof ZernioApiError)
        assert.equal(e.code, 'template_required')
        assert.equal(e.retryable, false)
        assert.equal(e.requestId, 'req_1')
        assert.equal(describeZernioSendError(e).code, 'template_required')
        return true
      },
    )
  })
})

describe('template sends stay on v1 (v2 template shape undocumented as of 2026-12-09)', () => {
  it('sendTemplateIntoThread and openConversation call the v1 URLs', async () => {
    responder = () => ({ json: { success: true, data: { messageId: 'm1', conversationId: 'c1' } } })
    await sendTemplateIntoThread({ zernioConversationId: 'c1', fromZernioProfileId: 'acc', templateName: 't', templateLanguage: 'it' })
    await openConversation({ accountId: 'acc', participantId: '+10000000000', templateName: 't', templateLanguage: 'it' })
    assert.equal(calls[0].url, 'https://zernio.com/api/v1/inbox/conversations/c1/messages')
    assert.equal(calls[1].url, 'https://zernio.com/api/v1/inbox/conversations')
  })
})

describe('templates', () => {
  it('lists the paginated v2 endpoint', async () => {
    responder = () => ({ json: { data: [{ id: 't1', name: 'x', status: 'APPROVED', language: 'it' }], pagination: { nextCursor: null, hasMore: false } } })
    const t = await listTemplates('acc1')
    assert.equal(t.length, 1)
    assert.ok(calls[0].url.startsWith('https://api.zernio.com/v2/channels/whatsapp/acc1/templates?'))
  })

  it('creates with accountId in the path only, lowercase body component and an idempotency-key', async () => {
    responder = () => ({ status: 201, json: { id: 't9', name: 'promo', status: 'PENDING', language: 'it' } })
    const t = await createTemplate({ accountId: 'acc1', name: 'promo', category: 'MARKETING', language: 'it', bodyText: 'hi' })
    assert.deepEqual(t, { id: 't9', name: 'promo', status: 'PENDING' })
    assert.equal(calls[0].url, 'https://api.zernio.com/v2/channels/whatsapp/acc1/templates')
    assert.deepEqual(calls[0].body, { name: 'promo', category: 'MARKETING', language: 'it', components: [{ type: 'body', text: 'hi' }] })
    assert.ok(calls[0].headers['idempotency-key'])
  })

  it('deletes every language variant by id', async () => {
    responder = (call) =>
      call.method === 'GET'
        ? { json: { data: [{ id: 'it1' }, { id: 'en1' }], pagination: { nextCursor: null, hasMore: false } } }
        : { json: { id: 'x', deleted: true } }
    await deleteTemplate('acc1', 'promo')
    assert.ok(calls[0].url.includes('name=promo'))
    assert.deepEqual(calls.slice(1).map((c) => [c.method, c.url]), [
      ['DELETE', 'https://api.zernio.com/v2/channels/whatsapp/acc1/templates/it1'],
      ['DELETE', 'https://api.zernio.com/v2/channels/whatsapp/acc1/templates/en1'],
    ])
  })

  it('hides 5xx internals', async () => {
    responder = () => ({ status: 500, json: { error: { code: 'internal_error', message: 'CastError secret detail' } } })
    await assert.rejects(() => listTemplates('acc1'), /servizio non disponibile/)
  })
})

describe('phone numbers', () => {
  it('keeps the historical shape: provisioned numbers, manually connected accounts, sandbox', async () => {
    responder = (call) =>
      call.url.includes('/phone-numbers')
        ? {
            json: {
              data: [{ id: 'n1', phoneNumber: '+10000000001', status: 'active', country: 'US', profileId: 'p1', whatsAppAccountId: 'accP', monthlyCents: 100, createdAt: 'd', provisionedAt: 'd' }],
              pagination: { nextCursor: null, hasMore: false },
              sandbox: { phoneNumber: '+10000000009', accountId: 'accS', template: { name: 'sandbox_start', language: 'en' } },
            },
          }
        : {
            json: {
              data: [
                { id: 'accP', platform: 'whatsapp', profileId: 'p1', username: '+10000000001', displayName: 'P', status: 'connected', platformStatus: 'active', createdAt: 'd' },
                { id: 'accC', platform: 'whatsapp', profileId: 'p2', username: '+10000000002', displayName: 'C', status: 'connected', platformStatus: 'active', createdAt: 'd' },
                { id: 'accD', platform: 'whatsapp', profileId: 'p3', username: '+10000000003', displayName: 'D', status: 'disconnected', platformStatus: 'active', createdAt: 'd' },
                { id: 'accK', platform: 'whatsapp', profileId: 'p4', username: '+10000000004', displayName: 'K', status: 'parked', platformStatus: 'active', createdAt: 'd' },
              ],
              pagination: { nextCursor: null, hasMore: false },
            },
          }
    const r = await listPhoneNumbers()
    assert.equal(r.numbers[0].socialAccountId, 'accP')
    assert.deepEqual(r.connected.map((c) => c.accountId), ['accC']) // disconnected and parked accounts are not selectable
    assert.deepEqual(r.sandbox, { accountId: 'accS', phoneNumber: '+10000000009', template: 'sandbox_start' })
  })
})

describe('send idempotency across user retries', () => {
  it('derives the same key for the same operation and a new one when the text changes', () => {
    const a = sendIdempotencyKey(7, 'op-1', 'ciao')
    assert.ok(a)
    assert.equal(a, sendIdempotencyKey(7, 'op-1', 'ciao'))
    assert.notEqual(a, sendIdempotencyKey(7, 'op-1', 'ciao!')) // other body must not reuse the key (422)
    assert.notEqual(a, sendIdempotencyKey(8, 'op-1', 'ciao'))
    assert.equal(sendIdempotencyKey(7, undefined, 'ciao'), undefined)
  })

  it('sendWhatsappMessage sends the provided key on both attempts of the same operation', async () => {
    responder = () => ({ json: { messageId: 'm9' } })
    const key = sendIdempotencyKey(7, 'op-2', 'x')
    await sendWhatsappMessage({ zernioConversationId: 'c1', fromZernioProfileId: 'acc', text: 'x', idempotencyKey: key })
    await sendWhatsappMessage({ zernioConversationId: 'c1', fromZernioProfileId: 'acc', text: 'x', idempotencyKey: key })
    assert.equal(calls[0].headers['idempotency-key'], key)
    assert.equal(calls[1].headers['idempotency-key'], key)
  })
})

describe('normalizeWebhookEvent', () => {
  const v2Message = {
    id: 'wamid.1',
    conversationId: 'conv1',
    accountId: 'acc1',
    platform: 'whatsapp',
    direction: 'incoming',
    message: 'ciao',
    senderId: '10000000001',
    senderName: 'Test Person',
    senderPhoneNumber: '+10000000001',
    attachments: [{ type: 'image', url: 'https://x/y.jpg' }],
    createdAt: '2026-12-10T10:00:00Z',
    sentVia: null,
  }

  it('turns a v2 message.received envelope into the internal shape the router reads', () => {
    const e = normalizeWebhookEvent({ id: 'evt_1', type: 'message.received', apiVersion: 2, createdAt: '2026-12-10T10:00:01Z', data: { object: v2Message } })
    assert.equal(e.event, 'message.received')
    assert.equal(e.account?.accountId, 'acc1')
    assert.equal(e.message?.conversationId, 'conv1')
    assert.equal(e.message?.platformMessageId, 'wamid.1')
    assert.equal(e.message?.text, 'ciao')
    assert.equal(e.message?.sender.phoneNumber, '+10000000001')
    assert.equal(e.message?.attachments?.[0].url, 'https://x/y.jpg')
    assert.equal(e.timestamp, '2026-12-10T10:00:01Z')
  })

  it('maps message.failed deliveryError to error and flags truncated events', () => {
    const f = normalizeWebhookEvent({ id: 'e2', type: 'message.failed', apiVersion: 2, createdAt: 't', data: { object: { ...v2Message, direction: 'outgoing', deliveryError: { code: 131026, title: 'Undeliverable', message: 'nope' } } } })
    assert.equal(f.event, 'message.failed')
    assert.deepEqual(f.error, { code: '131026', title: 'Undeliverable', message: 'nope' })
    const t = normalizeWebhookEvent({ id: 'e3', type: 'message.received', apiVersion: 2, createdAt: 't', dataTruncated: true, data: { object: { id: 'wamid.2', type: 'message' } } })
    assert.equal(t.truncated, true)
  })

  it('passes v1 payloads through unchanged', () => {
    const v1 = { id: 'e', event: 'message.received', message: { conversationId: 'c' }, account: { accountId: 'a' }, timestamp: 't' }
    assert.equal(normalizeWebhookEvent(v1), v1 as never)
  })
})

describe('verifyZernioWebhook', () => {
  const body = '{"event":"message.received"}'

  it('still accepts the v1 hex HMAC in x-zernio-signature', () => {
    process.env.ZERNIO_WEBHOOK_SECRET = 'plain-secret'
    const sig = crypto.createHmac('sha256', 'plain-secret').update(body).digest('hex')
    assert.equal(verifyZernioWebhook(body, { 'x-zernio-signature': sig }), true)
    assert.equal(verifyZernioWebhook(body, { 'x-zernio-signature': 'bad' }), false)
  })

  it('accepts Standard Webhooks (v2-created webhooks) and rejects stale or forged ones', () => {
    const raw = crypto.randomBytes(24)
    process.env.ZERNIO_WEBHOOK_SECRET = `whsec_${raw.toString('base64')}`
    const id = 'evt_1'
    const ts = String(Math.floor(Date.now() / 1000))
    const sign = (t: string) => `v1,${crypto.createHmac('sha256', raw).update(`${id}.${t}.${body}`).digest('base64')}`
    assert.equal(verifyZernioWebhook(body, { 'webhook-id': id, 'webhook-timestamp': ts, 'webhook-signature': sign(ts) }), true)
    assert.equal(verifyZernioWebhook(body, { 'webhook-id': id, 'webhook-timestamp': ts, 'webhook-signature': `v1,AAAA ${sign(ts)}` }), true)
    assert.equal(verifyZernioWebhook(body, { 'webhook-id': id, 'webhook-timestamp': ts, 'webhook-signature': 'v1,AAAA' }), false)
    const old = String(Math.floor(Date.now() / 1000) - 3600)
    assert.equal(verifyZernioWebhook(body, { 'webhook-id': id, 'webhook-timestamp': old, 'webhook-signature': sign(old) }), false)
  })
})
