import 'express-async-errors'
import express from 'express'
import cookieParser from 'cookie-parser'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import healthRouter from './routes/health'
import authRouter from './routes/auth'
import conversationsRouter from './routes/api/conversations'
import templatesRouter from './routes/api/templates'
import teamRouter from './routes/api/team'
import zernioWebhookRouter from './routes/webhooks/zernio'
import { client, db } from './db/index'
import { ensureSchema } from './db/ensureSchema'
import { ensureSeedAdmin } from './db/seed'

declare global {
  namespace Express {
    interface Request {
      rawBody?: Buffer
    }
  }
}

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = express()

// Dietro un proxy (Railway/Render/…): fa sì che req.protocol/host riflettano l'origine reale,
// utile per costruire il magic link quando PUBLIC_URL non è impostata.
app.set('trust proxy', true)

app.use(cookieParser(process.env.SESSION_SECRET))

// Cattura il body grezzo (bytes) prima che express.json() lo consumi: serve alla verifica firma
// webhook Zernio (l'HMAC va calcolato sui bytes originali, non su una ri-serializzazione).
app.use(
  express.json({
    verify: (req, _res, buf) => {
      ;(req as express.Request).rawBody = buf
    },
  }),
)

app.use('/api/health', healthRouter)
app.use('/api/auth', authRouter)
app.use('/api/conversations', conversationsRouter)
app.use('/api/templates', templatesRouter)
app.use('/api/team', teamRouter)
app.use('/webhooks/zernio', zernioWebhookRouter)

if (process.env.NODE_ENV === 'production') {
  const clientDist = path.join(__dirname, '..', 'dist', 'client')
  app.use(express.static(clientDist))
  app.get('*', (_req, res) => {
    res.sendFile(path.join(clientDist, 'index.html'))
  })
}

// Rete di sicurezza: la maggior parte delle rotte non ha un proprio try/catch (house style), ed
// express-async-errors inoltra qui il reject di un handler async. Senza questo la richiesta si
// bloccherebbe invece di ricevere una risposta.
app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error('[unhandled route error]', err)
  if (res.headersSent) return
  res.status(500).json({ error: 'internal_error' })
})

const port = process.env.PORT ? Number(process.env.PORT) : 3001

async function boot() {
  // Migrazione additiva idempotente allo start: crea lo schema se manca (il DB dell'host di
  // deploy è spesso raggiungibile solo dall'interno, quindi `drizzle-kit push` da fuori non va).
  if (client) {
    await ensureSchema(client)
  }

  // Crea il primo admin da SEED_ADMIN_EMAIL se non esiste ancora nessun admin (idempotente).
  if (db) {
    await ensureSeedAdmin(db).catch((e) => console.error('[seed] creazione admin iniziale fallita:', e))
  }

  app.listen(port, () => {
    console.log(`whatsapp-inbox-zernio-starter server in ascolto su :${port}`)
  })
}

boot().catch((err) => {
  console.error('[boot] avvio fallito:', err)
  process.exit(1)
})
