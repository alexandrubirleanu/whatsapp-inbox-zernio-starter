import { Router } from 'express'
import { and, eq, ne } from 'drizzle-orm'
import { db } from '../../db/index'
import { contacts, conversations, sessions, teamMemberEmails, teamMemberNumbers, teamMembers } from '../../db/schema'
import { requireAuth } from '../../middleware/auth'
import { reassignContactsIfOrphaned } from '../../lib/contactReassignment'
import { listPhoneNumbers } from '../../zernio/phoneNumbers'
import { sendEmail } from '../../lib/resend'
import { APP_NAME, getBaseUrl } from '../../lib/appConfig'

const router = Router()

const VALID_ROLES = ['admin', 'manager', 'agent'] as const
type Role = (typeof VALID_ROLES)[number]

function isValidRole(value: unknown): value is Role {
  return typeof value === 'string' && (VALID_ROLES as readonly string[]).includes(value)
}

// Validazione formato email minimale (check di sanità, non una lib esterna).
function isValidEmail(value: unknown): value is string {
  return typeof value === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
}

router.use(requireAuth)

// Sezione interamente admin-only: ogni route richiede role === 'admin'.
router.use((req, res, next) => {
  if (req.teamMember?.role !== 'admin') {
    res.status(403).json({ error: 'forbidden' })
    return
  }
  next()
})

router.get('/', async (_req, res) => {
  if (!db) {
    res.status(503).json({ error: 'db_unavailable' })
    return
  }

  const rows = await db.select().from(teamMembers)
  res.json(rows)
})

router.post('/', async (req, res) => {
  if (!db) {
    res.status(503).json({ error: 'db_unavailable' })
    return
  }

  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : ''
  const email = typeof req.body?.email === 'string' ? req.body.email.trim() : ''
  const role = req.body?.role

  if (!name || !isValidEmail(email)) {
    res.status(400).json({ error: 'invalid_input' })
    return
  }

  if (!isValidRole(role)) {
    res.status(400).json({ error: 'invalid_role' })
    return
  }

  const [existing] = await db.select().from(teamMembers).where(eq(teamMembers.email, email))

  if (existing) {
    res.status(409).json({ error: 'email_already_exists' })
    return
  }

  const [created] = await db
    .insert(teamMembers)
    .values({ name, email, role, active: true })
    .returning()

  try {
    const baseUrl = getBaseUrl(req)
    const loginHint = baseUrl
      ? `Puoi accedere su <a href="${baseUrl}">${baseUrl}</a> inserendo la tua email`
      : 'Puoi accedere inserendo la tua email'
    await sendEmail({
      to: created.email,
      subject: `Benvenuto/a in ${APP_NAME}`,
      html: `<p>Ciao ${created.name},</p><p>Sei stato/a aggiunto/a a ${APP_NAME} con ruolo <strong>${created.role}</strong>.</p><p>${loginHint}: nessuna password richiesta, riceverai un link di accesso valido 15 minuti.</p>`,
    })
  } catch (e) {
    console.error('[team] invio email di benvenuto fallito per', created.email, e)
  }

  res.status(201).json(created)
})

// Elenca i numeri WhatsApp disponibili sul tuo account Zernio (per collegarli a una persona).
router.get('/available-numbers', async (_req, res) => {
  try {
    const result = await listPhoneNumbers()
    res.json(result)
  } catch (e) {
    res.status(502).json({ error: 'zernio_unavailable', detail: String(e) })
  }
})

