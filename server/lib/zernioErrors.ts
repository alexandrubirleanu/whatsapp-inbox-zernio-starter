// Traduzione degli errori di invio WhatsApp (Zernio -> Meta) in messaggi leggibili dai
// venditori, in italiano. Due sorgenti:
//   1) webhook `message.failed`  -> porta { code, title, message } strutturato (event.error)
//   2) eccezione di invio in zernio/client.ts -> messaggio "[zernio] invio ... fallito:
//      status <N>, body <raw>" con dentro il JSON di errore Meta.
// Principio: riconosciamo con alta confidenza i pochi errori ricorrenti (finestra 24h,
// template, numero non valido, rate limit) e per tutto il resto mostriamo il testo REALE
// di Meta invece di indovinare una causa sbagliata.

export type MetaError = { code?: string | number | null; title?: string | null; message?: string | null }
export type DescribedError = { code: string; message: string }

function haystack(err: MetaError | null | undefined): string {
  return `${err?.title ?? ''} ${err?.message ?? ''}`.toLowerCase()
}

// Mappa err Meta -> { code, message italiano }. Il matching primario è per keyword sul
// testo reale (più affidabile del codice, che passa attraverso Zernio); i codici noti
// sono un rinforzo. Fallback = testo Meta reale, mai una causa inventata.
export function describeMetaError(err: MetaError | null | undefined): DescribedError {
  const code = err?.code != null && String(err.code).trim() ? String(err.code) : ''
  const text = haystack(err)
  const has = (...needles: string[]) => needles.some((n) => text.includes(n))

  // Codici dell'API Zernio v2 (error.code), stabili e documentati: li riconosciamo prima dei testi Meta.
  if (code === 'rate_limited') {
    return { code, message: 'Troppi invii in poco tempo: riprova tra qualche minuto.' }
  }
  if (code === 'template_required' || code === 'recipient_must_message_first') {
    return { code, message: 'Finestra di 24 ore scaduta o nessuna conversazione aperta: serve un template approvato per scrivere a questo contatto.' }
  }
  if (code === 'recipient_opted_out') {
    return { code, message: 'Il contatto ha bloccato o non ha acconsentito ai messaggi da questo numero.' }
  }

  // Finestra 24h scaduta (errore più frequente per i venditori).
  if (code === '131047' || code === '470' || has('24-hour', '24 hour', 're-engagement', 'outside the allowed window', 'more than 24 hours')) {
    return { code: code || '131047', message: 'Finestra di 24 ore scaduta: serve un template approvato per riscrivere a questo contatto.' }
  }

  // Numero di parametri del template errato (va controllato PRIMA del ramo template generico).
  if (has('number of parameters', 'parameter count', 'localizable_params', 'parameters do not match', 'expected number of params')) {
    return { code: code || '132000', message: 'I valori inseriti non combaciano con i segnaposto del template ({{1}}, {{2}}...).' }
  }

  // Valori del template non validi: 132005 = testo idratato troppo lungo, 132012 = formato
  // parametro errato. Il template È approvato ed esiste: il problema sono i valori passati.
  if (['132005', '132012'].includes(code) || has('hydrated text', 'too long', 'parameter format', 'format mismatch', 'formatted incorrectly')) {
    return { code: code || '132005', message: 'I valori inseriti nel template non vanno bene: un valore è troppo lungo o nel formato sbagliato. Correggili e riprova.' }
  }

  // Template non approvato / in pausa / inesistente nella lingua.
  if (['132001', '132007', '132015', '132016', '132068', '132069'].includes(code) || has('template', 'not been approved', 'paused', 'does not exist in')) {
    return { code: code || '132001', message: 'Template non utilizzabile: non è approvato, è in pausa o non esiste nella lingua scelta.' }
  }

  // Numero non WhatsApp valido / non raggiungibile.
  if (['131026', '131052', '131051'].includes(code) || has('not a valid whatsapp', 'no whatsapp account', 'recipient phone number not', 'undeliverable', 'not registered on whatsapp')) {
    return { code: code || '131026', message: 'Il numero non risulta un contatto WhatsApp valido o non è raggiungibile.' }
  }

  // Rate limit / throughput.
  if (['131048', '130429', '80007'].includes(code) || has('rate limit', 'too many', 'throughput', 'spam rate', 'reached the limit')) {
    return { code: code || '131048', message: 'Troppi invii in poco tempo: riprova tra qualche minuto.' }
  }

  // Contatto ha bloccato / opt-out.
  if (has('opt out', 'opted out', 'blocked', 'user is not opted in')) {
    return { code: code || 'optout', message: 'Il contatto ha bloccato o non ha acconsentito ai messaggi da questo numero.' }
  }

  // Credito / configurazione account WhatsApp Business.
  if (['131042'].includes(code) || has('payment', 'billing', 'business account is not', 'account has been restricted')) {
    return { code: code || '131042', message: 'Problema di configurazione o credito sull’account WhatsApp Business (contatta un admin).' }
  }

  // Fallback: mostra il testo reale di Meta, senza indovinare.
  const metaMsg = (err?.message ?? err?.title ?? '').toString().trim()
  return {
    code: code || 'unknown',
    message: metaMsg ? `Errore WhatsApp: ${metaMsg}` : 'Invio non riuscito per un errore WhatsApp non identificato.',
  }
}

