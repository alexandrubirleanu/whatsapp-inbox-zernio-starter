# Zernio API Reference (WhatsApp)

Reference sintetica degli endpoint Zernio rilevanti per una app di messaggistica WhatsApp: autenticazione, numeri/WABA, invio messaggi, template, webhook e pricing. È una versione ripulita e riorganizzata, focalizzata sul solo canale WhatsApp. Per la guida di integrazione passo-passo vedi [`ZERNIO.md`](./ZERNIO.md).

- **Base URL**: `https://api.zernio.com/v2` (API v2). La v1 (`https://zernio.com/api/v1`) funziona fino al **2027-03-07**; le novità sono solo in v2. In questa reference **l'unica parte ancora su v1 è l'invio di template WhatsApp** (§4.2): in v2 il campo `template` di `POST /messages` è un oggetto libero senza forma documentata (*v2 template shape undocumented as of 2026-12-09*).
- **Convenzioni v2**: l'id di una risorsa è `id` (non `_id`); liste con `limit` + `cursor`, risposta `{ data: [...], pagination: { nextCursor, hasMore } }` (si pagina finché `hasMore` è false, rimandando `nextCursor` invariato con la stessa query; `page`/`offset`/`skip` sono rifiutati); i campi sconosciuti in body/query sono rifiutati con `400 unknown_field`; errori `{ error: { code, message, retryable, requestId } }` (si ragiona su `error.code`, si ritenta solo se `retryable`); le scritture richiedono l'header `idempotency-key` (chiave nuova per richiesta nuova, stessa chiave sui retry); lavori lunghi possono rispondere `202` con un job da seguire con `GET /jobs/{jobId}`.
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
| `GET /phone-numbers` | Elenca i numeri acquistati/portati su Zernio (`data`, paginato) e l'eventuale `sandbox` (in ogni pagina). |
| `GET /accounts?platform=whatsapp` | Account WhatsApp, inclusi quelli collegati a mano via Embedded Signup (in v1 erano `connected` in `/whatsapp/phone-numbers`). `username` = numero. |
| `GET /phone-numbers/countries` | Paesi disponibili, prezzo mensile in cent, `needsKyc`, disponibilità calling. |
| `POST /phone-numbers` (header `idempotency-key`) | Acquista un numero: `{ profileId, country }`. |
| `GET /channels/whatsapp/<accountId>` | Snapshot live da Meta: quality rating, messaging tier, throughput, badge business. |

Shape della risposta di `GET /phone-numbers`:

```json
{
  "data": [
    {
      "id": "<phoneNumberId>",
      "phoneNumber": "+1...",
      "country": "US",
      "status": "active",
      "monthlyCents": 200,
      "profileId": "<profileId>",
      "whatsAppAccountId": "<accountId>",
      "provisionedAt": "...",
      "createdAt": "..."
    }
  ],
  "pagination": { "nextCursor": null, "hasMore": false },
  "sandbox": { "phoneNumber": "+1...", "accountId": "<sandboxAccountId>", "template": { "name": "sandbox_start", "language": "en" } }
}
```

> Per i numeri acquistati su Zernio, l'`accountId` da usare nelle chiamate è **`whatsAppAccountId`** (`id` è il documento del numero, usato negli endpoint `/phone-numbers/{phoneNumberId}/...`). Per i numeri collegati a mano, l'`accountId` è l'`id` dell'account in `GET /accounts?platform=whatsapp`. I numeri rilasciati sono esclusi (a meno di `status=released`).

### 3.2 Connessione di una WABA

Tre modalità:

1. **Redirect flow (consigliato)**: il flusso di connessione v2 passa da `POST /connections` (`createConnection`) e `GET /connections/whatsapp/sdk-config` (v1: `GET /v1/connect/whatsapp?profileId=<profileId>&redirect_url=...` restituiva un `authUrl`); i dettagli dei campi sono nello spec v2.
2. **Headless credentials (no browser)**: `POST /connections` (v1: `POST /v1/connect/whatsapp/credentials`; i campi della variante WhatsApp sono nello spec v2, non indovinarli). Richiede un System User Meta con permessi `whatsapp_business_management` + `whatsapp_business_messaging`.
3. **Dashboard**: flusso guidato `Connections → Connect WhatsApp` (nuovo numero provisionato da Zernio, oppure numero esistente via Embedded Signup Meta).

### 3.3 KYC (paesi regolamentati)

I numeri non-instant richiedono un KYC one-time. Flusso essenziale:

| Metodo e path | Scopo |
|---|---|
| `GET /phone-numbers/availability?country=XX` | Ritorna `addressConstraint` (`geo` / `country` / `none`). |
| `GET /phone-numbers/kyc-form?country=XX&profileId=<profileId>` | Campi esatti richiesti (testo, indirizzo, documenti). |
| `POST /phone-numbers/kyc-submissions` | Invia i valori: `{ profileId, country, values, documents, address }`. |
| `POST /phone-numbers/kyc-links` | Genera un hosted KYC link white-label (single-use, 7 giorni). |

I documenti ID spesso vanno caricati con **fronte e retro in un unico file**. Zernio non storicizza la PII: la inoltra in-request al provider dei numeri.

