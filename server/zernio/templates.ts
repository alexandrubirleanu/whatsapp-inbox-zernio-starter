// Wrapper fetch per WhatsApp Message Templates via Zernio (template pre-approvati
// da Meta, richiesti per aprire una conversazione senza thread esistente).

const ZERNIO_API_BASE_URL = 'https://zernio.com/api'

export type ZernioTemplateStatus = 'APPROVED' | 'PENDING' | 'REJECTED'

export type ZernioTemplateCategory = 'AUTHENTICATION' | 'MARKETING' | 'UTILITY'

export type ZernioTemplateComponent = {
  type: string
  text?: string
}

export type ZernioTemplate = {
  id: string
  name: string
  status: ZernioTemplateStatus
  category: ZernioTemplateCategory
  language: string
  components: ZernioTemplateComponent[]
}

function requireApiKey(): string {
  const apiKey = process.env.ZERNIO_API_KEY

  if (!apiKey) {
    throw new Error('[zernio] ZERNIO_API_KEY non impostata')
  }

  return apiKey
}

async function zernioFetch<T>(path: string, init: RequestInit): Promise<T> {
  const apiKey = requireApiKey()

  const response = await fetch(`${ZERNIO_API_BASE_URL}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      ...init.headers,
    },
  })

  if (!response.ok) {
    const body = await response.text()

    // Errori 5xx dell'API Zernio a volte espongono internals grezzi (es. Mongoose
    // CastError quando accountId e malformato/stale) invece di un 4xx pulito.
    // Non li propaghiamo all'utente finale: solo un messaggio generico, il body
    // grezzo resta nei log server.
    if (response.status >= 500) {
      console.error(`[zernio] errore server ${response.status} su ${init.method ?? 'GET'} ${path}: ${body}`)
      throw new Error('[zernio] servizio non disponibile, riprova piu tardi')
    }

    throw new Error(`[zernio] richiesta fallita: ${init.method ?? 'GET'} ${path} status ${response.status}, body ${body}`)
  }

  return (await response.json()) as T
}

export async function listTemplates(accountId: string): Promise<ZernioTemplate[]> {
  const json = await zernioFetch<{ success?: boolean; templates?: ZernioTemplate[] }>(
    `/v1/whatsapp/templates?accountId=${encodeURIComponent(accountId)}`,
    { method: 'GET' },
  )

  return json.templates ?? []
}

export type CreateTemplateInput = {
  accountId: string
  name: string
  category: ZernioTemplateCategory
  language: string
  bodyText: string
}

export async function createTemplate({
  accountId,
  name,
  category,
  language,
  bodyText,
}: CreateTemplateInput): Promise<Pick<ZernioTemplate, 'id' | 'name' | 'status'>> {
  const json = await zernioFetch<{ success?: boolean; template?: ZernioTemplate }>('/v1/whatsapp/templates', {
    method: 'POST',
    body: JSON.stringify({
      accountId,
      name,
      category,
      language,
      // La doc Zernio mostra "type": "BODY" (maiuscolo) ma l'API reale valida solo
      // il valore minuscolo "body" — con "BODY" risponde 400 {error:"Invalid input"}
      // senza altra spiegazione. Verificato empiricamente contro l'API il 2026-07-05.
      components: [{ type: 'body', text: bodyText }],
    }),
  })

  if (!json.template) {
    throw new Error(`[zernio] creazione template senza risposta template: ${JSON.stringify(json)}`)
  }

  return {
    id: json.template.id,
    name: json.template.name,
    status: json.template.status,
  }
}

export async function deleteTemplate(accountId: string, name: string): Promise<void> {
  const apiKey = requireApiKey()

  const response = await fetch(
    `${ZERNIO_API_BASE_URL}/v1/whatsapp/templates/${encodeURIComponent(name)}?accountId=${encodeURIComponent(accountId)}`,
    {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${apiKey}` },
    },
  )

  if (!response.ok) {
    const body = await response.text()
    throw new Error(`[zernio] eliminazione template fallita: DELETE /v1/whatsapp/templates/${name} status ${response.status}, body ${body}`)
  }
}
