# Setup — dallo zero all'inbox funzionante

Guida passo-passo per far girare l'app in locale e poi in produzione. Per tutto ciò che riguarda
**Zernio** (account, numero WhatsApp, API key, webhook, endpoint) il riferimento è
[`ZERNIO.md`](ZERNIO.md); qui lo richiamiamo solo dove serve.

---

## 1. Prerequisiti

Account/servizi:
- **Zernio** — account con almeno un numero WhatsApp collegato (vedi [`ZERNIO.md`](ZERNIO.md)).
- **Resend** — account con un **dominio verificato** (per inviare le email di login). Alternativa:
  qualunque provider SMTP/API, ma il codice usa Resend (`server/lib/resend.ts`).
- **Postgres** — in locale uno qualsiasi; in produzione lo dà l'host (es. Railway).

Strumenti: **Node 18+**, **git**, e `openssl` (per generare i segreti).

---

## 2. Sviluppo locale

```bash
git clone <questo-repo>
cd whatsapp-inbox-zernio-starter
npm install
cp .env.example .env
```

Compila `.env`:

- `DATABASE_URL` → il tuo Postgres locale, es. `postgres://postgres:postgres@localhost:5432/inbox`
  (crea il database: `createdb inbox`).
- `SESSION_SECRET` → `openssl rand -hex 32`
- `ZERNIO_API_KEY` → dalla dashboard Zernio (vedi [`ZERNIO.md`](ZERNIO.md)).
- `RESEND_API_KEY` + `AUTH_SENDER` → da Resend (il dominio del mittente dev'essere verificato).
- `SEED_ADMIN_EMAIL` → **la tua email** (sarai il primo admin). `SEED_ADMIN_NAME` → il tuo nome.
- `PUBLIC_URL` → lascialo vuoto in locale (default `http://localhost:3001`).
- `ZERNIO_WEBHOOK_SECRET` → lascialo vuoto per ora: lo genera Zernio quando registri il webhook (§6) e lo copi qui.

Avvia:

```bash
npm run dev
```

- Client (Vite) su `http://localhost:5173`, con proxy di `/api` e `/webhooks` verso il server.
- Server (Express) su `http://localhost:3001`.

Allo start il server **crea lo schema del DB** (`ensureSchema`) e, se `SEED_ADMIN_EMAIL` è
impostata e non esiste ancora nessun admin, **crea l'admin iniziale**. Cerca nei log:
`[db] ensureSchema OK: …` e `[seed] admin iniziale creato: …`.

### Primo login

1. Apri `http://localhost:5173`.
2. Inserisci l'email che hai messo in `SEED_ADMIN_EMAIL`.
3. Ricevi il magic link via email → cliccalo → sei dentro.

> Se non ricevi l'email: controlla `RESEND_API_KEY`/`AUTH_SENDER` e che il dominio del mittente
> sia verificato su Resend. In locale, in mancanza di email puoi anche leggere il link generato
> nei log del server (viene costruito in `server/routes/auth.ts`).

---

## 3. Collegare un numero WhatsApp

Da **Team** (visibile all'admin):

1. Aggiungi la persona (o usa te stesso), poi apri "Dettagli e numeri".
2. La lista dei numeri disponibili arriva dal tuo account Zernio (`GET /api/team/available-numbers`
   → `GET /v2/phone-numbers` + `GET /v2/accounts?platform=whatsapp`). Collega il numero alla persona.
3. Il numero collegato diventa quello **attivo** per l'invio di quella persona. Una persona può
   avere più numeri e cambiare quello attivo.

Senza almeno un operatore attivo con un numero collegato, i messaggi in arrivo non hanno a chi
essere assegnati (il round-robin li salta).

---

## 4. Aggiungere operatori

Sempre da **Team**: aggiungi persone con ruolo `agent` o `manager` (vedono solo le proprie
conversazioni) o `admin` (vede tutto). Ognuno accede con la propria email via magic link. Puoi
collegare a ciascuno uno o più numeri WhatsApp.

---

## 5. Deploy in produzione (Railway)

1. **Progetto** — crea un progetto su [Railway](https://railway.app), "Deploy from GitHub repo",
   scegli questo repo. Ogni push su `main` fa un deploy automatico.
2. **Postgres** — "New" → "Database" → "Add PostgreSQL" nello stesso progetto.
3. **Variabili** (servizio app → Variables):
   - `DATABASE_URL` = `${{Postgres.DATABASE_URL}}`
   - `SESSION_SECRET`, `ZERNIO_API_KEY`, `ZERNIO_WEBHOOK_SECRET`, `RESEND_API_KEY`, `AUTH_SENDER`
   - `PUBLIC_URL` = l'URL pubblico che avrà l'app (dominio Railway o custom)
   - `APP_NAME`, `SEED_ADMIN_EMAIL`, `SEED_ADMIN_NAME`
   - `NODE_ENV=production`
   > Railway inietta `PORT` da solo: non impostarla a mano.
4. **Build/start** — Railway usa gli script del `package.json`: build con `npm run build` (Vite) e
   start con `npm start`. Se il tuo host lo richiede, imposta il comando di build a
   `npm install && npm run build` e lo start a `npm start`.
5. **Schema + admin** — al primo boot vengono creati da soli (log `ensureSchema` / `seed`). Il DB
   di Railway è raggiungibile **solo dall'interno** della rete Railway: per questo lo schema si
   applica al boot e non con `drizzle-kit push` da locale (fallirebbe con ENOTFOUND).
6. **Dominio** — assegna un dominio (Railway ne dà uno `*.up.railway.app`, oppure collega il tuo).
   Assicurati che `PUBLIC_URL` combaci.

---

## 6. Registrare il webhook Zernio

Perché i messaggi in arrivo compaiano nell'inbox, Zernio deve chiamare `POST /webhooks/zernio`
della tua app. Dopo aver impostato `PUBLIC_URL` e `ZERNIO_API_KEY`:

```bash
npm run register-webhook
```

Registra su Zernio (API v2, `POST /v2/webhooks`) un webhook verso `${PUBLIC_URL}/webhooks/zernio` per gli eventi
`message.received/delivered/read/failed`. Il **secret di firma lo genera Zernio** (non puoi sceglierlo):
lo script lo stampa **una sola volta** alla creazione: copialo in `ZERNIO_WEBHOOK_SECRET` e riavvia l'app.
Se lo perdi non rilanciare lo script (creerebbe un secondo webhook): leggilo con `GET /v2/webhooks/{webhookId}/credentials`
(solo owner/admin) o dal dashboard.

> **Nota.** Un webhook creato con la API v2 ha `payloadVersion: 2` (envelope `{ id, type, apiVersion, createdAt, data.object }`,
> firma Standard Webhooks). Il ricevitore (`server/zernio/webhookPayload.ts`) accetta sia questo formato sia il v1 dei
> webhook già registrati, che restano validi senza modifiche. Dettagli in [`ZERNIO.md`](ZERNIO.md) (§4).

> In locale puoi testare il webhook esponendo `:3001` con un tunnel (es. `ngrok http 3001`) e
> usando quell'URL come `PUBLIC_URL` per la registrazione.

---

## 7. Test end-to-end

1. Da un telefono qualsiasi, invia un messaggio WhatsApp al numero collegato in Zernio.
2. Entro pochi secondi deve comparire una nuova conversazione nell'inbox, assegnata a un operatore.
3. Rispondi dall'inbox: il contatto riceve il messaggio su WhatsApp.
4. Le spunte (consegnato/letto) si aggiornano dagli eventi di stato del webhook.

Se non arriva nulla: vedi la sezione **debug webhook** in [`ZERNIO.md`](ZERNIO.md)
(`GET /v2/webhooks/<webhookId>/deliveries` mostra le consegne reali).

---

## 8. Troubleshooting rapido

| Sintomo | Causa probabile |
|---|---|
| Non ricevo il magic link | `RESEND_API_KEY`/`AUTH_SENDER` errati o dominio non verificato su Resend |
| Login "link non valido" | Link scaduto (15 min) o già usato: richiedine uno nuovo |
| Messaggi in arrivo non compaiono | Webhook non registrato / `ZERNIO_WEBHOOK_SECRET` diverso da quello registrato / nessun operatore con numero collegato |
| "zernio_profile_not_configured" all'invio | La persona non ha un numero WhatsApp attivo collegato (Team) |
| Errore 24h all'invio libero | Finestra di 24h scaduta: usa un template approvato (l'inbox passa da solo al composer template) |
| Schema non creato | Guarda i log `ensureSchema`; verifica `DATABASE_URL` |
