const ZERNIO_API_BASE_URL = 'https://zernio.com/api'

// Numero massimo di retry su 429 (rate limit). L'API espone Retry-After (secondi)
// e X-RateLimit-* nei header (confermato via Access-Control-Expose-Headers) — onoriamo
// Retry-After quando presente, altrimenti backoff fisso breve. Un solo retry: questo
// client è usato sia da request interattive (invio messaggio da Inbox) sia da loop
// batch (automationEngine), e non vogliamo bloccare a lungo nel primo caso.
const MAX_RATE_LIMIT_RETRIES = 1
const DEFAULT_RETRY_DELAY_MS = 1000

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function retryDelayMsFromHeaders(headers: Headers): number {
  const retryAfter = headers.get('Retry-After')
  if (!retryAfter) return DEFAULT_RETRY_DELAY_MS

  const seconds = Number(retryAfter)
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000

  // Retry-After può anche essere una HTTP-date; se non è un numero di secondi
  // proviamo a parsarlo come data, altrimenti fallback al default.
  const dateMs = Date.parse(retryAfter)
  if (!Number.isNaN(dateMs)) return Math.max(0, dateMs - Date.now())

  return DEFAULT_RETRY_DELAY_MS
}

// Esegue fetch con un retry su risposta 429, onorando Retry-After. Le altre
// condizioni di errore (4xx/5xx diversi da 429) non vengono ritentate qui:
// restano responsabilità del chiamante, che già gestisce !response.ok.
async function fetchWithRateLimitRetry(input: string, init: RequestInit): Promise<Response> {
  let attempt = 0

  while (true) {
    const response = await fetch(input, init)

    if (response.status !== 429 || attempt >= MAX_RATE_LIMIT_RETRIES) {
      return response
    }

    const delayMs = retryDelayMsFromHeaders(response.headers)
    console.warn(`[zernio] 429 rate limit su ${input}, retry tra ${delayMs}ms`)
    await sleep(delayMs)
    attempt += 1
  }
}

type SendWhatsappMessageInput = {
  zernioConversationId: string
  fromZernioProfileId: string
  text: string
}

// POST /v1/inbox/conversations/{conversationId}/messages invia testo libero
// DENTRO una conversazione già esistente (richiede una finestra di 24h aperta
// lato Meta). Il conversationId va preso da event.message.conversationId sul
// primo webhook inbound di quel contatto — non esiste un modo per "creare" una
// conversazione verso un numero senza thread con solo testo libero (WhatsApp
// richiederebbe un template approvato in quel caso, endpoint POST /v1/inbox/conversations,
// non usato qui perché il nostro flusso risponde sempre a un thread già aperto dal contatto).
export async function sendWhatsappMessage({
  zernioConversationId,
  fromZernioProfileId,
  text,
}: SendWhatsappMessageInput): Promise<string> {
  const apiKey = process.env.ZERNIO_API_KEY

  if (!apiKey) {
    throw new Error('[zernio] ZERNIO_API_KEY non impostata')
  }

  const response = await fetchWithRateLimitRetry(
    `${ZERNIO_API_BASE_URL}/v1/inbox/conversations/${encodeURIComponent(zernioConversationId)}/messages`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        accountId: fromZernioProfileId,
        message: text,
      }),
    },
  )

  if (!response.ok) {
    const body = await response.text()
    throw new Error(`[zernio] invio messaggio fallito: status ${response.status}, body ${body}`)
  }

  const json = (await response.json()) as { success?: boolean; data?: { messageId?: string } }

  if (!json.data?.messageId) {
    throw new Error(`[zernio] risposta invio senza messageId: ${JSON.stringify(json)}`)
  }

  return json.data.messageId
}

type SendTemplateIntoThreadInput = {
  zernioConversationId: string
  fromZernioProfileId: string
  templateName: string
  templateLanguage: string
  templateParams?: string[]
}

// POST /v1/inbox/conversations/{conversationId}/messages invia un template
// pre-approvato DENTRO una conversazione già esistente, per riaprire la finestra
// di 24h di WhatsApp quando è scaduta. Stesso endpoint di sendWhatsappMessage
// sopra, ma con { template: {...} } al posto di { message: text } nel body.
export async function sendTemplateIntoThread({
  zernioConversationId,
  fromZernioProfileId,
  templateName,
  templateLanguage,
  templateParams,
}: SendTemplateIntoThreadInput): Promise<string> {
  const apiKey = process.env.ZERNIO_API_KEY

  if (!apiKey) {
    throw new Error('[zernio] ZERNIO_API_KEY non impostata')
  }

  const response = await fetchWithRateLimitRetry(
    `${ZERNIO_API_BASE_URL}/v1/inbox/conversations/${encodeURIComponent(zernioConversationId)}/messages`,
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
    const body = await response.text()
    throw new Error(`[zernio] invio template fallito: status ${response.status}, body ${body}`)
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
  const apiKey = process.env.ZERNIO_API_KEY

  if (!apiKey) {
    throw new Error('[zernio] ZERNIO_API_KEY non impostata')
  }

  const response = await fetchWithRateLimitRetry(`${ZERNIO_API_BASE_URL}/v1/inbox/conversations`, {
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
    const body = await response.text()
    throw new Error(`[zernio] apertura conversazione fallita: status ${response.status}, body ${body}`)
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
