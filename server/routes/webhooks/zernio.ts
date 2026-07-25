import { Router } from 'express'
import { and, eq, isNull } from 'drizzle-orm'
import { db } from '../../db/index'
import { contacts, conversations, messages, teamMemberNumbers, teamMembers } from '../../db/schema'
import { pickNextConsultant } from '../../lib/assignment'
import { notifyLeadAssignment } from '../../lib/leadAssignmentNotification'
import { splitFullName } from '../../lib/name'
import { normalizePhone } from '../../lib/phone'
import { describeMetaErrorForStorage } from '../../lib/zernioErrors'
import { verifyZernioWebhook } from '../../zernio/verifyWebhook'

const router = Router()

type ZernioSender = {
  id: string
  contactId?: string
  name?: string
  phoneNumber?: string | null
  businessScopedUserId?: string
}

type ZernioAttachment = {
  type: string
  url: string
  payload?: Record<string, unknown>
}

type ZernioMessagePayload = {
  id: string
  conversationId: string
  platform: string
  platformMessageId: string
  direction: 'incoming' | 'outgoing'
  text: string | null
  attachments?: ZernioAttachment[]
  sender: ZernioSender
  sentAt: string
}

type ZernioAccountPayload = {
  accountId: string
  profileId: string
  platform: string
}

type ZernioWebhookEvent = {
  id: string
  event: string
  message?: ZernioMessagePayload
  conversation?: { id: string }
  account?: ZernioAccountPayload
  error?: { code?: string; title?: string; message?: string }
  timestamp: string
}

function resolvePhone(sender: ZernioSender): string | null {
  const raw = sender.phoneNumber ?? sender.businessScopedUserId ?? sender.id ?? null
  return raw ? normalizePhone(raw) : null
}

async function handleMessageReceived(event: ZernioWebhookEvent): Promise<void> {
  if (!db || !event.message || !event.account) return

  const { message, account } = event

  // Solo WhatsApp: Zernio inoltra sullo stesso webhook anche altri canali (Instagram, Facebook,
  // ecc.), ma qui gestiamo solo la messaggistica WhatsApp — un DM Instagram non deve creare un
  // Contatto (lì il sender non ha nemmeno un numero di telefono reale, solo un id piattaforma).
  if (message.platform?.toLowerCase() !== 'whatsapp') {
    console.warn('[zernio webhook] message.received ignorato, piattaforma non WhatsApp:', message.platform)
    return
  }

  let [owner] = await db.select().from(teamMembers).where(eq(teamMembers.zernioProfileId, account.accountId))

  if (!owner) {
    // Il numero potrebbe essere collegato alla persona ma non più quello ATTIVO per l'invio
    // (teamMembers.zernioProfileId può essere cambiato con uno "switch"): un messaggio in arrivo
    // su un numero non-attivo va comunque assegnato alla persona giusta.
    const [ownerViaNumber] = await db
      .select({ teamMember: teamMembers })
      .from(teamMemberNumbers)
      .innerJoin(teamMembers, eq(teamMemberNumbers.teamMemberId, teamMembers.id))
      .where(eq(teamMemberNumbers.zernioProfileId, account.accountId))

    owner = ownerViaNumber?.teamMember
  }

  if (!owner) {
    console.warn('[zernio webhook] nessun team member con zernioProfileId =', account.accountId)
    return
  }

  // Cerca PRIMA per zernioConversationId (stabile per lo stesso thread, indipendente da quale
  // campo del sender è popolato su un dato messaggio) — evita di ricreare contatto+conversazione
  // quando resolvePhone produce un valore diverso da un messaggio all'altro per la stessa
  // persona. Filtrato anche per zernioAccountId: l'id conversazione Zernio potrebbe non essere
  // univoco a livello globale, solo per account/numero.
  let [conversation] = await db
    .select()
    .from(conversations)
    .where(
      and(eq(conversations.zernioConversationId, message.conversationId), eq(conversations.zernioAccountId, account.accountId)),
    )

  let contact: typeof contacts.$inferSelect | undefined

  if (conversation) {
    ;[contact] = await db.select().from(contacts).where(eq(contacts.id, conversation.contactId))

    if (!contact) {
      console.warn('[zernio webhook] conversazione trovata ma contatto mancante, contactId =', conversation.contactId)
      return
    }
  } else {
    const phone = resolvePhone(message.sender)

    if (!phone) {
      console.warn('[zernio webhook] message.received senza identificativo telefono utilizzabile', event.id)
      return
    }

    ;[contact] = await db.select().from(contacts).where(eq(contacts.phone, phone))

    if (!contact) {
      const fullName = message.sender.name || phone
      const { firstName, lastName } = splitFullName(fullName)
      const [inserted] = await db
        .insert(contacts)
        .values({
          name: fullName,
          firstName,
          lastName,
          phone,
          source: 'whatsapp',
          status: 'new',
        })
        .returning()
      contact = inserted
    }

    if (contact.assignedTo === null) {
      const nextConsultantId = await pickNextConsultant(db)
      if (nextConsultantId !== null) {
        // Zernio consegna almeno-una-volta: due redelivery dello stesso evento potrebbero leggere
        // entrambe assignedTo=null. isNull() nel WHERE rende l'UPDATE un compare-and-swap atomico:
        // solo la richiesta che "vince" la race trova una riga da aggiornare (RETURNING non vuoto).
        const [updated] = await db
          .update(contacts)
          .set({ assignedTo: nextConsultantId, status: 'assigned' })
          .where(and(eq(contacts.id, contact.id), isNull(contacts.assignedTo)))
          .returning()

        if (updated) {
          contact = updated
          const [assignedMember] = await db.select().from(teamMembers).where(eq(teamMembers.id, nextConsultantId))
          if (assignedMember) {
            await notifyLeadAssignment(assignedMember, { name: contact.name, phone: contact.phone })
          }
        } else {
          const [current] = await db.select().from(contacts).where(eq(contacts.id, contact.id))
          if (current) contact = current
        }
      }
    }

    // Stessa persona, stesso owner, ma senza ancora uno zernioConversationId registrato:
    // controlliamo anche per contactId+teamMemberId prima di crearne una nuova.
    const [existingByContact] = await db
      .select()
      .from(conversations)
      .where(and(eq(conversations.contactId, contact.id), eq(conversations.teamMemberId, owner.id)))

    conversation = existingByContact
  }

  if (!conversation) {
    const [inserted] = await db
      .insert(conversations)
      .values({
        contactId: contact.id,
        teamMemberId: owner.id,
        zernioConversationId: message.conversationId,
        zernioAccountId: account.accountId,
        lastMessageAt: new Date(message.sentAt ?? event.timestamp),
      })
      .returning()
    conversation = inserted
  } else {
    await db
      .update(conversations)
      .set({
        lastMessageAt: new Date(event.timestamp),
        zernioConversationId: conversation.zernioConversationId ?? message.conversationId,
        zernioAccountId: account.accountId,
      })
      .where(eq(conversations.id, conversation.id))
  }

  const [existingMessage] = await db
    .select()
    .from(messages)
    .where(eq(messages.zernioMessageId, message.platformMessageId))

  if (existingMessage) {
    // Zernio consegna gli webhook almeno-una-volta: una ri-consegna dello stesso message.received
    // non deve duplicare la riga in messages.
    return
  }

  const attachment = message.attachments?.[0]

  await db.insert(messages).values({
    conversationId: conversation.id,
    direction: 'inbound',
    body: message.text,
    attachmentType: attachment?.type ?? null,
    attachmentUrl: attachment?.url ?? null,
    zernioMessageId: message.platformMessageId,
    status: 'sent',
  })
}

