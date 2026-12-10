import { createHash } from 'node:crypto'
import { Router } from 'express'
import { asc, desc, eq, sql } from 'drizzle-orm'
import { db } from '../../db/index'
import { contacts, conversations, messages, teamMembers } from '../../db/schema'
import { requireAuth } from '../../middleware/auth'
import { reassignContactsIfOrphaned } from '../../lib/contactReassignment'
import { normalizePhone } from '../../lib/phone'
import { describeZernioSendError } from '../../lib/zernioErrors'
import { openConversation, sendTemplateIntoThread, sendWhatsappMessage } from '../../zernio/client'
import { listTemplates } from '../../zernio/templates'

const router = Router()

router.use(requireAuth)

async function loadConversationForAccess(conversationId: number, teamMemberId: number, isAdmin: boolean) {
  if (!db) return null

  const [conversation] = await db.select().from(conversations).where(eq(conversations.id, conversationId))

  if (!conversation) return null
  if (!isAdmin && conversation.teamMemberId !== teamMemberId) return null

  return conversation
}

router.get('/', async (req, res) => {
  if (!db) {
    res.json([])
    return
  }

  const teamMember = req.teamMember!
  const isAdmin = teamMember.role === 'admin'

  const rows = await db
    .select({
      id: conversations.id,
      lastMessageAt: conversations.lastMessageAt,
      lastReadAt: conversations.lastReadAt,
      contactId: contacts.id,
      contactName: contacts.name,
      contactPhone: contacts.phone,
      ownerName: teamMembers.name,
    })
    .from(conversations)
    .innerJoin(contacts, eq(conversations.contactId, contacts.id))
    .innerJoin(teamMembers, eq(conversations.teamMemberId, teamMembers.id))
    .where(isAdmin ? undefined : eq(conversations.teamMemberId, teamMember.id))
    .orderBy(desc(conversations.lastMessageAt))

  // MAX(created_at) dei soli messaggi inbound, raggruppato per conversationId → per il pallino
  // "da leggere". Due query semplici + merge in JS invece di una subquery correlata.
  const lastInboundRows = await db
    .select({
      conversationId: messages.conversationId,
      lastInboundAt: sql<string>`max(${messages.createdAt})`,
    })
    .from(messages)
    .where(eq(messages.direction, 'inbound'))
    .groupBy(messages.conversationId)

  const lastInboundByConversationId = new Map<number, string>()
  for (const row of lastInboundRows) {
    if (row.lastInboundAt) {
      lastInboundByConversationId.set(row.conversationId, row.lastInboundAt)
    }
  }

  res.json(
    rows.map((row) => {
      const lastInboundMessageAt = lastInboundByConversationId.get(row.id) ?? null
      // "Da leggere" = c'è un inbound più recente dell'ultima apertura del thread (o non è mai
      // stato aperto e un inbound esiste già).
      const hasUnread = Boolean(
        lastInboundMessageAt && (!row.lastReadAt || new Date(lastInboundMessageAt).getTime() > row.lastReadAt.getTime()),
      )

      return {
        id: row.id,
        contact: {
          id: row.contactId,
          name: row.contactName,
          phone: row.contactPhone,
        },
        ownerName: row.ownerName,
        lastMessageAt: row.lastMessageAt,
        lastInboundMessageAt,
        hasUnread,
      }
    }),
  )
})

