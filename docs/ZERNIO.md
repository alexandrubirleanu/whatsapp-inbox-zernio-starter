# Integrazione Zernio (WhatsApp Business API)

Guida end-to-end per collegare questa app a **Zernio** ([zernio.com](https://zernio.com), docs [docs.zernio.com](https://docs.zernio.com)) usando il **tuo** account Zernio, da zero.

L'app è una "inbox WhatsApp unificata": Zernio fa da layer verso la WhatsApp Business API di Meta, l'app fornisce l'interfaccia (inbox, conversazioni, assegnazione ai membri del team). Al termine di questa guida avrai: un account Zernio con una API key, un numero WhatsApp collegato, il webhook registrato e le variabili d'ambiente configurate, così che i messaggi in arrivo compaiano nell'inbox e le risposte partano davvero.

Per la reference completa degli endpoint WhatsApp vedi [`zernio-api-reference.md`](./zernio-api-reference.md).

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
Dalla dashboard: **Connections → Connect WhatsApp → numero esistente**, che apre l'**Embedded Signup di Meta**. Colleghi una WABA che possiedi già. In alternativa, headless (senza browser), via `POST /v1/connect/whatsapp/credentials` con un System User token di Meta (permessi `whatsapp_business_management` + `whatsapp_business_messaging`).

> Puoi anche partire dalla **sandbox** condivisa di Zernio per testare senza comprare un numero. Vedi [§8 Testing](#8-testing).

### 2.4 Concetto di `accountId` / `profileId`

Sono i due identificativi che userai in quasi ogni chiamata:

- **Profile** (`profileId`): un contenitore che raggruppa più account social (es. un "brand" o "progetto").
- **Account** (`accountId`): un singolo canale connesso. **Un numero WhatsApp è un Account.** È il parametro più usato: quando invii un messaggio, `accountId` identifica **da quale numero** parte.

Quando arriva un webhook, l'oggetto `account` contiene **entrambi** (`account.accountId` e `account.profileId`). Il valore che ri-passi nel body quando rispondi è `accountId`. Salva l'`accountId` del tuo numero collegato: lo troverai anche via `GET /v1/whatsapp/phone-numbers` (vedi [§5.1](#51-elenco-dei-numeri-collegabili)).

---

## 3. Variabili d'ambiente

L'app usa **esattamente** questi nomi. Base URL di tutte le chiamate API: `https://zernio.com/api`.

| Variabile | Obbligatoria | Descrizione |
|---|---|---|
| `ZERNIO_API_KEY` | Sì | Bearer token Zernio (`sk_...`). Inviato in ogni richiesta come header `Authorization: Bearer <key>`. |
| `ZERNIO_WEBHOOK_SECRET` | Consigliata (obbligatoria in produzione) | Secret HMAC del webhook. Serve a verificare la firma degli eventi in arrivo. Deve essere **identico** al `secret` impostato quando registri il webhook su Zernio ([§4](#4-registrare-il-webhook)). |

```bash
# .env
ZERNIO_API_KEY=sk_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
ZERNIO_WEBHOOK_SECRET=un-secret-lungo-e-casuale-che-scegli-tu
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

Registra il webhook con `POST /v1/webhooks/settings`. Il campo `secret` è la chiave HMAC con cui Zernio firmerà ogni consegna: **usa lo stesso valore che metti in `ZERNIO_WEBHOOK_SECRET`**.

```bash
curl -X POST https://zernio.com/api/v1/webhooks/settings \
  -H "Authorization: Bearer $ZERNIO_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "whatsapp-inbox",
    "url": "https://tuo-dominio.example.com/webhooks/zernio",
    "secret": "un-secret-lungo-e-casuale-che-scegli-tu",
    "events": ["message.received", "message.delivered", "message.read", "message.failed"]
  }'
```

Campi del body:

| Campo | Obbligatorio | Note |
|---|---|---|
| `name` | Sì | Nome identificativo (1-50 caratteri). |
| `url` | Sì | URL pubblico del tuo endpoint. Deve terminare con `/webhooks/zernio`. |
| `events` | Sì | Almeno un evento. |
| `secret` | Consigliato | Chiave HMAC-SHA256 per la firma. Mettila anche in `ZERNIO_WEBHOOK_SECRET`. |
| `isActive` | No | Default `true`. |
| `customHeaders` | No | Header extra da includere nelle consegne. |

Puoi anche configurarlo dalla dashboard su [zernio.com/dashboard/webhooks](https://zernio.com/dashboard/webhooks) (URL, eventi, secret). Massimo 10 webhook per account.

> Zernio **disabilita automaticamente** un webhook dopo 10 consegne fallite consecutive (il contatore `failureCount` si azzera a ogni consegna riuscita). Se l'inbox smette di ricevere eventi, controlla che il webhook sia ancora `isActive`.

### 4.3 Come l'app verifica la firma

Ogni consegna arriva con header `X-Zernio-Signature` (alias legacy `X-Late-Signature`) = HMAC-SHA256 in hex del **raw body**, con chiave = `ZERNIO_WEBHOOK_SECRET`. L'app la ricalcola sul body grezzo e la confronta a tempo costante prima di processare l'evento. Dettagli e trappole in [§7.3](#73-verifica-firma-hmac-sul-raw-body).

---

## 5. Endpoint usati dall'app

Tutti gli endpoint hanno base URL `https://zernio.com/api` e header `Authorization: Bearer $ZERNIO_API_KEY`. Di seguito il metodo, il path, il body/query e lo shape della risposta **come li chiama davvero l'app**.

### 5.1 Elenco dei numeri collegabili

Serve a scoprire l'`accountId` dei numeri disponibili (per collegarli a una persona/membro del team).

```
GET /v1/whatsapp/phone-numbers
```

Risposta:

```json
{
  "numbers": [
    {
      "_id": "<phoneNumberDocId>",
      "phoneNumber": "+15551234567",
      "country": "US",
      "status": "active",
      "registrantName": null,
      "monthlyCents": 200,
      "profileId": { "_id": "<profileId>", "name": "<profileName>" },
      "socialAccountId": "<accountId>",
      "provisionedAt": "2026-01-01T00:00:00.000Z",
      "createdAt": "2026-01-01T00:00:00.000Z"
    }
  ],
  "connected": [
    {
      "accountId": "<accountId>",
      "phoneNumber": "+15557654321",
      "displayName": "Nome Business",
      "profileId": "<profileId>",
      "connectedAt": "2026-01-01T00:00:00.000Z"
    }
  ],
  "sandbox": null
}
```

Note importanti:

- `numbers[]` = numeri **Zernio-provisioned**. L'id account social da usare come `accountId` è il campo **`socialAccountId`** (non `_id`, che è il documento del numero e serve solo per gli endpoint di calling). `profileId` qui è un oggetto annidato `{ _id, name }`, non una stringa.
- `connected[]` = numeri collegati via **Embedded Signup**. Qui l'`accountId` è direttamente il campo `accountId`.
- `sandbox` = eventuale numero sandbox condiviso, oppure `null`.

### 5.2 Rispondere con testo libero dentro un thread aperto

Invia testo free-form **dentro una conversazione già esistente**. Richiede che la finestra di 24 ore sia aperta lato Meta (vedi [§6](#6-concetti-whatsapp-critici)).

```
POST /v1/inbox/conversations/<conversationId>/messages
```

```json
{
  "accountId": "<accountId>",
  "message": "Ciao, come posso aiutarti?"
}
```

- `<conversationId>` va **nel path**, non nel body (vedi [§7.2](#72-conversationid-nel-path-non-participantid-nel-body)). Lo ottieni da `message.conversationId` sul primo webhook `message.received` di quel contatto.
- `accountId` = il numero da cui rispondi (lo stesso `account.accountId` ricevuto sul webhook).

Risposta:

```json
{ "success": true, "data": { "messageId": "<messageId>" } }
```

### 5.3 Rispondere con un template dentro un thread (riaprire la finestra 24h)

Stesso endpoint di [§5.2](#52-rispondere-con-testo-libero-dentro-un-thread-aperto), ma con un oggetto `template` al posto di `message`. Serve quando la finestra di 24 ore è scaduta e vuoi riscrivere in un thread esistente.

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

Risposta: `{ "success": true, "data": { "messageId": "<messageId>" } }`.

### 5.4 Aprire una conversazione nuova con un template

Quando **non** esiste ancora un thread con quel contatto, l'unico modo per iniziare a scrivere è un template pre-approvato. Endpoint diverso dai precedenti:

```
POST /v1/inbox/conversations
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

Risposta (include il nuovo `conversationId`, da salvare):

```json
{ "success": true, "data": { "messageId": "<messageId>", "conversationId": "<conversationId>" } }
```

### 5.5 Template: list / create / delete

**Elenco template di un numero:**

```
GET /v1/whatsapp/templates?accountId=<accountId>
```

Risposta: `{ "success": true, "templates": [ ZernioTemplate, ... ] }` dove ogni `ZernioTemplate` è:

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
POST /v1/whatsapp/templates
```

```json
{
  "accountId": "<accountId>",
  "name": "benvenuto",
  "category": "UTILITY",
  "language": "it",
  "components": [ { "type": "body", "text": "Ciao {{1}}, benvenuto!" } ]
}
```

> **Attenzione al case di `type`.** Deve essere `"body"` minuscolo. La doc mostra `"BODY"` maiuscolo, ma l'API reale rifiuta il maiuscolo con `400 {"error":"Invalid input"}`. Vedi [§7.1](#71-creazione-template-body-minuscolo-non-body). Solo segnaposto numerati (`{{1}}`), non nominali. La revisione Meta può richiedere fino a 24 ore.

Risposta: `{ "success": true, "template": { "id": ..., "name": ..., "status": "PENDING" } }`.

**Cancellazione template:**

```
DELETE /v1/whatsapp/templates/<templateName>?accountId=<accountId>
```

Il nome del template va nel path, l'`accountId` in query.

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

### 7.2 `conversationId` nel path, non `participantId` nel body

Per rispondere dentro un thread esistente serve il `conversationId` **nel path** (`POST /v1/inbox/conversations/<conversationId>/messages`), **non** un `participantId` nel body. Il `conversationId` arriva da `message.conversationId` sul **primo** webhook `message.received` di quel contatto: salvalo appena lo ricevi. (Il `participantId` serve solo per `POST /v1/inbox/conversations`, cioè per aprire un thread nuovo con un template.)

### 7.3 Verifica firma HMAC sul raw body

La firma è un HMAC-SHA256 in **hex** calcolato sul **raw body** (i byte originali della richiesta), non su una ri-serializzazione del JSON parsato. Se ricalcoli l'HMAC su `JSON.stringify(req.body)` ottieni una stringa diversa (chiavi riordinate, spazi diversi) e la verifica fallisce sempre. Punti chiave:

- Leggi il body grezzo (es. `req.rawBody`) prima del parsing JSON e passa **quello** all'HMAC.
- Header: `X-Zernio-Signature`, con alias legacy `X-Late-Signature` (accettali entrambi).
- Confronto a **tempo costante** (`crypto.timingSafeEqual`), previo controllo che le due stringhe abbiano la stessa lunghezza.
- **Fail-closed in produzione**: se il secret manca, rifiuta la richiesta invece di accettarla.

### 7.4 Lo stesso webhook riceve anche Instagram / Facebook / Telegram

L'endpoint webhook riceve gli eventi di **tutti** i canali collegati al tuo account Zernio, non solo WhatsApp. Se non filtri, un DM Instagram crea un contatto spurio (lì il mittente non ha nemmeno un numero di telefono reale). **Filtra sempre** per `message.platform === 'whatsapp'` (l'app confronta in modo case-insensitive per sicurezza) e ignora il resto.

### 7.5 Debug: `GET /v1/webhooks/logs` conserva le consegne reali

Quando la documentazione non basta a capire lo shape esatto di un evento, il modo più affidabile è guardare cosa Zernio ha **davvero** consegnato:

```
GET /v1/webhooks/logs?event=message.received
```

Conserva circa **30 giorni** di consegne, ognuna con il `requestPayload` completo (il JSON esatto inviato al tuo endpoint), `statusCode`, `responseBody`, `attemptNumber` e `errorMessage`. Filtri disponibili in query: `event`, `status`, `webhookId`, `eventId`, più `limit`/`skip` per la paginazione.

### 7.6 Consegna "at-least-once": deduplica sempre

Zernio consegna gli eventi **almeno una volta**: lo stesso evento può arrivare due volte (es. se il tuo `200 OK` arriva dopo il timeout lato Zernio, che riprova). L'app deve essere idempotente:

- **Sui messaggi**: deduplica per `message.platformMessageId` (se esiste già una riga con quell'id, ignora).
- **Sui thread**: deduplica per `conversationId`. Nota reale: lo stesso contatto può presentarsi con campi mittente diversi da un messaggio all'altro (a volte `sender.phoneNumber` popolato, a volte solo `sender.businessScopedUserId`), quindi cercare la conversazione **per telefono** può fallire e creare un secondo thread. Cerca **prima** per `conversationId` (stabile per lo stesso thread), non per telefono.
- Rispondi `2xx` entro **5 secondi**: l'app risponde `200` subito e processa l'evento in modo asincrono.

### 7.7 Rate limit 429: onora `Retry-After`

Su `429 Too Many Requests`, l'API espone l'header `Retry-After` (secondi, oppure una HTTP-date) e gli header `X-RateLimit-Limit` / `X-RateLimit-Remaining` / `X-RateLimit-Reset`. Attendi il tempo indicato da `Retry-After` prima di ritentare (l'app fa un retry breve onorando quell'header). I limiti generali vanno da 60 req/min (free tier) a 600+ req/min in base al numero di account collegati.

---

## 8. Testing

### 8.1 Sandbox: testare senza un numero proprio

Zernio espone un numero WhatsApp **condiviso** per testare senza acquistare/verificare un numero. Lo trovi nel campo `sandbox` della risposta di `GET /v1/whatsapp/phone-numbers`:

```json
"sandbox": { "accountId": "<sandboxAccountId>", "phoneNumber": "+1...", "template": "sandbox_start" }
```

Flusso:

1. Attiva una sessione per il tuo telefono di test: `POST /v1/whatsapp/sandbox/sessions` con `{ "phone": "+39..." }`. Zernio invia il template verificato `sandbox_start` (unico template ammesso in sandbox) al tuo numero.
2. Rispondi al messaggio da WhatsApp: la sessione passa a `active`.
3. Da qui puoi aprire la conversazione (`POST /v1/inbox/conversations` con `templateName: "sandbox_start"`) e, dopo la tua risposta, si apre la normale finestra di 24 ore per il testo libero.

Limiti sandbox: 1 sessione attiva alla volta, 50 messaggi / 5 destinatari distinti per 24h, gratis. Per cambiare telefono: `DELETE /v1/whatsapp/sandbox/sessions/<sessionId>` e ripeti.

### 8.2 Primo messaggio reale

Con un numero dedicato collegato e il webhook registrato:

1. Dal **tuo** telefono personale, scrivi un messaggio WhatsApp al numero business collegato a Zernio.
2. Zernio consegna un evento `message.received` a `POST /webhooks/zernio`.
3. L'app crea il contatto + la conversazione e la mostra nell'inbox.
4. Rispondi dall'inbox: parte una `POST /v1/inbox/conversations/<conversationId>/messages` con testo libero (la finestra di 24h è aperta perché hai appena scritto tu).
5. Verifica gli stati: dovresti ricevere `message.delivered` e poi `message.read`.

Se non vedi comparire la conversazione, controlla in ordine: (a) il webhook è `isActive` e punta all'URL giusto; (b) la firma non viene rifiutata (secret allineato); (c) l'evento risulta consegnato in `GET /v1/webhooks/logs?event=message.received` con `statusCode` 200. Il log ti mostra il `requestPayload` reale e la risposta del tuo endpoint.

---

## Vedi anche

- [`zernio-api-reference.md`](./zernio-api-reference.md) · reference API Zernio focalizzata su WhatsApp (auth, numeri, messaggi, template, webhook, pricing).
- [docs.zernio.com](https://docs.zernio.com) · documentazione ufficiale Zernio.