router.patch('/:id', async (req, res) => {
  if (!db) {
    res.status(503).json({ error: 'db_unavailable' })
    return
  }

  const id = Number(req.params.id)

  if (!id || Number.isNaN(id)) {
    res.status(400).json({ error: 'invalid_id' })
    return
  }

  const [existing] = await db.select().from(teamMembers).where(eq(teamMembers.id, id))

  if (!existing) {
    res.status(404).json({ error: 'not_found' })
    return
  }

  const body = req.body ?? {}
  const nextRole = isValidRole(body.role) ? body.role : undefined

  if (body.role != null && nextRole === undefined) {
    res.status(400).json({ error: 'invalid_role' })
    return
  }

  const nextActive = typeof body.active === 'boolean' ? body.active : undefined

  const willDeactivate = nextActive === false
  const willChangeRoleAwayFromAdmin = nextRole !== undefined && nextRole !== 'admin'

  if (existing.role === 'admin' && existing.active && (willDeactivate || willChangeRoleAwayFromAdmin)) {
    const otherActiveAdmins = await db
      .select()
      .from(teamMembers)
      .where(and(eq(teamMembers.role, 'admin'), eq(teamMembers.active, true), ne(teamMembers.id, id)))

    if (otherActiveAdmins.length === 0) {
      res.status(400).json({ error: 'cannot_remove_last_admin' })
      return
    }
  }

  const updates: Partial<typeof teamMembers.$inferInsert> = {}

  if (nextRole !== undefined) updates.role = nextRole
  if (nextActive !== undefined) updates.active = nextActive
  if (typeof body.zernioProfileId === 'string') updates.zernioProfileId = body.zernioProfileId
  if (typeof body.zernioPhoneNumber === 'string') updates.zernioPhoneNumber = body.zernioPhoneNumber

  const [updated] = await db.update(teamMembers).set(updates).where(eq(teamMembers.id, id)).returning()

  res.json(updated)
})

router.delete('/:id', async (req, res) => {
  if (!db) {
    res.status(503).json({ error: 'db_unavailable' })
    return
  }

  const id = Number(req.params.id)

  if (!id || Number.isNaN(id)) {
    res.status(400).json({ error: 'invalid_id' })
    return
  }

  const [existing] = await db.select().from(teamMembers).where(eq(teamMembers.id, id))

  if (!existing) {
    res.status(404).json({ error: 'not_found' })
    return
  }

  if (existing.role === 'admin' && existing.active) {
    const otherActiveAdmins = await db
      .select()
      .from(teamMembers)
      .where(and(eq(teamMembers.role, 'admin'), eq(teamMembers.active, true), ne(teamMembers.id, id)))

    if (otherActiveAdmins.length === 0) {
      res.status(400).json({ error: 'cannot_remove_last_admin' })
      return
    }
  }

  const [dependentContacts, dependentConversations] = await Promise.all([
    db.select().from(contacts).where(eq(contacts.assignedTo, id)),
    db.select().from(conversations).where(eq(conversations.teamMemberId, id)),
  ])

  const counts = {
    contacts: dependentContacts.length,
    conversations: dependentConversations.length,
  }

  const hasDependents = counts.contacts + counts.conversations > 0
  // Con ?reassign=1 (o { reassign: true }) i record del membro passano all'admin che esegue
  // l'eliminazione, invece di bloccare con 409. Senza il flag manteniamo il guardrail.
  const reassign = req.query.reassign === '1' || req.query.reassign === 'true' || req.body?.reassign === true
  const adminId = req.teamMember!.id

  if (hasDependents && !reassign) {
    res.status(409).json({ error: 'has_dependent_records', counts })
    return
  }

  if (hasDependents && adminId === id) {
    // Riassegnare a se stessi il membro che si sta eliminando lascerebbe FK penzolanti.
    res.status(400).json({ error: 'cannot_reassign_to_self' })
    return
  }

  await db.transaction(async (tx) => {
    if (hasDependents) {
      await tx.update(contacts).set({ assignedTo: adminId }).where(eq(contacts.assignedTo, id))
      await tx.update(conversations).set({ teamMemberId: adminId }).where(eq(conversations.teamMemberId, id))
    }
    // Le sessioni di login referenziano il membro (FK): vanno rimosse o la delete fallisce per
    // chiunque abbia effettuato l'accesso almeno una volta.
    await tx.delete(sessions).where(eq(sessions.teamMemberId, id))
    await tx.delete(teamMemberNumbers).where(eq(teamMemberNumbers.teamMemberId, id))
    await tx.delete(teamMemberEmails).where(eq(teamMemberEmails.teamMemberId, id))
    await tx.delete(teamMembers).where(eq(teamMembers.id, id))
  })

  res.status(200).json({ ok: true, reassignedTo: hasDependents ? adminId : null })
})