async function handleMessageStatus(event: ZernioWebhookEvent, status: 'delivered' | 'read' | 'failed'): Promise<void> {
  if (!db || !event.message) return

  const [existing] = await db
    .select()
    .from(messages)
    .where(eq(messages.zernioMessageId, event.message.platformMessageId))

  if (!existing) {
    console.warn('[zernio webhook] nessun messaggio locale per zernioMessageId =', event.message.platformMessageId)
    return
  }

  if (status === 'failed') {
    const detail = event.error ? describeMetaErrorForStorage(event.error) : 'Messaggio non recapitato da WhatsApp.'
    await db.update(messages).set({ status, statusDetail: detail }).where(eq(messages.id, existing.id))
    console.warn('[zernio webhook] message.failed', event.error?.code, event.error?.message, '→', detail)
  } else {
    // delivered/read: nessun motivo d'errore, azzeriamo eventuale detail residuo.
    await db.update(messages).set({ status, statusDetail: null }).where(eq(messages.id, existing.id))
  }
}

async function processEvent(event: ZernioWebhookEvent): Promise<void> {
  switch (event.event) {
    case 'message.received':
      await handleMessageReceived(event)
      break
    case 'message.delivered':
      await handleMessageStatus(event, 'delivered')
      break
    case 'message.read':
      await handleMessageStatus(event, 'read')
      break
    case 'message.failed':
      await handleMessageStatus(event, 'failed')
      break
    default:
      break
  }
}

router.post('/', (req, res) => {
  const rawBody = req.rawBody ? req.rawBody.toString('utf8') : JSON.stringify(req.body)
  const isValid = verifyZernioWebhook(rawBody, req.headers)

  if (!isValid) {
    res.status(401).send('invalid signature')
    return
  }

  // Rispondiamo 200 subito e processiamo in background: Zernio ritenta se non riceve un 2xx in
  // tempo, e non vogliamo tenere aperta la connessione mentre scriviamo su DB.
  res.status(200).send('ok')

  processEvent(req.body as ZernioWebhookEvent).catch((error) => {
    console.error('[zernio webhook] errore processando evento', req.body?.event, error)
  })
})

export default router
