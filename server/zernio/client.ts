import { ZERNIO_API_BASE_URL_V1, ZernioApiError, fetchWithRateLimitRetry, getApiKey, newIdempotencyKey, zernioRequest } from './http'

type SendWhatsappMessageInput = {
  zernioConversationId: string
  fromZernioProfileId: string
  text: string
  // Chiave stabile per QUESTA operazione di invio (vedi routes/api/conversations.ts): se omessa ne
  // viene generata una nuova, quindi un retry dell'utente dopo una risposta persa duplicherebbe.
  idempotencyKey?: string
}

// POST /v2/messages (sendMessage) invia testo libero DENTRO una conversazione già esistente
// (richiede una finestra di 24h aperta lato Meta). Il conversationId va preso da
// event.message.conversationId sul primo webhook inbound di quel contatto. In v2 l'account
// mittente si ricava dalla conversazione: `accountId` si passa solo insieme a `to` per APRIRE
// una conversazione, quindi `fromZernioProfileId` non viene più inviato (resta nella firma per
// compatibilità con i chiamanti). `idempotency-key` è obbligatoria: una chiave nuova per ogni
// invio, la stessa sul retry automatico dopo 429.
export async function sendWhatsappMessage({
  zernioConversationId,
  text,
  idempotencyKey,
}: SendWhatsappMessageInput): Promise<string> {
  const json = await zernioRequest<{ conversationId?: string; messageId?: string }>('/messages', 'invio messaggio fallito', {
    method: 'POST',
    idempotencyKey: idempotencyKey ?? newIdempotencyKey(),
    body: {
      conversationId: zernioConversationId,
      message: text,
    },
  })

  if (!json.messageId) {
    throw new Error(`[zernio] risposta invio senza messageId: ${JSON.stringify(json)}`)
  }

  return json.messageId
}

type SendTemplateIntoThreadInput = {
  zernioConversationId: string
  fromZernioProfileId: string
  templateName: string
  templateLanguage: string
  templateParams?: string[]
}

// RESTA SU v1: v2 template shape undocumented as of 2026-12-09. In v2 il campo `template` di
// POST /messages e un oggetto libero senza forma documentata, quindi non lo indoviniamo.
// POST /v1/inbox/conversations/{conversationId}/messages invia un template pre-approvato DENTRO
// una conversazione già esistente, per riaprire la finestra di 24h di WhatsApp quando è scaduta,
// con { template: {...} } al posto di { message: text } nel body. v1 funziona fino al 2027-03-07.
export async function sendTemplateIntoThread({
  zernioConversationId,
  fromZernioProfileId,
  templateName,
  templateLanguage,
  templateParams,
}: SendTemplateIntoThreadInput): Promise<string> {
  const apiKey = getApiKey()

  const response = await fetchWithRateLimitRetry(
    `${ZERNIO_API_BASE_URL_V1}/inbox/conversations/${encodeURIComponent(zernioConversationId)}/messages`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        accountId: fromZernioProfileId,
        template: {
          elements: [
            {
              name: templateName,
              language: templateLanguage,
              components: templateParams?.length
                ? [
                    {
                      type: 'body',
                      parameters: templateParams.map((v) => ({ type: 'text', text: v })),
                    },
                  ]
                : undefined,
            },
          ],
        },
      }),
    },
  )

  if (!response.ok) {
    throw new ZernioApiError('invio template fallito', response.status, await response.text())
  }

  const json = (await response.json()) as { success?: boolean; data?: { messageId?: string } }

  if (!json.data?.messageId) {
    throw new Error(`[zernio] risposta invio template senza messageId: ${JSON.stringify(json)}`)
  }

  return json.data.messageId
}

type OpenConversationInput = {
  accountId: string
  participantId: string
  templateName: string
  templateLanguage: string
  templateParams?: string[]
}

type OpenConversationResult = {
  messageId: string
  conversationId: string
}

// RESTA SU v1: v2 template shape undocumented as of 2026-12-09 (in v2 questo flusso e POST /messages
// con `template`, non documentato). v1 funziona fino al 2027-03-07.
// POST /v1/inbox/conversations APRE una conversazione nuova (nessun thread esistente
// con quel contatto) inviando un template pre-approvato, unico modo per iniziare a
// scrivere fuori dalla finestra di 24h di WhatsApp. Diverso da sendWhatsappMessage
// sopra, che risponde DENTRO un thread già aperto con testo libero.
export async function openConversation({
  accountId,
  participantId,
  templateName,
  templateLanguage,
  templateParams,
}: OpenConversationInput): Promise<OpenConversationResult> {
  const apiKey = getApiKey()

  const response = await fetchWithRateLimitRetry(`${ZERNIO_API_BASE_URL_V1}/inbox/conversations`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      accountId,
      participantId,
      templateName,
      templateLanguage,
      ...(templateParams ? { templateParams } : {}),
    }),
  })

  if (!response.ok) {
    throw new ZernioApiError('apertura conversazione fallita', response.status, await response.text())
  }

  const json = (await response.json()) as { success?: boolean; data?: { messageId?: string; conversationId?: string } }

  if (!json.data?.messageId || !json.data?.conversationId) {
    throw new Error(`[zernio] risposta apertura conversazione incompleta: ${JSON.stringify(json)}`)
  }

  return {
    messageId: json.data.messageId,
    conversationId: json.data.conversationId,
  }
}