### 3.4 Sandbox

Numero WhatsApp condiviso per test senza acquisto. Presente nel campo `sandbox` di `GET /phone-numbers`.

| Metodo e path | Scopo |
|---|---|
| `POST /channels/whatsapp/sandbox/sessions` | Attiva una sessione: `{ phone }` invia il template `sandbox_start`. |
| `DELETE /channels/whatsapp/sandbox/sessions/<sessionId>` | Chiude la sessione (per cambiare telefono). |

Limiti: 1 sessione attiva per utente, 50 messaggi / 5 destinatari distinti per 24h, gratis. Unico template ammesso: `sandbox_start`.

---

## 4. Messaggi

### 4.1 Regola delle 24 ore

Messaggi free-form solo entro 24 ore dall'ultimo messaggio del cliente. Fuori da quella finestra serve un **template approvato da Meta**. I template utility inviati dentro la finestra di customer service sono gratuiti.

### 4.2 Inbox: invio 1:1

**Testo libero dentro un thread esistente** (v2):

```
POST /messages        (header idempotency-key obbligatorio)
```
```json
{ "conversationId": "<conversationId>", "message": "Testo del messaggio" }
```

(`accountId` si passa solo insieme a `to`/`toUsername` per *aprire* una conversazione: un numero senza conversazione richiede `template` o `category`, altrimenti `400 template_required`; un contatto fuori dalla finestra 24h richiede un template approvato.)

**Template dentro un thread esistente** (riapre la finestra 24h). **Resta su API v1** (*v2 template shape undocumented as of 2026-12-09*):

```
POST https://zernio.com/api/v1/inbox/conversations/<conversationId>/messages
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

**Apertura di una conversazione nuova con un template** (anch'essa **su API v1**; in v2 è `POST /messages` con `accountId`, `to` e `template`, forma non documentata):

```
POST https://zernio.com/api/v1/inbox/conversations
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

- Testo libero (v2): `{ "conversationId": "<conversationId>", "messageId": "<messageId>" }`.
- Template in-thread (v1): `{ "success": true, "data": { "messageId": "<messageId>" } }`.
- Apertura conversazione (v1): `{ "success": true, "data": { "messageId": "<messageId>", "conversationId": "<conversationId>" } }`.

> I due percorsi template hanno **shape diverso**: annidato in `template.elements[]` per l'invio in-thread, flat (`templateName`/`templateLanguage`/`templateParams`) per l'apertura di un thread nuovo.

Altre capacità di `POST /messages` (v2): allegati, voice note (`voiceNote: true` su audio `.ogg` OPUS), `replyTo` (quota un `platformMessageId`), messaggi interattivi (`interactive`/`buttons`), `location`/`contacts`. Reazioni via `POST /conversations/<conversationId>/messages/<messageId>/reactions`. Cancellazione outgoing: `DELETE /conversations/<conversationId>/messages/<messageId>`.

### 4.3 Broadcast (invio massivo a template)

Flusso in tre step:

1. `POST /broadcasts` con `{ profileId, accountId, platform: "whatsapp", name, template: { name, language, components } }`.
2. `POST /broadcasts/<broadcastId>/recipients` con `{ phones: [...] }` (E.164) oppure `{ contactIds: [...] }` (altri campi danno 400 `unknown_field`). Per un segmento o liste lunghe: `POST /broadcasts/<broadcastId>/recipient-imports` con `{ useSegment: true }` (o `phones`/`contactIds`) e header `idempotency-key`; risponde 202 con un job da seguire con `GET /jobs/{jobId}`.
3. `POST /broadcasts/<broadcastId>/send` (immediato) oppure `POST /broadcasts/<broadcastId>/schedule` con `{ scheduledAt: <ISO8601> }`.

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
| `GET /channels/whatsapp/<accountId>/templates` | Elenca i template (una voce per nome **e lingua**), paginato: `{ data, pagination }`. Filtri `name`, `status`, `language`. |
| `POST /channels/whatsapp/<accountId>/templates` (header `idempotency-key`) | Crea un template (invia a Meta per revisione, oppure importa dalla libreria). Risposta: il template stesso. |
| `DELETE /channels/whatsapp/<accountId>/templates/<templateId>` | Elimina **una variante di lingua** per `id`. Per tutte le lingue di un nome: elenca con `?name=` e cancella ogni `id`. Meta blocca il riuso del nome per 30 giorni. |

Body di creazione (`accountId` è nel path, **non** nel body: i campi sconosciuti sono rifiutati con `400 unknown_field`):

