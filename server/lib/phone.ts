// Normalizzazione condivisa: prima duplicata in 3 file (conversations.ts, skool.ts,
// e mancante del tutto nel webhook Zernio e in contacts.ts) — un contatto creato da un
// percorso con un formato e ritrovato da un altro con un formato diverso produceva
// contatti/conversazioni duplicati per la STESSA persona (bug reale, 2026-07-06).
//
// Canonicalizzazione (2026-07-07): riportiamo ogni numero a una forma unica E.164-like
// "+<prefisso paese><numero>" così che tutte le varianti dello STESSO numero collassino
// e la deduplica per telefono (select-by-phone a ogni creazione contatto) le riconosca:
//   "+39 340 1234567" · "0039 340 1234567" · "39 340 1234567" · "340 1234567"  →  "+393401234567"
// Il prefisso 39 viene aggiunto SOLO ai cellulari italiani scritti senza prefisso paese
// (iniziano con 3, 10 cifre) — l'unico caso ambiguo, ma in un CRM italiano è la regola.
// I numeri con "+" o "00" hanno già il prefisso paese e non vengono toccati su quel fronte.
export function normalizePhone(raw: string): string {
  const trimmed = (raw ?? '').trim()
  if (!trimmed) return ''

  const hadPlus = trimmed.startsWith('+')
  let digits = trimmed.replace(/[^\d]/g, '')
  if (!digits) return ''

  if (digits.startsWith('00')) {
    // Prefisso internazionale "00" ≡ "+": lo togliamo, il resto include già il paese.
    digits = digits.slice(2)
  } else if (!hadPlus && /^3\d{9}$/.test(digits)) {
    // Cellulare italiano senza prefisso paese (3xx + 7 cifre = 10) → anteponi 39.
    digits = '39' + digits
  }

  return digits ? `+${digits}` : ''
}
