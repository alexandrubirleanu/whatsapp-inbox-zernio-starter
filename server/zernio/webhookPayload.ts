// Normalizzazione dei payload webhook Zernio in UNA forma interna (quella storica v1), così il router
// (server/routes/webhooks/zernio.ts) ha un solo percorso di logica.
//
// - Webhook v1 (payloadVersion 1): { id, event, message, account, error, timestamp }, passati invariati.
// - Webhook creati con la API v2 (payloadVersion 2): { id, type, apiVersion: 2, createdAt, data: { object, ... } }
//   dove `data.object` è un Message v2 (spec: MessageReceivedWebhook / MessageDeliveredWebhook /
//   MessageReadWebhook / MessageFailedWebhook, schema `Message`).

export type ZernioSender = {
  id: string
  contactId?: string
  name?: string
  phoneNumber?: string | null
  businessScopedUserId?: string
}

export type ZernioAttachment = {
  type: string
  url: string
  payload?: Record<string, unknown>
}

export type ZernioMessagePayload = {
  id: string
  conversationId: string
  platform: string
  platformMessageId: string
  direction: 'incoming' | 'outgoing'
  text: string | null
  attachments?: ZernioAttachment[]
  sender: ZernioSender
  sentAt: string
}

export type ZernioAccountPayload = {
  accountId: string
  profileId?: string
  platform: string
}

export type ZernioWebhookEvent = {
  id: string
  event: string
  message?: ZernioMessagePayload
  conversation?: { id: string }
  account?: ZernioAccountPayload
  error?: { code?: string; title?: string; message?: string }
  timestamp: string
  // Evento v2 troppo grande: data.object contiene solo { id, type } (spec: dataTruncated).
  truncated?: boolean
}

type V2Message = {
  id?: string
  conversationId?: string
  accountId?: string
  platform?: string
  direction?: 'incoming' | 'outgoing'
  message?: string | null
  senderId?: string
  senderName?: string | null
  senderPhoneNumber?: string
  createdAt?: string
  sentAt?: string
  attachments?: { type: string; url?: string; payload?: unknown }[]
  deliveryError?: { code?: number | string; title?: string; message?: string }
}

type V2Envelope = {
  id?: string
  type?: string
  apiVersion?: number
  createdAt?: string
  data?: { object?: V2Message }
  dataTruncated?: boolean
}

export function isV2Envelope(body: unknown): body is V2Envelope {
  const b = body as V2Envelope | null
  return Boolean(b && typeof b === 'object' && b.apiVersion === 2 && typeof b.type === 'string')
}

export function normalizeWebhookEvent(body: unknown): ZernioWebhookEvent {
  if (!isV2Envelope(body)) return body as ZernioWebhookEvent

  const object = body.data?.object ?? {}
  const createdAt = body.createdAt ?? new Date().toISOString()
  const base: ZernioWebhookEvent = { id: body.id ?? '', event: body.type as string, timestamp: createdAt }

  if (body.dataTruncated || !object.conversationId) {
    return { ...base, truncated: true }
  }

  const message: ZernioMessagePayload = {
    id: object.id ?? '',
    conversationId: object.conversationId,
    platform: object.platform ?? '',
    platformMessageId: object.id ?? '',
    direction: object.direction ?? 'incoming',
    text: object.message ?? null,
    attachments: (object.attachments ?? [])
      .filter((a) => typeof a.url === 'string')
      .map((a) => ({ type: a.type, url: a.url as string, payload: a.payload as Record<string, unknown> | undefined })),
    // In v2 il mittente e un id piattaforma + nome + numero opzionale (senderPhoneNumber).
    sender: {
      id: object.senderId ?? '',
      name: object.senderName ?? undefined,
      phoneNumber: object.senderPhoneNumber ?? null,
    },
    sentAt: object.sentAt ?? object.createdAt ?? createdAt,
  }

  const error = object.deliveryError
    ? { code: object.deliveryError.code != null ? String(object.deliveryError.code) : undefined, title: object.deliveryError.title, message: object.deliveryError.message }
    : undefined

  return {
    ...base,
    message,
    account: object.accountId ? { accountId: object.accountId, platform: object.platform ?? '' } : undefined,
    error,
  }
}