router.get('/:id/numbers', async (req, res) => {
  if (!db) {
    res.status(503).json({ error: 'db_unavailable' })
    return
  }

  const id = Number(req.params.id)

  if (!id || Number.isNaN(id)) {
    res.status(400).json({ error: 'invalid_id' })
    return
  }

  const [existing] = await db.select().from(teamMembers).where(eq(teamMembers.id, id))

  if (!existing) {
    res.status(404).json({ error: 'not_found' })
    return
  }

  const rows = await db.select().from(teamMemberNumbers).where(eq(teamMemberNumbers.teamMemberId, id))

  const result = rows.map((row) => ({
    id: row.id,
    zernioProfileId: row.zernioProfileId,
    zernioPhoneNumber: row.zernioPhoneNumber,
    label: row.label,
    isActive: row.zernioProfileId === existing.zernioProfileId,
  }))

  res.json(result)
})

router.post('/:id/numbers', async (req, res) => {
  if (!db) {
    res.status(503).json({ error: 'db_unavailable' })
    return
  }

  const id = Number(req.params.id)

  if (!id || Number.isNaN(id)) {
    res.status(400).json({ error: 'invalid_id' })
    return
  }

  const [existing] = await db.select().from(teamMembers).where(eq(teamMembers.id, id))

  if (!existing) {
    res.status(404).json({ error: 'not_found' })
    return
  }

  const zernioProfileId = typeof req.body?.zernioProfileId === 'string' ? req.body.zernioProfileId.trim() : ''
  const zernioPhoneNumber = typeof req.body?.zernioPhoneNumber === 'string' ? req.body.zernioPhoneNumber.trim() : ''
  const label = typeof req.body?.label === 'string' ? req.body.label : undefined

  if (!zernioProfileId || !zernioPhoneNumber) {
    res.status(400).json({ error: 'invalid_input' })
    return
  }

  const [created] = await db
    .insert(teamMemberNumbers)
    .values({ teamMemberId: id, zernioProfileId, zernioPhoneNumber, label })
    .returning()

  let isActive = existing.zernioProfileId === created.zernioProfileId

  if (existing.zernioProfileId === null) {
    await db.update(teamMembers).set({ zernioProfileId, zernioPhoneNumber }).where(eq(teamMembers.id, id))
    isActive = true
  }

  res.status(201).json({
    id: created.id,
    zernioProfileId: created.zernioProfileId,
    zernioPhoneNumber: created.zernioPhoneNumber,
    label: created.label,
    isActive,
  })
})

router.post('/:id/numbers/:numberId/activate', async (req, res) => {
  if (!db) {
    res.status(503).json({ error: 'db_unavailable' })
    return
  }

  const id = Number(req.params.id)
  const numberId = Number(req.params.numberId)

  if (!id || Number.isNaN(id) || !numberId || Number.isNaN(numberId)) {
    res.status(400).json({ error: 'invalid_id' })
    return
  }

  const [existing] = await db.select().from(teamMembers).where(eq(teamMembers.id, id))

  if (!existing) {
    res.status(404).json({ error: 'not_found' })
    return
  }

  const [number] = await db
    .select()
    .from(teamMemberNumbers)
    .where(and(eq(teamMemberNumbers.id, numberId), eq(teamMemberNumbers.teamMemberId, id)))

  if (!number) {
    res.status(404).json({ error: 'not_found' })
    return
  }

  const [updated] = await db
    .update(teamMembers)
    .set({ zernioProfileId: number.zernioProfileId, zernioPhoneNumber: number.zernioPhoneNumber })
    .where(eq(teamMembers.id, id))
    .returning()

  res.json(updated)
})