// Stringa compatta da salvare su messages.statusDetail (mostrata sotto il messaggio failed).
export function describeMetaErrorForStorage(err: MetaError | null | undefined): string {
  const { code, message } = describeMetaError(err)
  return code && code !== 'unknown' && code !== 'optout' ? `${message} (codice ${code})` : message
}

// Estrae dall'eccezione di invio (zernio/client.ts) l'errore Meta e lo descrive.
export function describeZernioSendError(raw: unknown): DescribedError {
  const text = raw instanceof Error ? raw.message : String(raw)

  // Config mancante lato server (nessuna chiamata HTTP fatta).
  if (/ZERNIO_API_KEY/.test(text)) {
    return { code: 'config', message: 'Configurazione WhatsApp mancante lato server: contatta un admin.' }
  }

  const statusMatch = text.match(/status (\d{3})/)
  const httpStatus = statusMatch ? Number(statusMatch[1]) : null

  // Estrae il JSON dopo "body ".
  let meta: MetaError | null = null
  const bodyIdx = text.indexOf('body ')
  if (bodyIdx !== -1) {
    const bodyStr = text.slice(bodyIdx + 5).trim()
    try {
      const parsed = JSON.parse(bodyStr) as Record<string, unknown>
      const asErr = (v: unknown): MetaError | null =>
        v && typeof v === 'object' ? (v as MetaError) : null
      meta =
        asErr((parsed as { error?: unknown }).error) ??
        asErr((parsed as { data?: { error?: unknown } }).data?.error) ??
        (Array.isArray((parsed as { errors?: unknown }).errors)
          ? asErr((parsed as { errors: unknown[] }).errors[0])
          : null) ??
        (typeof (parsed as { message?: unknown }).message === 'string'
          ? { message: (parsed as { message: string }).message }
          : null)
    } catch {
      // body non-JSON: usalo come messaggio grezzo se sembra utile. Una pagina HTML
      // (es. "<html>Bad Gateway</html>" da un gateway) NON è un errore Meta reale: la
      // lasciamo cadere così il ramo "provider non disponibile" può gestirla.
      if (bodyStr && bodyStr.length < 300 && !bodyStr.trimStart().startsWith('<')) meta = { message: bodyStr }
    }
  }

  // Risposta accettata ma senza messageId (invio non confermato da WhatsApp).
  if (!meta && /senza messageId|incompleta/.test(text)) {
    return { code: 'no_message_id', message: 'WhatsApp non ha confermato l’invio (nessun ID messaggio). Riprova.' }
  }

  const described = describeMetaError(meta)
  const hasRealText = Boolean(meta && (meta.message || meta.title))

  // Errore lato PROVIDER (Zernio), non lato Meta: la loro API risponde con un errore interno
  // (api_error / internal_error), un 5xx da gateway, o un problema di rete/DB del loro
  // servizio (pool di connessione, socket TLS caduto...). Non è la finestra 24h né il numero:
  // è un intoppo passeggero del servizio WhatsApp. Solo se non c'è un errore Meta reale.
  const looksProviderDown =
    /"type"\s*:\s*"api_error"/i.test(text) ||
    /"code"\s*:\s*"(internal_error|temporarily_unavailable)"/i.test(text) ||
    /connection pool|socket disconnected|secure tls|econnreset|etimedout|service unavailable|bad gateway|gateway timeout/i.test(text) ||
    (httpStatus !== null && httpStatus >= 502)
  if (looksProviderDown && !hasRealText) {
    return { code: 'provider_unavailable', message: 'WhatsApp momentaneamente non disponibile (problema del provider). Riprova tra poco.' }
  }

  // Sintetizziamo un messaggio generico con lo stato HTTP SOLO se non abbiamo nessun testo
  // reale da mostrare. Se un testo Meta c'è (anche non mappato), lo teniamo: meglio l'errore
  // vero che un generico "verifica il template" potenzialmente fuorviante.
  if (described.code === 'unknown' && httpStatus && !hasRealText) {
    return { code: String(httpStatus), message: `Invio non riuscito (errore ${httpStatus}). Riprova tra poco.` }
  }
  return described
}
