# Whitelabel — rebrandare l'app

Tutto il brand è isolato in pochi punti. Nessun marchio di terzi è presente nel codice: i default
sono neutri. Ecco la checklist completa.

## 1. Nome dell'app

- **UI web** (barra in alto, pagina di login, titolo della scheda): `client/src/brand.ts`
  ```ts
  export const APP_NAME = 'Il Tuo Nome'
  export const APP_TAGLINE = 'Il tuo sottotitolo'
  ```
- **Email** (magic link di login, notifiche, benvenuto): variabile d'ambiente `APP_NAME`
  (vedi `.env.example`). Tienila allineata al valore in `brand.ts`.

## 2. Logo e favicon

- Sostituisci `client/public/brand/mark.svg` con il tuo logo (quadrato, ~40×40 o vettoriale).
  È usato nella barra in alto, nella pagina di login e come favicon.
- Il favicon è già `mark.svg` (vedi `client/index.html`). Se vuoi un `.ico`/`.png` dedicato,
  aggiungilo in `client/public/` e aggiorna il `<link rel="icon">` in `client/index.html`.

## 3. Colori

Tutti i colori sono variabili CSS in `client/src/styles/tokens.css`, in cima al file:

```css
--ui-accent: #4f46e5;   /* colore primario: bottoni, link, focus */
--ui-mint … --ui-foam;  /* scala di tinte chiare dell'accento (hover, pill, sfondi) */
--ui-deep-forest / --ui-forest-dark / --ui-forest-mid;  /* scuri: barra nav, hover primario */
```

Cambia `--ui-accent` e la scala di tinte per adottare il tuo colore. I nomi delle variabili sono
neutri (`ui-*`) e usati ovunque, quindi non serve toccare i singoli componenti.

> Suggerimento: parti dal tuo accento, poi genera 5 tinte più chiare per `--ui-mint → --ui-foam`
> e 1–2 scure per l'hover. Il rosso semantico (`--ui-danger-*`) puoi lasciarlo com'è.

## 4. Font

I font (Fraunces / Inter / IBM Plex Mono) sono self-hosted in `client/public/fonts/` e dichiarati
in `client/src/styles/fonts.css`. Per cambiarli:

1. Metti i tuoi `.woff2` in `client/public/fonts/`.
2. Aggiorna le `@font-face` in `fonts.css`.
3. Aggiorna `--ui-font-display` / `--ui-font-body` / `--ui-font-mono` in `tokens.css`.

## 5. Mittente delle email

Variabile `AUTH_SENDER` (es. `Il Tuo Nome <noreply@tuodominio.it>`). Il **dominio dev'essere
verificato sul tuo account Resend**. Il contenuto delle email è in `server/routes/auth.ts`
(magic link) e `server/lib/leadAssignmentNotification.ts` (notifica assegnazione).

## 6. Ruoli (opzionale)

I ruoli di default sono `admin`, `manager`, `agent` (solo `admin` ha poteri speciali; gli altri
differiscono solo come etichetta). Per rinominarli:

- Etichette UI: `ROLE_LABELS` / `ROLE_OPTIONS` in `client/src/pages/Team.tsx`.
- Valori enum: `roleEnum` in `server/db/schema.ts` **e** l'enum in `server/db/ensureSchema.ts`,
  più `VALID_ROLES` in `server/routes/api/team.ts`. Tienili allineati.

## 7. Lingua

UI e testi sono in italiano. Per tradurre, i testi visibili sono nei componenti
(`client/src/pages/*.tsx`, `client/src/App.tsx`) e nelle email lato server. Non c'è un sistema di
i18n: è una sostituzione diretta delle stringhe.

## 8. Titolo della scheda / dominio

Il titolo della scheda del browser è impostato da `APP_NAME` (in `client/src/main.tsx`). Il dominio
pubblico si configura sull'host di deploy e in `PUBLIC_URL` (vedi [`SETUP.md`](SETUP.md)).

---

### Checklist rapida

- [ ] `client/src/brand.ts` — nome + tagline
- [ ] env `APP_NAME` — nome nelle email
- [ ] `client/public/brand/mark.svg` — logo/favicon
- [ ] `client/src/styles/tokens.css` — `--ui-accent` + tinte
- [ ] (opz.) font in `fonts.css` + `tokens.css`
- [ ] env `AUTH_SENDER` — mittente email (dominio verificato)
- [ ] (opz.) ruoli in `Team.tsx` + `schema.ts` + `ensureSchema.ts` + `team.ts`