router.post('/', async (req, res) => {
  if (!db) {
    res.status(503).json({ error: 'db_unavailable' })
    return
  }

  const teamMember = req.teamMember!

  const contactPhoneRaw = typeof req.body?.contactPhone === 'string' ? req.body.contactPhone.trim() : ''
  const contactName = typeof req.body?.contactName === 'string' ? req.body.contactName.trim() : ''
  const templateName = typeof req.body?.templateName === 'string' ? req.body.templateName.trim() : ''
  const templateLanguage = typeof req.body?.templateLanguage === 'string' ? req.body.templateLanguage.trim() : ''
  const templateParams = Array.isArray(req.body?.templateParams)
    ? req.body.templateParams.filter((p: unknown): p is string => typeof p === 'string')
    : undefined

  if (!contactPhoneRaw) {
    res.status(400).json({ error: 'contact_phone_required' })
    return
  }

  if (!templateName) {
    res.status(400).json({ error: 'template_name_required' })
    return
  }

  if (!templateLanguage) {
    res.status(400).json({ error: 'template_language_required' })
    return
  }

  const [row] = await db.select().from(teamMembers).where(eq(teamMembers.id, teamMember.id))

  if (!row?.zernioProfileId) {
    res.status(409).json({ error: 'zernio_profile_not_configured' })
    return
  }

  const contactPhone = normalizePhone(contactPhoneRaw)

  // normalizePhone svuota gli input senza cifre: senza questo guard creeremmo un contatto con
  // phone '' e passeremmo un participantId vuoto a Zernio.
  if (!contactPhone) {
    res.status(400).json({ error: 'contact_phone_required' })
    return
  }

  const [existingContact] = await db.select().from(contacts).where(eq(contacts.phone, contactPhone))

  let contact = existingContact

  if (!contact) {
    try {
      ;[contact] = await db
        .insert(contacts)
        .values({
          name: contactName || contactPhone,
          phone: contactPhone,
          source: 'manual',
          status: 'new',
          assignedTo: teamMember.id,
        })
        .returning()
    } catch (e) {
      // Corsa con un'altra creazione dello stesso numero (unique index su phone): ricarichiamo
      // il contatto già creato invece di fallire — la deduplica vince.
      ;[contact] = await db.select().from(contacts).where(eq(contacts.phone, contactPhone))
      if (!contact) throw e
    }
  } else if (contact.assignedTo == null) {
    ;[contact] = await db
      .update(contacts)
      .set({ assignedTo: teamMember.id })
      .where(eq(contacts.id, contact.id))
      .returning()
  }

  try {
    const templates = await listTemplates(row.zernioProfileId)
    const matchingTemplate = templates.find((t) => t.name === templateName && t.language === templateLanguage)

    if (matchingTemplate && matchingTemplate.status !== 'APPROVED') {
      res.status(409).json({ error: 'template_not_approved', status: matchingTemplate.status })
      return
    }
  } catch (e) {
    // Se il controllo status fallisce (es. Zernio momentaneamente giù), non blocchiamo l'invio:
    // proseguiamo e lasciamo che sia openConversation a fallire con l'errore reale.
    console.error(`[conversations] verifica stato template fallita, procedo comunque: ${String(e)}`)
  }

  let zernioResult: { messageId: string; conversationId: string }

  try {
    zernioResult = await openConversation({
      accountId: row.zernioProfileId,
      participantId: contactPhone,
      templateName,
      templateLanguage,
      templateParams,
    })
  } catch (e) {
    console.error('[conversations] apertura conversazione Zernio fallita:', e)
    const described = describeZernioSendError(e)
    res.status(502).json({ error: 'zernio_error', code: described.code, message: described.message })
    return
  }

  const now = new Date()

  const [createdConversation] = await db
    .insert(conversations)
    .values({
      contactId: contact.id,
      teamMemberId: teamMember.id,
      zernioConversationId: zernioResult.conversationId,
      zernioAccountId: row.zernioProfileId,
      lastMessageAt: now,
    })
    .returning()

  await db.insert(messages).values({
    conversationId: createdConversation.id,
    direction: 'outbound',
    body: `[Template: ${templateName}]`,
    zernioMessageId: zernioResult.messageId,
    status: 'sent',
  })

  res.status(201).json({
    id: createdConversation.id,
    contact: {
      id: contact.id,
      name: contact.name,
      phone: contact.phone,
    },
    ownerName: teamMember.name,
    lastMessageAt: createdConversation.lastMessageAt,
  })
})

// Solo admin: un operatore non elimina le proprie chat, solo l'admin che deve poter ripulire
// numeri/conversazioni liberamente (ha comunque accesso a tutti i numeri).
router.delete('/:id', async (req, res) => {
  if (!db) {
    res.status(503).json({ error: 'db_unavailable' })
    return
  }

  const teamMember = req.teamMember!

  if (teamMember.role !== 'admin') {
    res.status(403).json({ error: 'forbidden' })
    return
  }

  const conversationId = Number(req.params.id)
  if (!conversationId || Number.isNaN(conversationId)) {
    res.status(400).json({ error: 'invalid_id' })
    return
  }

  const [conversation] = await db.select().from(conversations).where(eq(conversations.id, conversationId))
  if (!conversation) {
    res.status(404).json({ error: 'not_found' })
    return
  }

  await db.delete(messages).where(eq(messages.conversationId, conversationId))
  await db.delete(conversations).where(eq(conversations.id, conversationId))

  // Se questo era l'ultimo canale WhatsApp del proprietario (nessuna conversazione, nessun
  // numero rimasti), i suoi contatti ancora assegnati passano all'admin che ha fatto la pulizia.
  await reassignContactsIfOrphaned(db, conversation.teamMemberId, teamMember.id)

  res.status(200).json({ ok: true })
})