```json
{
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
- **In creazione, `type` deve essere `"body"` minuscolo** (costante nello spec v2; la v1 rifiutava il maiuscolo con `400 {"error":"Invalid input"}`). In lettura, la risposta può riportare `"BODY"` maiuscolo.

---

## 6. Webhook

### 6.1 Meccanica generale

- **Delivery**: `POST` al tuo endpoint per ogni evento sottoscritto. Devi rispondere `2xx` entro **5 secondi**.
- **Retry**: fino a 7 tentativi per evento, backoff esponenziale (fino a un cap di 24h). Dopo il 7° fallimento l'evento va in dead-letter queue.
- **Auto-disable**: il webhook viene disabilitato con **20 consegne fallite consecutive** e nessuna riuscita da 3 giorni, oppure se in errore da 3 giorni (riattivalo con `PATCH /webhooks/{webhookId}` e `isActive: true`).
- **Idempotenza**: consegna **at-least-once**. Usa `payload.id` (o l'header `X-Zernio-Event-Id`, alias legacy `X-Late-Event-Id`; sui webhook v2 l'header `webhook-id`) come chiave di dedup.
- **Firma**: webhook v1: header `X-Zernio-Signature` (alias legacy `X-Late-Signature`) = HMAC-SHA256 hex del **raw body**, chiave = webhook secret. Webhook creati con la API v2: **Standard Webhooks**: header `webhook-id`, `webhook-timestamp`, `webhook-signature` (`v1,<base64>`), firma = HMAC-SHA256 base64 di `<id>.<timestamp>.<raw body>` con chiave = secret `whsec_...` decodificato da base64. Verifica sempre prima di processare.

### 6.2 Gestione dei webhook

| Metodo e path | Scopo |
|---|---|
| `GET /webhooks` | Elenca i webhook configurati (max 50 per team, paginato). |
| `POST /webhooks` | Crea un webhook (header `idempotency-key` obbligatorio; la risposta contiene il `secret` generato da Zernio). |
| `PATCH /webhooks/<webhookId>` | Aggiorna i campi inviati (il secret non si cambia). |
| `DELETE /webhooks/<webhookId>` | Elimina un webhook. |
| `GET /webhooks/<webhookId>/credentials` | Rilegge secret e header personalizzati (solo owner/admin). |
| `GET /webhooks/<webhookId>/deliveries` | Consegne del webhook (v1: `GET /v1/webhooks/logs`, retention 30 giorni). |

Body di `POST /webhooks` (campi sconosciuti rifiutati con `400 unknown_field`: **`secret` non è più accettato**, lo genera Zernio):

| Campo | Obbligatorio | Note |
|---|---|---|
| `name` | Sì | 1-50 caratteri. |
| `url` | Sì | URL valido dell'endpoint. |
| `events` | Sì | Almeno un evento. |
| `isActive` | No | Default `true`. |
| `customHeaders` | No | Header extra nelle consegne. |
| `profileIds` / `accountIds` | No | Solo gli eventi di quei profili/account (max 50 ciascuno). |
| `disabledResourceGroups` | No | Gruppi di eventi da non consegnare. |

La risposta (201) include `id`, `payloadVersion`, `hasSecret` e il `secret` (`whsec_...`, restituito qui; rileggibile da owner/admin con `GET /webhooks/<webhookId>/credentials`).

Esempio:

```bash
curl -X POST https://api.zernio.com/v2/webhooks \
  -H "Authorization: Bearer $ZERNIO_API_KEY" \
  -H "Content-Type: application/json" \
  -H "idempotency-key: $(uuidgen)" \
  -d '{
    "name": "whatsapp-inbox",
    "url": "https://tuo-dominio.example.com/webhooks/zernio",
    "events": ["message.received", "message.delivered", "message.read", "message.failed"]
  }'
```

> **Webhook v1 vs v2.** Un webhook creato con la API v2 ha `payloadVersion: 2`: envelope `{ id, type, apiVersion: 2, createdAt, data: { object }, dataTruncated? }` e firma **Standard Webhooks**. Per `message.received/sent/delivered/read/failed` `data.object` è un Message v2 (`id`, `conversationId`, `accountId`, `platform`, `direction`, `message`, `senderId`, `senderName`, `senderPhoneNumber`, `attachments`, `deliveryError`). I webhook già registrati restano `payloadVersion: 1` (payload e firma v1). La tabella sotto descrive il payload **v1**; l'app normalizza entrambi (`server/zernio/webhookPayload.ts`).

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
| `whatsapp.account.*` | Stato dell'account WhatsApp (`status_updated`, `quality_updated`, `alert_received`, `name_status_updated`) | Eventi v2 documentati nello spec. |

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

Questo è lo schema dei webhook v1. Per i webhook creati con la API v2 `server/zernio/verifyWebhook.ts` verifica anche Standard Webhooks (vedi §6.1).

Punti critici: HMAC sul **raw body** (non su `JSON.stringify` del parsato), confronto a **tempo costante**, accetta entrambi gli alias di header, **fail-closed** in produzione se il secret manca.

### 6.5 Log delle consegne

```
GET /webhooks/<webhookId>/deliveries?event=<evento>&status=<success|failed>&limit=<n>&cursor=<nextCursor>
```

Paginato a cursore (v2: `GET /webhooks/{webhookId}/deliveries`, sostituisce `GET /v1/webhooks/logs`). Ogni voce include `id`, `eventId`, `event`, `status`, `statusCode`, `url`, `errorMessage`, `attemptNumber`, `responseTimeMs`, `createdAt`; `payload` (il JSON consegnato) e `responseBody` solo con `include=payload`. È il modo più affidabile per ispezionare lo shape reale di un evento.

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
