# Integrazione Zernio (WhatsApp Business API)

Guida end-to-end per collegare questa app a **Zernio** ([zernio.com](https://zernio.com), docs [docs.zernio.com](https://docs.zernio.com)) usando il **tuo** account Zernio, da zero.

L'app è una "inbox WhatsApp unificata": Zernio fa da layer verso la WhatsApp Business API di Meta, l'app fornisce l'interfaccia (inbox, conversazioni, assegnazione ai membri del team). Al termine di questa guida avrai: un account Zernio con una API key, un numero WhatsApp collegato, il webhook registrato e le variabili d'ambiente configurate, così che i messaggi in arrivo compaiano nell'inbox e le risposte partano davvero.

Per la reference completa degli endpoint WhatsApp vedi [`zernio-api-reference.md`](./zernio-api-reference.md).

> **API v2.** Lo starter usa l'API **Zernio v2** (`https://api.zernio.com/v2`): stessa API key, stesso header `Authorization: Bearer`. L'API v1 (`https://zernio.com/api/v1`) resta attiva fino al **2027-03-07**; le novità arrivano solo in v2. **Resta su v1 solo l'invio di template WhatsApp** (§5.3 e §5.4), perché in v2 il campo `template` di `POST /messages` è un oggetto libero senza forma documentata (*v2 template shape undocumented as of 2026-12-09*). Differenze v2 che contano: l'id di una risorsa è `id` (non `_id`); le liste usano `limit` + `cursor` e rispondono `{ data, pagination: { nextCursor, hasMore } }`; i campi sconosciuti sono rifiutati con `400 unknown_field`; gli errori sono `{ error: { code, message, retryable, requestId } }`; le scritture richiedono l'header `idempotency-key` (chiave nuova per richiesta nuova, stessa chiave sui retry).

---

## Indice

1. [Cos'è Zernio](#1-cosè-zernio)
2. [Setup account passo-passo](#2-setup-account-passo-passo)
3. [Variabili d'ambiente](#3-variabili-dambiente)
4. [Registrare il webhook](#4-registrare-il-webhook)
5. [Endpoint usati dall'app](#5-endpoint-usati-dallapp)
6. [Concetti WhatsApp critici](#6-concetti-whatsapp-critici)
7. [Gotcha reali verificati sul campo](#7-gotcha-reali-verificati-sul-campo)
8. [Testing](#8-testing)

---

## 1. Cos'è Zernio

Zernio è un **layer di API di messaggistica** sopra la WhatsApp Cloud API di Meta (oltre a Instagram, Facebook, Telegram, LinkedIn e altri canali). Per WhatsApp gestisce l'onboarding della WhatsApp Business Account (WABA), il provisioning e la verifica dei numeri, l'invio di messaggi e template, un'inbox di conversazioni 1:1 e i webhook degli eventi.

Due cose da tenere a mente su cosa Zernio **non** è:

- **Non ha una inbox né un CRM propri.** Zernio espone conversazioni e contatti base (nome, tag, opt-in) via API, ma tutta la UI (elenco conversazioni, thread, assegnazione a operatori, pipeline) la fornisce **questa app**. Zernio è il motore di invio/ricezione, non il prodotto finito.
- **Il pricing WhatsApp è pass-through Meta.** Zernio fattura il numero dedicato (da $2/mese, varia per paese) e l'eventuale calling; Meta fattura i messaggi template consegnati e i minuti di chiamata **direttamente sulla tua WABA**. I messaggi non-template dentro la finestra di 24 ore sono gratis. Serve un metodo di pagamento attivo su Meta Business, altrimenti Meta blocca la consegna dei template una volta esaurito il tier gratuito.

---

## 2. Setup account passo-passo

### 2.1 Crea l'account Zernio

Registrati su [zernio.com](https://zernio.com). Il piano che abilita tutte le feature WhatsApp (inbox, template, broadcast) è il piano **Usage** (billing a consumo, senza limiti di post/profilo).

### 2.2 Ottieni la API key

La API key è un Bearer token con prefisso `sk_` (formato: `sk_` + 64 caratteri hex).

1. Vai su [zernio.com/dashboard/api-keys](https://zernio.com/dashboard/api-keys) (in dashboard: **Settings → API Keys → Create API Key**).
2. Crea una chiave con permessi **read-write** (serve sia a leggere i numeri sia a inviare messaggi).
3. Copiala subito: viene mostrata **solo alla creazione** (Zernio ne conserva solo l'hash SHA-256).

Questa chiave va nella env var `ZERNIO_API_KEY` (vedi [§3](#3-variabili-dambiente)).

### 2.3 Collega o compra un numero WhatsApp

Un numero WhatsApp collegato a Zernio è, nel modello dati, un **Account** (una WABA/numero). Hai due strade:

**A. Numero Zernio-provisioned (Zernio compra e verifica il numero per te).**
Dalla dashboard: **Connections → Connect WhatsApp → nuovo numero →** scegli il paese. I paesi "instant" (USA, Canada, Irlanda, Israele, Paesi Bassi, ecc.) si attivano in circa 30 secondi; gli altri richiedono un KYC one-time e si attivano in 1-3 giorni lavorativi. Prezzo indicativo: da $2/mese (Italia, USA, ecc.), più alto per alcuni paesi.

**B. Numero esistente via Embedded Signup (bring-your-own-number).**
Dalla dashboard: **Connections → Connect WhatsApp → numero esistente**, che apre l'**Embedded Signup di Meta**. Colleghi una WABA che possiedi già. In alternativa, headless (senza browser), via `POST /v2/connections` (`createConnection`, vedi lo spec; v1: `POST /v1/connect/whatsapp/credentials`) con un System User token di Meta (permessi `whatsapp_business_management` + `whatsapp_business_messaging`).

> Puoi anche partire dalla **sandbox** condivisa di Zernio per testare senza comprare un numero. Vedi [§8 Testing](#8-testing).

### 2.4 Concetto di `accountId` / `profileId`

Sono i due identificativi che userai in quasi ogni chiamata:

- **Profile** (`profileId`): un contenitore che raggruppa più account social (es. un "brand" o "progetto").
- **Account** (`accountId`): un singolo canale connesso. **Un numero WhatsApp è un Account.** È il parametro più usato: quando invii un messaggio, `accountId` identifica **da quale numero** parte.

Quando arriva un webhook, l'oggetto `account` contiene **entrambi** (`account.accountId` e `account.profileId`). Il valore che ri-passi nel body quando rispondi è `accountId`. Salva l'`accountId` del tuo numero collegato: lo troverai anche via `GET /v2/phone-numbers` e `GET /v2/accounts?platform=whatsapp` (vedi [§5.1](#51-elenco-dei-numeri-collegabili)).

---

## 3. Variabili d'ambiente

L'app usa **esattamente** questi nomi. Base URL delle chiamate API: `https://api.zernio.com/v2` (solo l'invio di template usa ancora `https://zernio.com/api/v1`, vedi sopra).

| Variabile | Obbligatoria | Descrizione |
|---|---|---|
| `ZERNIO_API_KEY` | Sì | Bearer token Zernio (`sk_...`). Inviato in ogni richiesta come header `Authorization: Bearer <key>`. |
| `ZERNIO_WEBHOOK_SECRET` | Consigliata (obbligatoria in produzione) | Secret del webhook. Serve a verificare la firma degli eventi in arrivo. Deve essere **identico** al secret del webhook su Zernio ([§4](#4-registrare-il-webhook)). Con la API v2 il secret lo **genera Zernio** (`whsec_...`) e lo restituisce alla creazione. |

```bash
# .env
ZERNIO_API_KEY=sk_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
ZERNIO_WEBHOOK_SECRET=whsec_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
```

> **Fail-closed in produzione.** Se `ZERNIO_WEBHOOK_SECRET` manca con `NODE_ENV=production`, l'app **rifiuta** ogni webhook (per non processare mai payload non autenticati). In sviluppo locale, se manca, la verifica firma viene saltata con un warning, così puoi lavorare senza il secret configurato.

---

## 4. Registrare il webhook

L'app espone l'endpoint **`POST /webhooks/zernio`**. Devi dire a Zernio di consegnare gli eventi WhatsApp a quell'URL.

### 4.1 Eventi da sottoscrivere

Come minimo l'app processa questi quattro eventi:

- `message.received` (nuovo messaggio in arrivo)
- `message.delivered` (messaggio in uscita consegnato)
- `message.read` (messaggio in uscita letto)
- `message.failed` (invio in uscita fallito)

### 4.2 Registrazione via API

Registra il webhook con `POST /v2/webhooks` (`createWebhook`). Richiede l'header `idempotency-key` (una chiave nuova per ogni nuova registrazione). La risposta contiene il campo `secret` (`whsec_...`), **generato da Zernio**: copialo in `ZERNIO_WEBHOOK_SECRET`. Non puoi più scegliere il tuo secret, e `secret` non è più un campo del body (sarebbe rifiutato con `unknown_field`). L'owner/admin può rileggerlo con `GET /v2/webhooks/{webhookId}/credentials`.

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

`npm run register-webhook` fa esattamente questo (stampa il secret una sola volta alla creazione; per rileggerlo: `GET /v2/webhooks/{id}/credentials`, solo owner/admin).

Campi del body:

| Campo | Obbligatorio | Note |
|---|---|---|
| `name` | Sì | Nome identificativo (1-50 caratteri). |
| `url` | Sì | URL pubblico del tuo endpoint. Deve terminare con `/webhooks/zernio`. |
| `events` | Sì | Almeno un evento. |
| `isActive` | No | Default `true`. |
| `customHeaders` | No | Header extra da includere nelle consegne. |
| `profileIds` / `accountIds` | No | Consegna solo gli eventi di quei profili/account (max 50). |

> **Webhook v1 vs v2.** Un webhook creato con la API v2 ha `payloadVersion: 2`: envelope `{ id, type, apiVersion: 2, createdAt, data: { object, metadata?, legId? }, dataTruncated? }` e firma **Standard Webhooks** (`webhook-id`, `webhook-timestamp`, `webhook-signature`). Per `message.*`, `data.object` è un oggetto Message v2 (`id`, `conversationId`, `accountId`, `platform`, `direction`, `message`, `senderId`, `senderName`, `senderPhoneNumber`, `attachments`, `deliveryError`, ...). I webhook già registrati (`payloadVersion: 1`) mantengono payload e firma v1. Il ricevitore di questa app li gestisce entrambi: `server/zernio/verifyWebhook.ts` sceglie la firma dagli header, `server/zernio/webhookPayload.ts` riporta i due formati a un'unica forma interna. Se `dataTruncated` è true l'evento contiene solo `id` e `type` e viene ignorato (il messaggio si recupera con `GET /v2/conversations/{conversationId}/messages`).

Puoi anche configurarlo dalla dashboard su [zernio.com/dashboard/webhooks](https://zernio.com/dashboard/webhooks) (URL, eventi, secret). Massimo 50 webhook per team.

> Zernio **disabilita automaticamente** un webhook quando ha 20 consegne fallite consecutive e nessuna consegna riuscita da 3 giorni, oppure è in errore da 3 giorni (riattivalo con `PATCH /v2/webhooks/{webhookId}` e `isActive: true`). Se l'inbox smette di ricevere eventi, controlla che il webhook sia ancora `isActive`.

### 4.3 Come l'app verifica la firma

L'app accetta **due** schemi, in base agli header della consegna. Webhook v1: header `X-Zernio-Signature` (alias legacy `X-Late-Signature`) = HMAC-SHA256 in hex del **raw body**, con chiave = `ZERNIO_WEBHOOK_SECRET`. Webhook creati con la API v2: **Standard Webhooks**, header `webhook-id`, `webhook-timestamp`, `webhook-signature` (`v1,<base64>`), firma = HMAC-SHA256 base64 di `<id>.<timestamp>.<raw body>` con chiave = secret `whsec_...` decodificato da base64; timestamp entro 5 minuti. L'app ricalcola sul body grezzo e confronta a tempo costante prima di processare l'evento. Dettagli e trappole in [§7.3](#73-verifica-firma-hmac-sul-raw-body).

---

## 5. Endpoint usati dall'app

Gli endpoint hanno base URL `https://api.zernio.com/v2` (tranne gli invii di template, §5.3 e §5.4, ancora su `https://zernio.com/api/v1`) e header `Authorization: Bearer $ZERNIO_API_KEY`. Di seguito il metodo, il path, il body/query e lo shape della risposta **come li chiama davvero l'app**.

### 5.1 Elenco dei numeri collegabili

Serve a scoprire l'`accountId` dei numeri disponibili (per collegarli a una persona/membro del team).

```
GET /v2/phone-numbers          (numeri acquistati/portati su Zernio, paginato a cursore, + sandbox)
GET /v2/accounts?platform=whatsapp   (account WhatsApp, anche quelli collegati a mano via Embedded Signup)
```

Risposta di `GET /v2/phone-numbers` (campi usati):

```json
{
  "data": [
    {
      "id": "<phoneNumberId>",
      "phoneNumber": "+15551234567",
      "status": "active",
      "country": "US",
      "profileId": "<profileId>",
      "whatsAppAccountId": "<accountId>",
      "monthlyCents": 200,
      "createdAt": "2026-01-01T00:00:00.000Z",
      "provisionedAt": "2026-01-01T00:00:00.000Z"
    }
  ],
  "pagination": { "nextCursor": null, "hasMore": false },
  "sandbox": { "phoneNumber": "+15550000000", "accountId": "<sandboxAccountId>", "template": { "name": "sandbox_start", "language": "en" } }
}
```

Note importanti:

- `data[]` = numeri **acquistati/portati su Zernio**. L'id account da usare come `accountId` è **`whatsAppAccountId`** (`id` è il documento del numero). I numeri rilasciati sono esclusi (a meno di `status=released`). `profileId` è una stringa.
- I numeri collegati via **Embedded Signup** non sono più in `/phone-numbers`: sono account WhatsApp (`GET /v2/accounts?platform=whatsapp`; `id` = `accountId`, `username` = numero in formato internazionale).
- `sandbox` = numero sandbox condiviso, oppure `null`. Compare in ogni pagina.
- `server/zernio/phoneNumbers.ts` unisce le due chiamate e mantiene la forma storica `{ numbers, connected, sandbox }` per la UI (`connected` = account WhatsApp non acquistati su Zernio).

### 5.2 Rispondere con testo libero dentro un thread aperto

Invia testo free-form **dentro una conversazione già esistente**. Richiede che la finestra di 24 ore sia aperta lato Meta (vedi [§6](#6-concetti-whatsapp-critici)).

```
POST /v2/messages        (header idempotency-key obbligatorio)
```

```json
{
  "conversationId": "<conversationId>",
  "message": "Ciao, come posso aiutarti?"
}
```

- `conversationId` va **nel body**. Lo ottieni da `message.conversationId` sul primo webhook `message.received` di quel contatto. `accountId` si passa solo insieme a `to` per *aprire* una conversazione: dentro una conversazione l'account si ricava dalla conversazione stessa.
- `idempotency-key`: chiave nuova per ogni invio, la stessa se ritenti lo stesso invio.

Risposta:

```json
{ "conversationId": "<conversationId>", "messageId": "<messageId>" }
```

### 5.3 Rispondere con un template dentro un thread (riaprire la finestra 24h)

> **Resta su API v1** (*v2 template shape undocumented as of 2026-12-09*): in v2 il campo `template` di `POST /v2/messages` è un oggetto libero senza forma documentata, quindi lo starter non lo indovina. v1 funziona fino al 2027-03-07; quando la forma v2 sarà documentata si passerà a `POST /v2/messages` con `conversationId` e `template`.

Stessa operazione di [§5.2](#52-rispondere-con-testo-libero-dentro-un-thread-aperto) in v1, ma con un oggetto `template` al posto di `message`. Serve quando la finestra di 24 ore è scaduta e vuoi riscrivere in un thread esistente.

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
          {
            "type": "body",
            "parameters": [
              { "type": "text", "text": "Mario" }
            ]
          }
        ]
      }
    ]
  }
}
```

- I `parameters` idratano i segnaposto numerati `{{1}}`, `{{2}}`, ... del body del template, nell'ordine.
- Se il template non ha variabili, ometti `components`.

Risposta (v1): `{ "success": true, "data": { "messageId": "<messageId>" } }`.

### 5.4 Aprire una conversazione nuova con un template

> **Resta su API v1** (*v2 template shape undocumented as of 2026-12-09*): in v2 l'equivalente è `POST /v2/messages` con `accountId`, `to` e `template`, ma la forma di `template` non è documentata.

Quando **non** esiste ancora un thread con quel contatto, l'unico modo per iniziare a scrivere è un template pre-approvato. Endpoint diverso dai precedenti:

```
POST https://zernio.com/api/v1/inbox/conversations
```

```json
{
  "accountId": "<accountId>",
  "participantId": "+393401234567",
  "templateName": "<templateName>",
  "templateLanguage": "it",
  "templateParams": ["Mario"]
}
```

- `participantId` = il **numero di telefono del destinatario** in formato E.164 (es. `+393401234567`). È così che questa app lo usa (`server/routes/api/conversations.ts` passa il numero del contatto normalizzato).
- `templateParams` è opzionale (l'array piatto dei valori per `{{1}}`, `{{2}}`, ...).
- Nota lo **shape diverso** rispetto a [§5.3](#53-rispondere-con-un-template-dentro-un-thread-riaprire-la-finestra-24h): qui `templateName`/`templateLanguage`/`templateParams` sono campi **flat** di primo livello, là erano annidati in `template.elements[]`. Sono due forme distinte a seconda che tu apra un thread nuovo o scriva in uno esistente.

Risposta (v1; include il nuovo `conversationId`, da salvare):

```json
{ "success": true, "data": { "messageId": "<messageId>", "conversationId": "<conversationId>" } }
```

### 5.5 Template: list / create / delete

**Elenco template di un numero:**

```
GET /v2/channels/whatsapp/<accountId>/templates?limit=100&cursor=<nextCursor>
```

Risposta: `{ "data": [ ZernioTemplate, ... ], "pagination": { "nextCursor": ..., "hasMore": ... } }`. Meta tiene **un template per nome e per lingua**: un template in tre lingue sono tre voci, ognuna con il proprio `id`. Filtri: `name` (esatto), `status`, `language`. Ogni `ZernioTemplate`:

```json
{
  "id": "<templateId>",
  "name": "benvenuto",
  "status": "APPROVED",
  "category": "UTILITY",
  "language": "it",
  "components": [ { "type": "BODY", "text": "Ciao {{1}}, benvenuto!" } ]
}
```

`status` ∈ `APPROVED | PENDING | REJECTED`. `category` ∈ `AUTHENTICATION | MARKETING | UTILITY`.

**Creazione template:**

```
POST /v2/channels/whatsapp/<accountId>/templates       (header idempotency-key obbligatorio)
```

```json
{
  "name": "benvenuto",
  "category": "UTILITY",
  "language": "it",
  "components": [ { "type": "body", "text": "Ciao {{1}}, benvenuto!" } ]
}
```

> **`accountId` va nel path, non nel body** (i campi sconosciuti sono rifiutati con `400 unknown_field`). **`type` deve essere `"body"` minuscolo** (nello spec v2 è una costante). Solo segnaposto numerati (`{{1}}`), non nominali. La revisione Meta può richiedere fino a 24 ore.

Risposta (201): il template stesso, `{ "id": ..., "name": ..., "status": "PENDING", ... }`.

**Cancellazione template:**

```
DELETE /v2/channels/whatsapp/<accountId>/templates/<templateId>
```

In v2 si cancella **una variante di lingua per `id`**. Per cancellare tutte le lingue di un nome (come faceva v1) si elencano le varianti con `?name=<templateName>` e si cancella ciascun `id`: è quello che fa `deleteTemplate()`. Meta non permette di riusare un nome per 30 giorni dopo la cancellazione dell'ultima variante.

---

## 6. Concetti WhatsApp critici

Questi non sono limiti di Zernio ma della WhatsApp Cloud API di Meta sottostante. Determinano tutta la logica di invio dell'app.

- **Finestra di servizio di 24 ore.** Puoi inviare testo libero solo entro 24 ore dall'**ultimo messaggio del cliente**. Fuori da quella finestra, l'unico modo per riscrivere è un **template approvato da Meta**. Per questo l'app ha tre percorsi di invio: testo libero in-thread ([§5.2](#52-rispondere-con-testo-libero-dentro-un-thread-aperto)), template in-thread per riaprire la finestra ([§5.3](#53-rispondere-con-un-template-dentro-un-thread-riaprire-la-finestra-24h)), template per aprire un thread da zero ([§5.4](#54-aprire-una-conversazione-nuova-con-un-template)).
- **Template pre-approvati.** Ogni template va creato e sottoposto a revisione Meta (fino a 24h) prima di poterlo inviare. Un template con `status: PENDING` o `REJECTED` non è utilizzabile.
- **Categorie.** `UTILITY` (notifiche transazionali, es. conferme, aggiornamenti), `MARKETING` (promozionale), `AUTHENTICATION` (codici OTP). La categoria influenza sia l'approvazione sia la fatturazione Meta. I template utility inviati **dentro** la finestra di 24h sono gratuiti.
- **Lingua del template.** Il codice lingua deve combaciare esattamente (es. `it`, `en`; attenzione a `en` vs `en_US`). Un mismatch di nome o lingua produce l'errore Meta `132001 "Template not found"`.

---

## 7. Gotcha reali verificati sul campo

Questi punti sono costati tempo a chi ha integrato l'app la prima volta. Leggili prima di debuggare.

### 7.1 Creazione template: `body` minuscolo, non `BODY`

La documentazione Zernio mostra `"type": "BODY"` (maiuscolo) nei componenti del template, ma l'API reale valida **solo** il valore minuscolo `"body"`. Con `"BODY"` risponde `400 {"error":"Invalid input"}` senza altra spiegazione. Usa sempre:

```json
"components": [ { "type": "body", "text": "Ciao {{1}}" } ]
```

### 7.2 `conversationId` per rispondere, non `participantId`

Per rispondere dentro un thread esistente serve il `conversationId` **nel path** (v1: `POST /v1/inbox/conversations/<conversationId>/messages`; v2: `conversationId` nel body di `POST /v2/messages`), **non** un `participantId`. Il `conversationId` arriva da `message.conversationId` sul **primo** webhook `message.received` di quel contatto: salvalo appena lo ricevi. (Il `participantId` serve solo per `POST /v1/inbox/conversations`, cioè per aprire un thread nuovo con un template.)

### 7.3 Verifica firma HMAC sul raw body

La firma è un HMAC-SHA256 in **hex** calcolato sul **raw body** (i byte originali della richiesta), non su una ri-serializzazione del JSON parsato. Se ricalcoli l'HMAC su `JSON.stringify(req.body)` ottieni una stringa diversa (chiavi riordinate, spazi diversi) e la verifica fallisce sempre. Punti chiave:

- Leggi il body grezzo (es. `req.rawBody`) prima del parsing JSON e passa **quello** all'HMAC.
- Header (webhook v1): `X-Zernio-Signature`, con alias legacy `X-Late-Signature` (accettali entrambi). Webhook creati con la API v2: `webhook-id` / `webhook-timestamp` / `webhook-signature` (Standard Webhooks, vedi [§4.3](#43-come-lapp-verifica-la-firma)).
- Confronto a **tempo costante** (`crypto.timingSafeEqual`), previo controllo che le due stringhe abbiano la stessa lunghezza.
- **Fail-closed in produzione**: se il secret manca, rifiuta la richiesta invece di accettarla.

### 7.4 Lo stesso webhook riceve anche Instagram / Facebook / Telegram

L'endpoint webhook riceve gli eventi di **tutti** i canali collegati al tuo account Zernio, non solo WhatsApp. Se non filtri, un DM Instagram crea un contatto spurio (lì il mittente non ha nemmeno un numero di telefono reale). **Filtra sempre** per `message.platform === 'whatsapp'` (l'app confronta in modo case-insensitive per sicurezza) e ignora il resto.

### 7.5 Debug: `GET /v2/webhooks/{webhookId}/deliveries` conserva le consegne reali

Quando la documentazione non basta a capire lo shape esatto di un evento, il modo più affidabile è guardare cosa Zernio ha **davvero** consegnato:

```
GET /v2/webhooks/<webhookId>/deliveries?event=message.received
```

Conserva le consegne con `statusCode` e l'esito di ogni tentativo (v2: `GET /v2/webhooks/{webhookId}/deliveries`; ogni voce ha `responseTimeMs`, mentre `payload` e `responseBody` compaiono solo con `include=payload`). Filtri in query: `event`, `status`, `eventId`, `fromDate`/`toDate`, più `limit`/`cursor` per la paginazione (non `skip`).

### 7.6 Consegna "at-least-once": deduplica sempre

Zernio consegna gli eventi **almeno una volta**: lo stesso evento può arrivare due volte (es. se il tuo `200 OK` arriva dopo il timeout lato Zernio, che riprova). L'app deve essere idempotente:

- **Sui messaggi**: deduplica per `message.platformMessageId` (se esiste già una riga con quell'id, ignora).
- **Sui thread**: deduplica per `conversationId`. Nota reale: lo stesso contatto può presentarsi con campi mittente diversi da un messaggio all'altro (a volte `sender.phoneNumber` popolato, a volte solo `sender.businessScopedUserId`), quindi cercare la conversazione **per telefono** può fallire e creare un secondo thread. Cerca **prima** per `conversationId` (stabile per lo stesso thread), non per telefono.
- Rispondi `2xx` entro **5 secondi**: l'app risponde `200` subito e processa l'evento in modo asincrono.

### 7.7 Rate limit 429: onora `Retry-After`

Su `429 Too Many Requests` (in v2 `error.code` = `rate_limited`, con `error.retryable`), l'API espone l'header `Retry-After` (secondi, oppure una HTTP-date) e gli header `X-RateLimit-Limit` / `X-RateLimit-Remaining` / `X-RateLimit-Reset`. Attendi il tempo indicato da `Retry-After` prima di ritentare (l'app fa un retry breve onorando quell'header). I limiti generali vanno da 60 req/min (free tier) a 600+ req/min in base al numero di account collegati.

---

## 8. Testing

### 8.1 Sandbox: testare senza un numero proprio

Zernio espone un numero WhatsApp **condiviso** per testare senza acquistare/verificare un numero. Lo trovi nel campo `sandbox` della risposta di `GET /v2/phone-numbers`:

```json
"sandbox": { "accountId": "<sandboxAccountId>", "phoneNumber": "+1...", "template": { "name": "sandbox_start", "language": "en" } }
```

Flusso:

1. Attiva una sessione per il tuo telefono di test: `POST /v2/channels/whatsapp/sandbox/sessions` con `{ "phone": "+39..." }`. Zernio invia il template verificato `sandbox_start` (unico template ammesso in sandbox) al tuo numero.
2. Rispondi al messaggio da WhatsApp: la sessione passa a `active`.
3. Da qui puoi aprire la conversazione (`POST /v1/inbox/conversations` con `templateName: "sandbox_start"`, ancora v1 come ogni invio di template) e, dopo la tua risposta, si apre la normale finestra di 24 ore per il testo libero.

Limiti sandbox: 1 sessione attiva alla volta, 50 messaggi / 5 destinatari distinti per 24h, gratis. Per cambiare telefono: `DELETE /v2/channels/whatsapp/sandbox/sessions/<sessionId>` e ripeti.

### 8.2 Primo messaggio reale

Con un numero dedicato collegato e il webhook registrato:

1. Dal **tuo** telefono personale, scrivi un messaggio WhatsApp al numero business collegato a Zernio.
2. Zernio consegna un evento `message.received` a `POST /webhooks/zernio`.
3. L'app crea il contatto + la conversazione e la mostra nell'inbox.
4. Rispondi dall'inbox: parte una `POST /v2/messages` con testo libero (la finestra di 24h è aperta perché hai appena scritto tu).
5. Verifica gli stati: dovresti ricevere `message.delivered` e poi `message.read`.

Se non vedi comparire la conversazione, controlla in ordine: (a) il webhook è `isActive` e punta all'URL giusto; (b) la firma non viene rifiutata (secret allineato); (c) l'evento risulta consegnato in `GET /v2/webhooks/<webhookId>/deliveries?event=message.received` con `statusCode` 200. Il log ti mostra l'esito di ogni tentativo.

---

## Vedi anche

- [`zernio-api-reference.md`](./zernio-api-reference.md) · reference API Zernio focalizzata su WhatsApp (auth, numeri, messaggi, template, webhook, pricing).
- [docs.zernio.com](https://docs.zernio.com) · documentazione ufficiale Zernio.
