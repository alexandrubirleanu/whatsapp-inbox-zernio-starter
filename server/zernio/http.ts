// Livello HTTP condiviso per l'API Zernio v2 (https://docs.zernio.com).
//
// - Base URL v2: https://api.zernio.com/v2 (stessa API key, header `Authorization: Bearer <key>`).
// - Errori v2: `{ error: { code, message, retryable, requestId, ... } }`. Si ragiona su `error.code`,
//   si ritenta solo se `retryable` (o 429 con Retry-After).
// - Le operazioni di scrittura richiedono l'header `idempotency-key`: chiave NUOVA per ogni richiesta
//   nuova, STESSA chiave sui retry (qui: sul retry automatico dopo 429).
// - Liste: `limit` + `cursor`, risposta `{ data, pagination: { nextCursor, hasMore } }`.
import crypto from 'node:crypto'

export const ZERNIO_API_BASE_URL_V2 = 'https://api.zernio.com/v2'

// Le sole chiamate rimaste su v1 sono gli INVII DI TEMPLATE WhatsApp (vedi client.ts):
// in v2 `template` di POST /messages e un oggetto libero senza forma documentata
// (v2 template shape undocumented as of 2026-12-09). v1 resta attivo fino al 2027-03-07.
export const ZERNIO_API_BASE_URL_V1 = 'https://zernio.com/api/v1'

// Numero massimo di retry su 429 (rate limit). Un solo retry: questo client e usato sia da request
// interattive (invio messaggio da Inbox) sia da loop batch (automationEngine), e non vogliamo
// bloccare a lungo nel primo caso.
const MAX_RATE_LIMIT_RETRIES = 1
const DEFAULT_RETRY_DELAY_MS = 1000

export function getApiKey(): string {
  const apiKey = process.env.ZERNIO_API_KEY

  if (!apiKey) {
    throw new Error('[zernio] ZERNIO_API_KEY non impostata')
  }

  return apiKey
}

export type ZernioErrorEnvelope = {
  code?: string
  message?: string
  retryable?: boolean
  requestId?: string
}

// Errore HTTP dell'API. Il `message` mantiene il formato storico "status <N>, body <raw>" perche
// server/lib/zernioErrors.ts lo analizza per mostrare ai venditori un messaggio comprensibile.
export class ZernioApiError extends Error {
  readonly status: number
  readonly code: string | null
  readonly retryable: boolean
  readonly requestId: string | null

  constructor(label: string, status: number, body: string) {
    super(`[zernio] ${label}: status ${status}, body ${body}`)
    this.name = 'ZernioApiError'
    this.status = status

    const envelope = parseErrorEnvelope(body)
    this.code = envelope?.code ?? null
    this.retryable = envelope?.retryable === true
    this.requestId = envelope?.requestId ?? null
  }
}

export function parseErrorEnvelope(body: string): ZernioErrorEnvelope | null {
  try {
    const parsed = JSON.parse(body) as { error?: unknown }
    return parsed.error && typeof parsed.error === 'object' ? (parsed.error as ZernioErrorEnvelope) : null
  } catch {
    return null
  }
}

export function newIdempotencyKey(): string {
  return crypto.randomUUID()
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function retryDelayMsFromHeaders(headers: Headers): number {
  const retryAfter = headers.get('Retry-After')
  if (!retryAfter) return DEFAULT_RETRY_DELAY_MS

  const seconds = Number(retryAfter)
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000

  // Retry-After puo anche essere una HTTP-date.
  const dateMs = Date.parse(retryAfter)
  if (!Number.isNaN(dateMs)) return Math.max(0, dateMs - Date.now())

  return DEFAULT_RETRY_DELAY_MS
}

// fetch con un retry su 429, onorando Retry-After. Il retry riusa lo stesso `init` (quindi la stessa
// idempotency-key). Gli altri errori non vengono ritentati qui.
export async function fetchWithRateLimitRetry(input: string, init: RequestInit): Promise<Response> {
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

type RequestOptions = {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'
  query?: Record<string, string | number | undefined>
  body?: unknown
  // Obbligatoria sulle scritture v2. Se omessa su POST/PATCH viene generata una chiave nuova.
  idempotencyKey?: string
}

// Chiamata a un'operazione v2. `label` e solo per i messaggi d'errore (es. "invio messaggio fallito").
export async function zernioRequest<T>(path: string, label: string, options: RequestOptions = {}): Promise<T> {
  const method = options.method ?? 'GET'
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (value !== undefined) params.set(key, String(value))
  }
  const qs = params.toString()

  const headers: Record<string, string> = {
    Authorization: `Bearer ${getApiKey()}`,
    'Content-Type': 'application/json',
  }
  if (method === 'POST' || method === 'PATCH') {
    headers['idempotency-key'] = options.idempotencyKey ?? newIdempotencyKey()
  }

  const response = await fetchWithRateLimitRetry(`${ZERNIO_API_BASE_URL_V2}${path}${qs ? `?${qs}` : ''}`, {
    method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  })

  if (!response.ok) {
    throw new ZernioApiError(label, response.status, await response.text())
  }

  return (await response.json()) as T
}

type Page<T> = { data: T[]; pagination: { nextCursor: string | null; hasMore: boolean } }

// Scorre una lista paginata a cursore fino a `hasMore === false`, rimandando `nextCursor` invariato
// con la stessa query. `page`/`offset`/`skip` sono rifiutati da v2.
export async function zernioList<T>(
  path: string,
  label: string,
  query: Record<string, string | number | undefined> = {},
): Promise<{ items: T[]; last: Page<T> }> {
  const items: T[] = []
  let cursor: string | undefined

  while (true) {
    const page = await zernioRequest<Page<T> & Record<string, unknown>>(path, label, {
      query: { ...query, limit: 100, cursor },
    })
    items.push(...page.data)

    if (!page.pagination?.hasMore || !page.pagination.nextCursor) {
      return { items, last: page }
    }
    cursor = page.pagination.nextCursor
  }
}