router.delete('/:id/numbers/:numberId', async (req, res) => {
  if (!db) {
    res.status(503).json({ error: 'db_unavailable' })
    return
  }

  const id = Number(req.params.id)
  const numberId = Number(req.params.numberId)

  if (!id || Number.isNaN(id) || !numberId || Number.isNaN(numberId)) {
    res.status(400).json({ error: 'invalid_id' })
    return
  }

  const [existing] = await db.select().from(teamMembers).where(eq(teamMembers.id, id))

  if (!existing) {
    res.status(404).json({ error: 'not_found' })
    return
  }

  const [number] = await db
    .select()
    .from(teamMemberNumbers)
    .where(and(eq(teamMemberNumbers.id, numberId), eq(teamMemberNumbers.teamMemberId, id)))

  if (!number) {
    res.status(404).json({ error: 'not_found' })
    return
  }

  await db.delete(teamMemberNumbers).where(eq(teamMemberNumbers.id, numberId))

  if (existing.zernioProfileId === number.zernioProfileId) {
    await db.update(teamMembers).set({ zernioProfileId: null, zernioPhoneNumber: null }).where(eq(teamMembers.id, id))
  }

  // Se questo era l'ultimo numero collegato (e non restano conversazioni), i contatti ancora
  // assegnati a questa persona passano all'admin che ha fatto la pulizia.
  await reassignContactsIfOrphaned(db, id, req.teamMember!.id)

  res.status(200).json({ ok: true })
})

router.get('/:id/emails', async (req, res) => {
  if (!db) {
    res.status(503).json({ error: 'db_unavailable' })
    return
  }

  const id = Number(req.params.id)

  if (!id || Number.isNaN(id)) {
    res.status(400).json({ error: 'invalid_id' })
    return
  }

  const [existing] = await db.select().from(teamMembers).where(eq(teamMembers.id, id))

  if (!existing) {
    res.status(404).json({ error: 'not_found' })
    return
  }

  const rows = await db.select().from(teamMemberEmails).where(eq(teamMemberEmails.teamMemberId, id))

  res.json(rows.map((row) => ({ id: row.id, email: row.email, createdAt: row.createdAt })))
})

router.post('/:id/emails', async (req, res) => {
  if (!db) {
    res.status(503).json({ error: 'db_unavailable' })
    return
  }

  const id = Number(req.params.id)

  if (!id || Number.isNaN(id)) {
    res.status(400).json({ error: 'invalid_id' })
    return
  }

  const [existing] = await db.select().from(teamMembers).where(eq(teamMembers.id, id))

  if (!existing) {
    res.status(404).json({ error: 'not_found' })
    return
  }

  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : ''

  if (!isValidEmail(email)) {
    res.status(400).json({ error: 'invalid_email' })
    return
  }

  const [existingPrimary] = await db.select().from(teamMembers).where(eq(teamMembers.email, email))
  const [existingSecondary] = await db.select().from(teamMemberEmails).where(eq(teamMemberEmails.email, email))

  if (existingPrimary || existingSecondary) {
    res.status(409).json({ error: 'email_already_exists' })
    return
  }

  const [created] = await db.insert(teamMemberEmails).values({ teamMemberId: id, email }).returning()

  res.status(201).json({ id: created.id, email: created.email, createdAt: created.createdAt })
})

router.delete('/:id/emails/:emailId', async (req, res) => {
  if (!db) {
    res.status(503).json({ error: 'db_unavailable' })
    return
  }

  const id = Number(req.params.id)
  const emailId = Number(req.params.emailId)

  if (!id || Number.isNaN(id) || !emailId || Number.isNaN(emailId)) {
    res.status(400).json({ error: 'invalid_id' })
    return
  }

  const [email] = await db
    .select()
    .from(teamMemberEmails)
    .where(and(eq(teamMemberEmails.id, emailId), eq(teamMemberEmails.teamMemberId, id)))

  if (!email) {
    res.status(404).json({ error: 'not_found' })
    return
  }

  await db.delete(teamMemberEmails).where(eq(teamMemberEmails.id, emailId))

  res.status(200).json({ ok: true })
})

export default router
