# WhatsApp Inbox — Zernio Starter

Inbox WhatsApp **unificata per team**, costruita sopra l'API [Zernio](https://zernio.com) (layer WhatsApp Business API). Più numeri WhatsApp, più operatori, una sola casella condivisa: i messaggi in arrivo vengono assegnati automaticamente (round-robin), ogni operatore vede solo i propri, l'admin vede tutto.

È uno **starter whitelabel**: nome, logo e colori sono configurabili in pochi minuti (vedi [`docs/WHITELABEL.md`](docs/WHITELABEL.md)) e non c'è nessun brand di terzi nel codice.

---

## Cosa fa

- 📥 **Inbox unificata** — lista conversazioni + thread + risposta, su più numeri WhatsApp insieme.
- 🔁 **Assegnazione automatica** — i nuovi contatti in arrivo vengono distribuiti in round-robin fra gli operatori attivi con un numero collegato.
- 👥 **Team & numeri** — l'admin aggiunge persone, collega i numeri WhatsApp Zernio, riassegna.
- 🔐 **Login senza password** — magic link via email (Resend), sessioni con cookie firmato.
- 💬 **Template WhatsApp** — crea/elimina template e aprine conversazioni nuove; passaggio automatico al template quando la finestra di 24h è scaduta.
- 🕵️ **"Visualizza come"** — l'admin può vedere l'app con la visibilità limitata di un operatore.
- ✅ **Stati messaggio** — spunte consegnato/letto/fallito, con motivo leggibile in caso di errore.

## Stack

Vite + React (`client/`) · Express (`server/`) · Drizzle ORM + Postgres (`server/db/`) · Zernio API · Resend (email). Deploy pensato per **Railway** (o qualsiasi host Node + Postgres).

---

## Quickstart (locale)

Prerequisiti: Node 18+, un Postgres raggiungibile, un account [Zernio](https://zernio.com) con un numero WhatsApp, un account [Resend](https://resend.com) con un dominio verificato.

```bash
git clone <questo-repo>
cd whatsapp-inbox-zernio-starter
npm install
cp .env.example .env      # poi compila i valori (vedi sotto e docs/SETUP.md)
npm run dev               # client su :5173, server su :3001
```

Al primo avvio, se imposti `SEED_ADMIN_EMAIL`, viene creato l'admin iniziale: vai su `http://localhost:5173`, inserisci quell'email, apri il magic link che ricevi via email ed entri.

> Guida completa passo-passo (locale + produzione): [`docs/SETUP.md`](docs/SETUP.md).
> Tutto su Zernio (account, numero, API key, webhook, endpoint, gotcha): [`docs/ZERNIO.md`](docs/ZERNIO.md).

## Variabili d'ambiente

Tutte in [`.env.example`](.env.example). In breve:

| Variabile | A cosa serve |
|---|---|
| `DATABASE_URL` | Connessione Postgres |
| `SESSION_SECRET` | Firma dei cookie di sessione (`openssl rand -hex 32`) |
| `ZERNIO_API_KEY` | API key Zernio (usata con l'API **v2**, `https://api.zernio.com/v2`) |
| `ZERNIO_WEBHOOK_SECRET` | Secret del webhook Zernio: con `npm run register-webhook` lo genera Zernio (`whsec_...`) e va copiato qui; per un webhook già esistente usa il suo secret |
| `RESEND_API_KEY` / `AUTH_SENDER` | Invio email (magic link + notifiche) |
| `PUBLIC_URL` | URL pubblico dell'app (link email + webhook) |
| `APP_NAME` | Nome usato nelle email |
| `SEED_ADMIN_EMAIL` / `SEED_ADMIN_NAME` | Primo admin creato allo start |

## Deploy (Railway, in breve)

1. Crea un progetto Railway, collega questo repo (deploy automatico a ogni push su `main`).
2. Aggiungi un servizio **Postgres** nello stesso progetto.
3. Imposta le variabili d'ambiente (sopra). `DATABASE_URL` = `${{Postgres.DATABASE_URL}}`.
4. Al boot l'app **crea da sola lo schema del DB** (`server/db/ensureSchema.ts`) e l'admin iniziale — nessuna migrazione manuale.
5. Collega il tuo dominio, poi registra il webhook Zernio:
   ```bash
   npm run register-webhook
   ```
   (usa `PUBLIC_URL` e `ZERNIO_API_KEY`; il secret lo genera Zernio, copialo in `ZERNIO_WEBHOOK_SECRET`). Vedi [`docs/SETUP.md`](docs/SETUP.md) e le note su webhook v1/v2 in [`docs/ZERNIO.md`](docs/ZERNIO.md).

## API Zernio v2

Lo starter usa l'API Zernio **v2** (`https://api.zernio.com/v2`, stessa API key). La v1 resta attiva fino al 2027-03-07. **Resta su v1 solo l'invio di template WhatsApp** (apertura conversazione e template in-thread): in v2 il campo `template` di `POST /messages` non ha una forma documentata (*v2 template shape undocumented as of 2026-12-09*). Dettagli in [`docs/ZERNIO.md`](docs/ZERNIO.md).

## Struttura del progetto

```
client/            UI React (Vite)
  src/pages/       Inbox.tsx · Team.tsx · Login.tsx
  src/brand.ts     ← nome/tagline (whitelabel)
  src/styles/      tokens.css (colori/temi) · fonts.css
server/
  db/              schema.ts · ensureSchema.ts (migrazione al boot) · seed.ts
  routes/          auth · api/conversations · api/templates · api/team · webhooks/zernio
  zernio/          client.ts · http.ts · templates.ts · phoneNumbers.ts · verifyWebhook.ts
  lib/             assignment (round-robin) · phone · resend · appConfig …
scripts/           register-webhook.mjs
docs/              SETUP.md · ZERNIO.md · zernio-api-reference.md · WHITELABEL.md
```

## Licenza

MIT — vedi [`LICENSE`](LICENSE). Usalo, rebrandalo, rivendilo.
