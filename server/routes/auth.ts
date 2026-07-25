import crypto from 'node:crypto'
import { Router } from 'express'
import { and, eq } from 'drizzle-orm'
import { db } from '../db/index'
import { magicLinks, sessions, teamMemberEmails, teamMembers } from '../db/schema'
import { sendEmail } from '../lib/resend'
import { requireAuth } from '../middleware/auth'
import { APP_NAME, getBaseUrl } from '../lib/appConfig'

const router = Router()

const MAGIC_LINK_TTL_MS = 15 * 60 * 1000
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000

// path/secure/sameSite condivise tra set e clear di ogni cookie: clearCookie() in Express non
// eredita le opzioni usate al set, va richiamato con le STESSE altrimenti alcuni browser non
// rimuovono il cookie.
const SESSION_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax' as const,
  signed: true,
  path: '/',
}

const VIEW_AS_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax' as const,
  signed: true,
  path: '/',
}

// Trova una persona ATTIVA per email — prima l'email primaria (team_members.email), poi le email
// aggiuntive collegate (team_member_emails), stesso account, stesso flusso magic link.
async function findActiveTeamMemberByEmail(database: NonNullable<typeof db>, email: string) {
  const [direct] = await database
    .select()
    .from(teamMembers)
    .where(and(eq(teamMembers.email, email), eq(teamMembers.active, true)))

  if (direct) return direct

  const [viaSecondary] = await database
    .select({ teamMember: teamMembers })
    .from(teamMemberEmails)
    .innerJoin(teamMembers, eq(teamMemberEmails.teamMemberId, teamMembers.id))
    .where(and(eq(teamMemberEmails.email, email), eq(teamMembers.active, true)))

  return viaSecondary?.teamMember ?? null
}

router.post('/request-link', async (req, res) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : ''

  // Rispondiamo sempre 200 (nessuna enumerazione email): che l'indirizzo esista o no, la
  // risposta è identica. Il link parte solo se l'email è di una persona attiva.
  if (!email || !db) {
    res.status(200).json({ ok: true })
    return
  }

  const member = await findActiveTeamMemberByEmail(db, email)

  if (!member) {
    res.status(200).json({ ok: true })
    return
  }

  const token = crypto.randomBytes(32).toString('hex')
  const expiresAt = new Date(Date.now() + MAGIC_LINK_TTL_MS)

  await db.insert(magicLinks).values({ email, token, expiresAt })

  const link = `${getBaseUrl(req)}/api/auth/callback?token=${token}`

  await sendEmail({
    to: email,
    subject: `Il tuo link di accesso a ${APP_NAME}`,
    html: `<p>Ciao ${member.name},</p><p>Clicca qui per accedere: <a href="${link}">${link}</a></p><p>Il link scade tra 15 minuti.</p>`,
  })

  res.status(200).json({ ok: true })
})

router.get('/callback', async (req, res) => {
  const token = typeof req.query.token === 'string' ? req.query.token : ''

  if (!token || !db) {
    res.redirect(302, '/login?error=invalid_link')
    return
  }

  const [magicLink] = await db.select().from(magicLinks).where(eq(magicLinks.token, token))

  if (!magicLink || magicLink.usedAt !== null || magicLink.expiresAt.getTime() <= Date.now()) {
    res.redirect(302, '/login?error=invalid_link')
    return
  }

  const member = await findActiveTeamMemberByEmail(db, magicLink.email)

  if (!member) {
    res.redirect(302, '/login?error=invalid_link')
    return
  }

  await db.update(magicLinks).set({ usedAt: new Date() }).where(eq(magicLinks.id, magicLink.id))

  const sessionId = crypto.randomUUID()
  const sessionExpiresAt = new Date(Date.now() + SESSION_TTL_MS)

  await db.insert(sessions).values({ id: sessionId, teamMemberId: member.id, expiresAt: sessionExpiresAt })

  res.cookie('session', sessionId, { ...SESSION_COOKIE_OPTIONS, maxAge: SESSION_TTL_MS })

  res.redirect(302, '/')
})

router.get('/me', requireAuth, (req, res) => {
  res.json({
    teamMember: req.teamMember,
    impersonation: req.impersonation ?? null,
  })
})

// Esce da "visualizza come" e torna alla sessione admin reale. DEVE stare PRIMA di
// '/view-as/:teamMemberId': Express fa matching per ordine di registrazione, quindi un ":param"
// registrato prima intercetterebbe anche la stringa letterale "exit".
router.post('/view-as/exit', requireAuth, (_req, res) => {
  res.clearCookie('viewAs', VIEW_AS_COOKIE_OPTIONS)
  res.json({ ok: true })
})

// Admin "visualizza come" un altro account: cookie firmato separato dalla sessione reale, letto
// da requireAuth per sostituire req.teamMember su ogni richiesta successiva.
router.post('/view-as/:teamMemberId', requireAuth, async (req, res) => {
  if (!db) {
    res.status(503).json({ error: 'db_unavailable' })
    return
  }

  if (req.teamMember?.role !== 'admin') {
    res.status(403).json({ error: 'forbidden' })
    return
  }

  const targetId = Number(req.params.teamMemberId)

  if (!targetId || Number.isNaN(targetId)) {
    res.status(400).json({ error: 'invalid_id' })
    return
  }

  const [target] = await db.select().from(teamMembers).where(eq(teamMembers.id, targetId))

  if (!target || !target.active) {
    res.status(404).json({ error: 'not_found' })
    return
  }

  if (target.role === 'admin') {
    res.status(400).json({ error: 'cannot_view_as_admin' })
    return
  }

  res.cookie('viewAs', String(target.id), { ...VIEW_AS_COOKIE_OPTIONS, maxAge: SESSION_TTL_MS })

  res.json({ ok: true, viewingAs: { id: target.id, name: target.name, role: target.role } })
})

router.post('/logout', async (req, res) => {
  const sessionId = req.signedCookies?.session as string | undefined

  if (sessionId && db) {
    await db.delete(sessions).where(eq(sessions.id, sessionId))
  }

  res.clearCookie('session', SESSION_COOKIE_OPTIONS)
  // Cancella anche viewAs: uscire senza chiuderlo lo lascerebbe vivo (dura come la sessione),
  // e al login successivo l'admin si ritroverebbe di nuovo nella vista impersonata.
  res.clearCookie('viewAs', VIEW_AS_COOKIE_OPTIONS)
  res.json({ ok: true })
})

export default router
