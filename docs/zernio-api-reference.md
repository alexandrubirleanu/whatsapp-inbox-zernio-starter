# Zernio API Reference (WhatsApp)

Reference sintetica degli endpoint Zernio rilevanti per una app di messaggistica WhatsApp: autenticazione, numeri/WABA, invio messaggi, template, webhook e pricing. È una versione ripulita e riorganizzata, focalizzata sul solo canale WhatsApp. Per la guida di integrazione passo-passo vedi [`ZERNIO.md`](./ZERNIO.md).

- **Base URL**: `https://zernio.com/api`
- **Auth**: header `Authorization: Bearer <ZERNIO_API_KEY>` su ogni richiesta.
- **Formato**: richieste e risposte in JSON (`Content-Type: application/json`).

Gli identificativi reali sono sostituiti da placeholder: `<accountId>`, `<profileId>`, `<conversationId>`, `<participantId>`, `<templateName>`, `<phoneNumberDocId>`.

---

## Indice

1. [Autenticazione](#1-autenticazione)
2. [Modello dati](#2-modello-dati)
3. [Numeri e WABA](#3-numeri-e-waba)
4. [Messaggi](#4-messaggi)
5. [Template](#5-template)
6. [Webhook](#6-webhook)
7. [Pricing](#7-pricing)
8. [Rate limit](#8-rate-limit)
9. [Errori Meta comuni](#9-errori-meta-comuni)

---

## 1. Autenticazione

Tutte le richieste richiedono una API key nell'header `Authorization`.

```
Authorization: Bearer <ZERNIO_API_KEY>
```

- **Formato chiave**: prefisso `sk_` seguito da 64 caratteri hex. Lato Zernio è salvata come hash SHA-256 e mostrata **solo alla creazione**.
- **Generazione**: dashboard Zernio, `Settings → API Keys → Create API Key` (oppure [zernio.com/dashboard/api-keys](https://zernio.com/dashboard/api-keys)). Servono permessi **read-write**.
- **SDK ufficiali** (`@zernio/node`, `zernio-sdk` Python) leggono la env var `ZERNIO_API_KEY` di default. Alcuni endpoint WhatsApp molto recenti non sono ancora esposti dagli SDK: in quei casi si usa HTTP raw.

---

## 2. Modello dati

| Entità | Descrizione | Identificativo |
|---|---|---|
| **Profile** | Contenitore che raggruppa più account social (es. un brand o progetto). | `<profileId>` |
| **Account** | Un singolo canale connesso. **Un numero WhatsApp è un Account.** È il parametro più usato in query e body. | `<accountId>` |
| **Conversation** | Un thread 1:1 con un contatto su un dato account. | `<conversationId>` |
| **Contact** | Anagrafica base (nome, tag, opt-in, custom field). | `<contactId>` |

Zernio è un layer di messaggistica, non un CRM: non fornisce team/ruoli/permessi, assegnazione conversazioni, code di lavoro, SLA o pipeline. Questi livelli vanno costruiti nell'app che consuma l'API.

---

## 3. Numeri e WABA

### 3.1 Endpoint numeri

| Metodo e path | Scopo |
|---|---|
| `GET /v1/whatsapp/phone-numbers` | Elenca numeri posseduti (`numbers`), collegati via Embedded Signup (`connected`) e l'eventuale `sandbox`. |
| `GET /v1/whatsapp/phone-numbers/countries` | Paesi disponibili, prezzo mensile in cent, `needsKyc`, disponibilità calling. |
| `POST /v1/whatsapp/phone-numbers/purchase` | Acquista un numero: `{ profileId, country }`. |
| `GET /v1/whatsapp/number-info?accountId=<accountId>` | Snapshot live da Meta: quality rating, messaging tier, throughput, badge business. |

Shape della risposta di `GET /v1/whatsapp/phone-numbers`:

```json
{
  "numbers": [
    {
      "_id": "<phoneNumberDocId>",
      "phoneNumber": "+1...",
      "country": "US",
      "status": "active",
      "monthlyCents": 200,
      "profileId": { "_id": "<profileId>", "name": "..." },
      "socialAccountId": "<accountId>",
      "provisionedAt": "...",
      "createdAt": "..."
    }
  ],
  "connected": [
    { "accountId": "<accountId>", "phoneNumber": "+1...", "displayName": "...", "profileId": "<profileId>", "connectedAt": "..." }
  ],
  "sandbox": null
}
```

> Per i numeri **Zernio-provisioned** (`numbers[]`), l'`accountId` da usare nelle chiamate è il campo `socialAccountId`, non `_id` (che è il documento del numero, usato solo per gli endpoint di calling). Per i numeri **connected**, l'`accountId` è il campo omonimo.

### 3.2 Connessione di una WABA

Tre modalità:

1. **Redirect flow (consigliato)**: `GET /v1/connect/whatsapp?profileId=<profileId>&redirect_url=...` restituisce un `authUrl` (signup Meta). Al ritorno, i query param includono `accountId`, `profileId`, `username`.
2. **Headless credentials (no browser)**: `POST /v1/connect/whatsapp/credentials` con `{ profileId, accessToken, wabaId, phoneNumberId }`. Richiede un System User Meta con permessi `whatsapp_business_management` + `whatsapp_business_messaging`.
3. **Dashboard**: flusso guidato `Connections → Connect WhatsApp` (nuovo numero provisionato da Zernio, oppure numero esistente via Embedded Signup Meta).

### 3.3 KYC (paesi regolamentati)

I numeri non-instant richiedono un KYC one-time. Flusso essenziale:

| Metodo e path | Scopo |
|---|---|
| `GET /v1/whatsapp/phone-numbers/availability?country=XX` | Ritorna `addressConstraint` (`geo` / `country` / `none`). |
| `GET /v1/whatsapp/phone-numbers/kyc?country=XX&profileId=<profileId>` | Campi esatti richiesti (testo, indirizzo, documenti). |
| `POST /v1/whatsapp/phone-numbers/kyc` | Invia i valori: `{ profileId, country, values, documents, address }`. |
| `POST /v1/whatsapp/phone-numbers/kyc/share` | Genera un hosted KYC link white-label (single-use, 7 giorni). |

I documenti ID spesso vanno caricati con **fronte e retro in un unico file**. Zernio non storicizza la PII: la inoltra in-request al provider dei numeri.

### 3.4 Sandbox

Numero WhatsApp condiviso per test senza acquisto. Presente nel campo `sandbox` di `GET /v1/whatsapp/phone-numbers`.

| Metodo e path | Scopo |
|---|---|
| `POST /v1/whatsapp/sandbox/sessions` | Attiva una sessione: `{ phone }` invia il template `sandbox_start`. |
| `DELETE /v1/whatsapp/sandbox/sessions/<sessionId>` | Chiude la sessione (per cambiare telefono). |

Limiti: 1 sessione attiva per utente, 50 messaggi / 5 destinatari distinti per 24h, gratis. Unico template ammesso: `sandbox_start`.

---

## 4. Messaggi

### 4.1 Regola delle 24 ore

Messaggi free-form solo entro 24 ore dall'ultimo messaggio del cliente. Fuori da quella finestra serve un **template approvato da Meta**. I template utility inviati dentro la finestra di customer service sono gratuiti.

### 4.2 Inbox: invio 1:1

**Testo libero dentro un thread esistente:**

```
POST /v1/inbox/conversations/<conversationId>/messages
```
```json
{ "accountId": "<accountId>", "message": "Testo del messaggio" }
```

**Template dentro un thread esistente** (riapre la finestra 24h):

```
POST /v1/inbox/conversations/<conversationId>/messages
```
```json
{
  "accountId": "<accountId>",
  "template": {
    "elements": [
      {
        "name": "<templateName>",
        "language": "it",
        "components": [
          { "type": "body", "parameters": [ { "type": "text", "text": "valore1" } ] }
        ]
      }
    ]
  }
}
```

**Apertura di una conversazione nuova con un template:**

```
POST /v1/inbox/conversations
```
```json
{
  "accountId": "<accountId>",
  "participantId": "<participantId>",
  "templateName": "<templateName>",
  "templateLanguage": "it",
  "templateParams": ["valore1"]
}
```

Shape delle risposte:

- Invio in-thread: `{ "success": true, "data": { "messageId": "<messageId>" } }`.
- Apertura conversazione: `{ "success": true, "data": { "messageId": "<messageId>", "conversationId": "<conversationId>" } }`.

> I due percorsi template hanno **shape diverso**: annidato in `template.elements[]` per l'invio in-thread, flat (`templateName`/`templateLanguage`/`templateParams`) per l'apertura di un thread nuovo.

Altre capacità dell'endpoint inbox (stesso path `.../messages`): allegati, voice note (`voiceNote: true` su audio `.ogg` OPUS), `replyTo` (quota un `platformMessageId`), messaggi interattivi (`interactive`/`buttons`), `location`/`contacts`. Reazioni via `POST /v1/inbox/.../messages/add-message-reaction`. Cancellazione outgoing: `DELETE /v1/inbox/conversations/<conversationId>/messages/<messageId>`.

### 4.3 Broadcast (invio massivo a template)

Flusso in tre step:

1. `POST /v1/broadcasts` con `{ profileId, accountId, platform: "whatsapp", name, template: { name, language, components } }`.
2. `POST /v1/broadcasts/<broadcastId>/recipients` con `{ phones: [...] }` (E.164), oppure `{ contactIds: [...] }`, oppure `{ useSegment: true }`.
3. `POST /v1/broadcasts/<broadcastId>/send` (immediato) oppure `POST /v1/broadcasts/<broadcastId>/schedule` con `{ scheduledAt: <ISO8601> }`.

Variabili per-destinatario via `template.variableMapping`, es. `{ "1": { "field": "name" }, "2": { "field": "custom", "customValue": "..." } }`. Il numero di entry deve combaciare con i segnaposto del body.

### 4.4 Limiti media

| Tipo | Formati | Max |
|---|---|---|
| Immagini | JPEG, PNG | 5 MB |
| Video | MP4, 3GPP (H.264 + AAC) | 16 MB |
| Documenti | PDF, DOC(X), XLS(X), PPT(X), TXT | 100 MB |
| Audio | MP3, OGG (opus), AMR, AAC | 16 MB |

Gli URL media devono essere pubblici, senza auth, con `Content-Type` corretto e senza redirect verso HTML. Google Drive, Dropbox, OneDrive/SharePoint e iCloud **non funzionano** (restituiscono HTML, non i byte).

---

## 5. Template

| Metodo e path | Scopo |
|---|---|
| `GET /v1/whatsapp/templates?accountId=<accountId>` | Elenca i template. Risposta `{ templates: [...] }`. |
| `POST /v1/whatsapp/templates` | Crea un template. Risposta `{ template: {...} }`. |
| `DELETE /v1/whatsapp/templates/<templateName>?accountId=<accountId>` | Elimina un template. |

Body di creazione:

```json
{
  "accountId": "<accountId>",
  "name": "nome_template",
  "category": "UTILITY",
  "language": "it",
  "components": [ { "type": "body", "text": "Ciao {{1}}, ..." } ]
}
```

Shape `ZernioTemplate`:

```json
{
  "id": "<templateId>",
  "name": "nome_template",
  "status": "APPROVED",
  "category": "UTILITY",
  "language": "it",
  "components": [ { "type": "BODY", "text": "Ciao {{1}}, ..." } ]
}
```

- `status` ∈ `APPROVED | PENDING | REJECTED`.
- `category` ∈ `AUTHENTICATION | MARKETING | UTILITY`.
- Solo segnaposto numerati (`{{1}}`, `{{2}}`), non nominali. Revisione Meta fino a 24h.
- **In creazione, `type` deve essere `"body"` minuscolo.** La doc mostra `"BODY"` ma l'API reale rifiuta il maiuscolo con `400 {"error":"Invalid input"}`. In lettura, la risposta può riportare `"BODY"` maiuscolo.

---

## 6. Webhook

### 6.1 Meccanica generale

- **Delivery**: `POST` al tuo endpoint per ogni evento sottoscritto. Devi rispondere `2xx` entro **5 secondi**.
- **Retry**: fino a 7 tentativi per evento, backoff esponenziale (fino a un cap di 24h). Dopo il 7° fallimento l'evento va in dead-letter queue.
- **Auto-disable**: il webhook viene disabilitato dopo **10 consegne fallite consecutive** (`failureCount` si azzera a ogni consegna riuscita).
- **Idempotenza**: consegna **at-least-once**. Usa `payload.id` (o l'header `X-Zernio-Event-Id`, alias legacy `X-Late-Event-Id`) come chiave di dedup.
- **Firma**: header `X-Zernio-Signature` (alias legacy `X-Late-Signature`) = HMAC-SHA256 hex del **raw body**, chiave = webhook secret. Verifica sempre prima di processare.

### 6.2 Gestione dei webhook

| Metodo e path | Scopo |
|---|---|
| `GET /v1/webhooks/settings` | Elenca i webhook configurati (max 10). |
| `POST /v1/webhooks/settings` | Crea un webhook. |
| `PUT /v1/webhooks/settings` | Aggiorna un webhook (`_id` obbligatorio, altri campi opzionali). |
| `DELETE /v1/webhooks/settings?id=<webhookId>` | Elimina un webhook. |
| `GET /v1/webhooks/logs` | Log delle consegne (retention 30 giorni). |

Body di `POST /v1/webhooks/settings`:

| Campo | Obbligatorio | Note |
|---|---|---|
| `name` | Sì | 1-50 caratteri. |
| `url` | Sì | URL valido dell'endpoint. |
| `events` | Sì | Almeno un evento. |
| `secret` | Consigliato | Chiave HMAC-SHA256 per la firma. |
| `isActive` | No | Default `true`. |
| `customHeaders` | No | Header extra nelle consegne. |

Esempio:

```bash
curl -X POST https://zernio.com/api/v1/webhooks/settings \
  -H "Authorization: Bearer $ZERNIO_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "whatsapp-inbox",
    "url": "https://tuo-dominio.example.com/webhooks/zernio",
    "secret": "<ZERNIO_WEBHOOK_SECRET>",
    "events": ["message.received", "message.delivered", "message.read", "message.failed"]
  }'
```

### 6.3 Eventi rilevanti per WhatsApp

| Evento | Quando | Note payload |
|---|---|---|
| `message.received` | Nuovo messaggio in arrivo | `message.conversationId`, `message.platform`, `message.platformMessageId`, `message.text`, `message.attachments[]`, `message.sender`, `message.sentAt`. |
| `message.sent` | Messaggio in uscita inviato dall'inbox | |
| `message.delivered` / `message.read` | Stato di consegna/lettura di un outgoing | Correlazione via `message.platformMessageId`. |
| `message.failed` | Invio outgoing fallito | Oggetto `error: { code, title, message }` (es. `code: "131026"`). |
| `conversation.started` | Prima comparsa di una conversazione | Include `contactId` risolto. |
| `reaction.received` | Reazione emoji aggiunta/rimossa | `reaction.emoji` vuoto sulla rimozione. |
| `call.received` / `call.ended` / `call.failed` | Eventi di WhatsApp Calling | `durationSeconds`, `billing`, `recordingUrl` su `call.ended`. |
| `whatsapp.number.*` | Ciclo di vita del numero (`activated`, `declined`, `suspended`, `released`, ...) | Include `reason` dove applicabile. |

Shape degli oggetti chiave in un evento `message.*`:

```json
{
  "id": "<eventId>",
  "event": "message.received",
  "message": {
    "id": "<messageId>",
    "conversationId": "<conversationId>",
    "platform": "whatsapp",
    "platformMessageId": "<platformMessageId>",
    "direction": "incoming",
    "text": "Testo del messaggio",
    "attachments": [ { "type": "image", "url": "https://...", "payload": {} } ],
    "sender": {
      "id": "<senderId>",
      "contactId": "<contactId>",
      "name": "Nome Mittente",
      "phoneNumber": "+39...",
      "businessScopedUserId": "<bsuid>"
    },
    "sentAt": "2026-01-01T00:00:00.000Z"
  },
  "account": {
    "accountId": "<accountId>",
    "profileId": "<profileId>",
    "platform": "whatsapp"
  },
  "error": { "code": "131026", "title": "...", "message": "..." },
  "timestamp": "2026-01-01T00:00:00.000Z"
}
```

Note sul mittente (`message.sender`):

- `phoneNumber` è in E.164 ma può essere `null` per utenti che adottano uno username WhatsApp (rollout BSUID). Usa `businessScopedUserId` come identity anchor primario, con fallback su `phoneNumber` e poi `id`.
- `contactId` è valorizzato se esiste già un contatto lato Zernio.
- Lo stesso endpoint riceve anche eventi di altri canali: **filtra per `message.platform === "whatsapp"`**.

### 6.4 Verifica della firma

```ts
import crypto from 'node:crypto'

function verify(rawBody: string, headers: Record<string, string | string[] | undefined>): boolean {
  const secret = process.env.ZERNIO_WEBHOOK_SECRET
  if (!secret) return process.env.NODE_ENV !== 'production' // fail-closed in produzione

  const header = headers['x-zernio-signature'] ?? headers['x-late-signature']
  const signature = Array.isArray(header) ? header[0] : header
  if (!signature) return false

  const computed = crypto.createHmac('sha256', secret).update(rawBody).digest('hex')
  const a = Buffer.from(signature)
  const b = Buffer.from(computed)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}
```

Punti critici: HMAC sul **raw body** (non su `JSON.stringify` del parsato), confronto a **tempo costante**, accetta entrambi gli alias di header, **fail-closed** in produzione se il secret manca.

### 6.5 Log delle consegne

```
GET /v1/webhooks/logs?event=<evento>&status=<success|failed>&webhookId=<id>&limit=<n>&skip=<n>
```

Retention 30 giorni. Ogni `WebhookLog` include `event`, `status`, `statusCode`, `requestPayload` (il JSON esatto consegnato), `responseBody`, `errorMessage`, `attemptNumber`, `responseTime`, `createdAt`. È il modo più affidabile per ispezionare lo shape reale di un evento.

---

## 7. Pricing

**Lato Zernio.** Le feature WhatsApp (inbox, template, broadcast) sono incluse nel piano **Usage**. Voci a consumo:

- **Numero dedicato**: da $2/mese per numero attivo (fatturato per giorno attivo), variabile per paese.
- **Calling**: inbound gratis; outbound fatturato solo come connessione carrier a costo (zero markup), più un eventuale sovrapprezzo per la registrazione.

**Lato Meta** (fatturato **direttamente sulla WABA**, non tramite Zernio):

- Per **messaggio template consegnato** (tariffa in base a categoria e paese del destinatario).
- Per **minuto di chiamata outbound**.
- I messaggi non-template dentro la finestra di 24h sono gratuiti.
- Serve un metodo di pagamento attivo su Meta Business, altrimenti Meta blocca la consegna dei template esaurito il tier gratuito.

---

## 8. Rate limit

Limiti per API key, in base al numero di account social collegati:

| Account connessi | Richieste/minuto |
|---|---|
| 0-2 (free tier) | 60 |
| 3-2.000 | 600 |
| 2.001+ | 1.200 |

Header di risposta: `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`. Su `429`, attendi il valore di `Retry-After` (secondi oppure HTTP-date) prima di ritentare.

Altri limiti WhatsApp: niente free-form fuori dalla finestra 24h, invio solo a numeri con WhatsApp Business, max 250 contatti unici/giorno su account nuovo (sale con uso e qualità), nessuna schedulazione di singoli messaggi (solo broadcast), nessuna analytics per-messaggio (solo stati sent/delivered/read).

---

## 9. Errori Meta comuni

Gli errori di invio provengono da Meta e arrivano sia come oggetto `error` sul webhook `message.failed`, sia nel body dell'eccezione di invio.

| Codice | Causa | Fix |
|---|---|---|
| `131047` / `470` | Finestra 24h scaduta (re-engagement) | Inviare un template approvato. |
| `132000` | Numero di parametri del template errato | Allineare i valori ai segnaposto `{{1}}`, `{{2}}`. |
| `132001` | Template non trovato (nome o lingua) | Verificare nome esatto e codice lingua (`it`, non `it_IT`). |
| `132005` / `132012` | Valore template troppo lungo o formato errato | Correggere i valori passati. |
| `131026` | Numero non valido o non su WhatsApp | Usare E.164; verificare che sia un contatto WhatsApp. |
| `131048` / `130429` | Rate limit / throughput | Ridurre la frequenza, attendere il reset. |
| `131052` | Download media fallito | URL media pubblico, senza auth, con `Content-Type` corretto. |
| `131042` | Problema di credito/configurazione sulla WABA | Verificare metodo di pagamento e stato dell'account su Meta Business. |

Strategia consigliata: riconoscere con alta confidenza i pochi errori ricorrenti (finestra 24h, template, numero non valido, rate limit) e, per il resto, mostrare il testo reale di Meta invece di indovinare una causa.

---

## Vedi anche

- [`ZERNIO.md`](./ZERNIO.md) · guida di integrazione end-to-end (setup account, env, webhook, testing).
- [docs.zernio.com](https://docs.zernio.com) · documentazione ufficiale Zernio.
