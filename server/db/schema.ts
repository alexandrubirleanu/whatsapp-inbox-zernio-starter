import { pgTable, serial, text, integer, timestamp, boolean, pgEnum, index, uniqueIndex } from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'

// Ruoli: 'admin' vede tutto e gestisce team/numeri/template; 'manager' e 'agent' vedono solo
// le proprie conversazioni (visibilità piatta) e differiscono solo come etichetta. L'unico con
// poteri speciali è 'admin'. Rinominabili liberamente nel whitelabel.
export const roleEnum = pgEnum('role', ['admin', 'manager', 'agent'])

// Canale/origine del contatto. Set volutamente piccolo e generico.
export const contactSourceEnum = pgEnum('contact_source', ['whatsapp', 'manual', 'import', 'other'])
export const contactStatusEnum = pgEnum('contact_status', ['new', 'assigned', 'active', 'inactive'])
export const messageDirectionEnum = pgEnum('message_direction', ['inbound', 'outbound'])
export const messageStatusEnum = pgEnum('message_status', ['sent', 'delivered', 'read', 'failed'])
// A cosa corrisponde ogni segnaposto {{n}} di un template WhatsApp (autofill dal contatto).
export const templateVariableFieldEnum = pgEnum('template_variable_field', ['name', 'email', 'phone', 'custom'])

// Persone che accedono all'app (operatori dell'inbox). L'admin vede tutte le conversazioni
// di tutti i numeri; gli altri ruoli vedono solo le proprie. zernioProfileId/zernioPhoneNumber
// = il numero WhatsApp Zernio ATTIVO per l'invio di questa persona.
export const teamMembers = pgTable('team_members', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  role: roleEnum('role').notNull().default('agent'),
  zernioProfileId: text('zernio_profile_id'),
  zernioPhoneNumber: text('zernio_phone_number'),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at').notNull().defaultNow(),
})

// Numeri WhatsApp collegati a una persona (può averne più di uno). team_members.zernio_profile_id
// resta il numero ATTIVO per l'invio — "switch" = cambiare quale di questi è attivo.
export const teamMemberNumbers = pgTable('team_member_numbers', {
  id: serial('id').primaryKey(),
  teamMemberId: integer('team_member_id').notNull().references(() => teamMembers.id),
  zernioProfileId: text('zernio_profile_id').notNull(),
  zernioPhoneNumber: text('zernio_phone_number').notNull(),
  label: text('label'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
})

// Email aggiuntive con cui una persona può accedere allo STESSO account (sempre magic link).
export const teamMemberEmails = pgTable('team_member_emails', {
  id: serial('id').primaryKey(),
  teamMemberId: integer('team_member_id').notNull().references(() => teamMembers.id),
  email: text('email').notNull().unique(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
})

// Contatti: le persone con cui si conversa su WhatsApp. name è la fonte di verità usata
// ovunque (inbox, template); firstName/lastName sono solo per la UX di data-entry.
export const contacts = pgTable('contacts', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  firstName: text('first_name'),
  lastName: text('last_name'),
  phone: text('phone').notNull(),
  email: text('email'),
  source: contactSourceEnum('source').notNull().default('other'),
  status: contactStatusEnum('status').notNull().default('new'),
  notes: text('notes'),
  assignedTo: integer('assigned_to').references(() => teamMembers.id),
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, (table) => [
  index('contacts_phone_idx').on(table.phone),
  index('contacts_assigned_to_idx').on(table.assignedTo),
  // Un solo contatto per numero canonicalizzato (deduplica per telefono, oltre al
  // check applicativo). Parziale: più contatti possono legittimamente non avere numero.
  uniqueIndex('contacts_phone_unique').on(table.phone).where(sql`${table.phone} <> ''`),
  // Un solo contatto per email (solo email non nulle).
  uniqueIndex('contacts_email_unique').on(table.email).where(sql`${table.email} is not null`),
])

export const conversations = pgTable('conversations', {
  id: serial('id').primaryKey(),
  contactId: integer('contact_id').notNull().references(() => contacts.id),
  teamMemberId: integer('team_member_id').notNull().references(() => teamMembers.id),
  // ID conversazione lato Zernio (event.message.conversationId sul primo inbound): serve per
  // POST /v1/inbox/conversations/{conversationId}/messages quando si risponde (id nel path).
  zernioConversationId: text('zernio_conversation_id'),
  // accountId Zernio (event.account.accountId) su cui è arrivato/parte questo thread.
  zernioAccountId: text('zernio_account_id'),
  lastMessageAt: timestamp('last_message_at'),
  // Ultima volta che l'assegnatario ha aperto il thread. "Da leggere" = c'è un inbound più
  // recente di questo timestamp (o non è mai stato aperto e un inbound esiste già).
  lastReadAt: timestamp('last_read_at'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, (table) => [
  index('conversations_contact_id_idx').on(table.contactId),
  index('conversations_team_member_id_idx').on(table.teamMemberId),
])

export const messages = pgTable('messages', {
  id: serial('id').primaryKey(),
  conversationId: integer('conversation_id').notNull().references(() => conversations.id),
  direction: messageDirectionEnum('direction').notNull(),
  body: text('body'),
  // Allegato (immagine/video/gif/sticker/audio/file) — event.message.attachments[0] dal webhook.
  // L'URL può scadere lato Meta, non è garantito permanente.
  attachmentType: text('attachment_type'),
  attachmentUrl: text('attachment_url'),
  zernioMessageId: text('zernio_message_id'),
  status: messageStatusEnum('status').notNull().default('sent'),
  // Dettaglio leggibile del perché un messaggio è 'failed' (motivo tradotto dall'errore Meta).
  statusDetail: text('status_detail'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, (table) => [
  index('messages_conversation_id_idx').on(table.conversationId),
  // Unique nullable-safe: protegge da insert duplicati sullo stesso messaggio Zernio in caso di
  // redelivery del webhook (difesa in profondità, il codice ha già un check applicativo).
  uniqueIndex('messages_zernio_message_id_unique').on(table.zernioMessageId),
])

// Login passwordless: un magic link monouso per email, verificato server-side.
export const magicLinks = pgTable('magic_links', {
  id: serial('id').primaryKey(),
  email: text('email').notNull(),
  token: text('token').notNull().unique(),
  expiresAt: timestamp('expires_at').notNull(),
  usedAt: timestamp('used_at'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
})

export const sessions = pgTable('sessions', {
  id: text('id').primaryKey(),
  teamMemberId: integer('team_member_id').notNull().references(() => teamMembers.id),
  expiresAt: timestamp('expires_at').notNull(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
})

// I template WhatsApp vivono su Zernio/Meta; qui salviamo SOLO a cosa corrisponde ogni
// segnaposto {{n}} di un template (per nome, univoco su Meta), così in invio il valore si
// autocompila dal contatto. field='custom' = testo libero manuale (default).
export const templateVariableMappings = pgTable('template_variable_mappings', {
  id: serial('id').primaryKey(),
  templateName: text('template_name').notNull(),
  paramIndex: integer('param_index').notNull(),
  field: templateVariableFieldEnum('field').notNull().default('custom'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, (table) => [
  uniqueIndex('template_variable_mappings_template_param_unique').on(table.templateName, table.paramIndex),
])