router.get('/:id/messages', async (req, res) => {
  if (!db) {
    res.json([])
    return
  }

  const conversationId = Number(req.params.id)
  const teamMember = req.teamMember!
  const isAdmin = teamMember.role === 'admin'

  const conversation = await loadConversationForAccess(conversationId, teamMember.id, isAdmin)

  if (!conversation) {
    res.status(403).json({ error: 'forbidden' })
    return
  }

  const rows = await db
    .select()
    .from(messages)
    .where(eq(messages.conversationId, conversationId))
    .orderBy(asc(messages.createdAt))

  // Aprire il thread lo segna come letto (fire-and-forget). SOLO se chi apre è il vero
  // assegnatario: lastReadAt è una colonna condivisa, un admin che sbircia non deve "consumare"
  // il pallino non letto dell'assegnatario reale.
  if (conversation.teamMemberId === teamMember.id) {
    db.update(conversations).set({ lastReadAt: new Date() }).where(eq(conversations.id, conversationId)).catch((e) => {
      console.error(`[conversations] aggiornamento lastReadAt fallito per la conversazione ${conversationId}:`, e)
    })
  }

  res.json(rows)
})

// Chiave di idempotenza per un invio. Il client genera un `clientMessageId` per ogni invio logico e lo
// riusa nei retry finché l'esito è ambiguo; la chiave include conversazione e testo, così un testo
// diverso con lo stesso id non produce 422 `idempotency_key_reused`. Senza id: nessuna chiave stabile.
export function sendIdempotencyKey(conversationId: number, clientMessageId: unknown, text: string): string | undefined {
  if (typeof clientMessageId !== 'string' || !clientMessageId.trim() || clientMessageId.length > 100) return undefined
  return `send-${createHash('sha256').update(JSON.stringify([conversationId, clientMessageId, text])).digest('hex')}`
}

router.post('/:id/messages', async (req, res) => {
  if (!db) {
    res.status(503).json({ error: 'db_unavailable' })
    return
  }

  const conversationId = Number(req.params.id)
  const teamMember = req.teamMember!
  const isAdmin = teamMember.role === 'admin'
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : ''
  const templateName = typeof req.body?.templateName === 'string' ? req.body.templateName.trim() : ''
  const templateLanguage = typeof req.body?.templateLanguage === 'string' ? req.body.templateLanguage.trim() : ''
  const templateParams = Array.isArray(req.body?.templateParams)
    ? req.body.templateParams.filter((p: unknown): p is string => typeof p === 'string')
    : undefined

  const isTemplatePath = Boolean(templateName)

  if (!text && !isTemplatePath) {
    res.status(400).json({ error: 'invalid_body' })
    return
  }

  if (isTemplatePath && !templateLanguage) {
    res.status(400).json({ error: 'invalid_body' })
    return
  }

  const conversation = await loadConversationForAccess(conversationId, teamMember.id, isAdmin)

  if (!conversation) {
    res.status(403).json({ error: 'forbidden' })
    return
  }

  if (!conversation.zernioConversationId) {
    res.status(409).json({ error: 'zernio_conversation_not_linked' })
    return
  }

  const [owner] = await db.select().from(teamMembers).where(eq(teamMembers.id, conversation.teamMemberId))

  if (!owner?.zernioProfileId) {
    res.status(409).json({ error: 'zernio_profile_not_configured' })
    return
  }

  let messageId: string

  try {
    messageId = isTemplatePath
      ? await sendTemplateIntoThread({
          zernioConversationId: conversation.zernioConversationId,
          fromZernioProfileId: owner.zernioProfileId,
          templateName,
          templateLanguage,
          templateParams,
        })
      : await sendWhatsappMessage({
          zernioConversationId: conversation.zernioConversationId,
          fromZernioProfileId: owner.zernioProfileId,
          text,
          idempotencyKey: sendIdempotencyKey(conversationId, req.body?.clientMessageId, text),
        })
  } catch (e) {
    console.error('[conversations] invio messaggio/template Zernio fallito:', e)
    const described = describeZernioSendError(e)
    res.status(502).json({ error: 'zernio_error', code: described.code, message: described.message })
    return
  }

  const now = new Date()

  const [created] = await db
    .insert(messages)
    .values({
      conversationId,
      direction: 'outbound',
      body: isTemplatePath ? `[Template: ${templateName}]` : text,
      zernioMessageId: messageId,
    })
    .returning()

  await db.update(conversations).set({ lastMessageAt: now }).where(eq(conversations.id, conversationId))

  res.status(201).json(created)
})

export default router
