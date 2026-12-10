// Wrapper fetch per WhatsApp Message Templates via Zernio (template pre-approvati
// da Meta, richiesti per aprire una conversazione senza thread esistente).

import { ZernioApiError, newIdempotencyKey, zernioList, zernioRequest } from './http'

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

// Errori 5xx dell'API Zernio a volte espongono internals grezzi invece di un 4xx pulito.
// Non li propaghiamo all'utente finale: solo un messaggio generico, il dettaglio resta nei log server.
async function guard5xx<T>(label: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (e) {
    if (e instanceof ZernioApiError && e.status >= 500) {
      console.error(`[zernio] errore server su ${label}: ${e.message}`)
      throw new Error('[zernio] servizio non disponibile, riprova piu tardi')
    }
    throw e
  }
}

// v2: GET /channels/whatsapp/{accountId}/templates (una voce per nome E lingua, paginata a cursore).
export async function listTemplates(accountId: string): Promise<ZernioTemplate[]> {
  return guard5xx('GET templates', async () => {
    const { items } = await zernioList<ZernioTemplate>(
      `/channels/whatsapp/${encodeURIComponent(accountId)}/templates`,
      'richiesta fallita: GET templates',
    )
    return items
  })
}

export type CreateTemplateInput = {
  accountId: string
  name: string
  category: ZernioTemplateCategory
  language: string
  bodyText: string
}

// v2: POST /channels/whatsapp/{accountId}/templates (idempotency-key obbligatoria; `accountId` va nel path,
// non nel body: i campi sconosciuti sono rifiutati con 400 unknown_field). La risposta e il template stesso.
export async function createTemplate({
  accountId,
  name,
  category,
  language,
  bodyText,
}: CreateTemplateInput): Promise<Pick<ZernioTemplate, 'id' | 'name' | 'status'>> {
  const template = await guard5xx('POST templates', () =>
    zernioRequest<Partial<ZernioTemplate>>(
      `/channels/whatsapp/${encodeURIComponent(accountId)}/templates`,
      'richiesta fallita: POST templates',
      {
        method: 'POST',
        idempotencyKey: newIdempotencyKey(),
        body: {
          name,
          category,
          language,
          // Lo schema v2 accetta solo il tipo minuscolo "body" (const nello spec).
          components: [{ type: 'body', text: bodyText }],
        },
      },
    ),
  )

  if (!template.id || !template.name || !template.status) {
    throw new Error(`[zernio] creazione template senza risposta template: ${JSON.stringify(template)}`)
  }

  return {
    id: template.id,
    name: template.name,
    status: template.status,
  }
}

// v2 cancella UNA variante di lingua per id (DELETE .../templates/{templateId}). v1 cancellava per nome
// tutte le lingue: per mantenere lo stesso comportamento si elencano le varianti con quel nome e si
// cancella ciascun id.
export async function deleteTemplate(accountId: string, name: string): Promise<void> {
  await guard5xx('DELETE templates', async () => {
    const { items } = await zernioList<ZernioTemplate>(
      `/channels/whatsapp/${encodeURIComponent(accountId)}/templates`,
      'eliminazione template fallita: GET templates',
      { name },
    )

    for (const template of items) {
      await zernioRequest(
        `/channels/whatsapp/${encodeURIComponent(accountId)}/templates/${encodeURIComponent(template.id)}`,
        `eliminazione template fallita: DELETE templates/${name}`,
        { method: 'DELETE' },
      )
    }
  })
}
