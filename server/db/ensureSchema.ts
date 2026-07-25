// Migrazione idempotente eseguita al BOOT del server: crea l'intero schema dell'inbox se
// non esiste già. Ogni statement è IF NOT EXISTS / EXCEPTION-guarded, quindi ri-eseguibile a
// ogni deploy senza effetti collaterali.
//
// Perché al boot e non con `drizzle-kit push`: su host come Railway il Postgres è spesso
// raggiungibile SOLO dalla rete interna (`*.railway.internal`), quindi un `push` da locale/CI
// fallisce (ENOTFOUND). Il servizio deployato invece ci arriva: applichiamo lo schema allo
// start. Per lo sviluppo locale funziona uguale (il tuo Postgres locale è raggiungibile).

type MinimalSql = { unsafe: (query: string) => Promise<unknown> }

const STATEMENTS: Array<{ label: string; sql: string }> = [
  // --- Enums (CREATE TYPE non supporta IF NOT EXISTS → DO block che ignora il duplicato) ---
  {
    label: 'role enum',
    sql: `DO $$ BEGIN CREATE TYPE "role" AS ENUM ('admin','manager','agent'); EXCEPTION WHEN duplicate_object THEN null; END $$`,
  },
  {
    label: 'contact_source enum',
    sql: `DO $$ BEGIN CREATE TYPE "contact_source" AS ENUM ('whatsapp','manual','import','other'); EXCEPTION WHEN duplicate_object THEN null; END $$`,
  },
  {
    label: 'contact_status enum',
    sql: `DO $$ BEGIN CREATE TYPE "contact_status" AS ENUM ('new','assigned','active','inactive'); EXCEPTION WHEN duplicate_object THEN null; END $$`,
  },
  {
    label: 'message_direction enum',
    sql: `DO $$ BEGIN CREATE TYPE "message_direction" AS ENUM ('inbound','outbound'); EXCEPTION WHEN duplicate_object THEN null; END $$`,
  },
  {
    label: 'message_status enum',
    sql: `DO $$ BEGIN CREATE TYPE "message_status" AS ENUM ('sent','delivered','read','failed'); EXCEPTION WHEN duplicate_object THEN null; END $$`,
  },
  {
    label: 'template_variable_field enum',
    sql: `DO $$ BEGIN CREATE TYPE "template_variable_field" AS ENUM ('name','email','phone','custom'); EXCEPTION WHEN duplicate_object THEN null; END $$`,
  },

  // --- Tables ---
  {
    label: 'team_members table',
    sql: `CREATE TABLE IF NOT EXISTS "team_members" (
      "id" serial PRIMARY KEY NOT NULL,
      "name" text NOT NULL,
      "email" text NOT NULL,
      "role" "role" DEFAULT 'agent' NOT NULL,
      "zernio_profile_id" text,
      "zernio_phone_number" text,
      "active" boolean DEFAULT true NOT NULL,
      "created_at" timestamp DEFAULT now() NOT NULL,
      CONSTRAINT "team_members_email_unique" UNIQUE ("email")
    )`,
  },
  {
    label: 'team_member_numbers table',
    sql: `CREATE TABLE IF NOT EXISTS "team_member_numbers" (
      "id" serial PRIMARY KEY NOT NULL,
      "team_member_id" integer NOT NULL,
      "zernio_profile_id" text NOT NULL,
      "zernio_phone_number" text NOT NULL,
      "label" text,
      "created_at" timestamp DEFAULT now() NOT NULL,
      CONSTRAINT "team_member_numbers_team_member_id_team_members_id_fk" FOREIGN KEY ("team_member_id") REFERENCES "team_members"("id")
    )`,
  },
  {
    label: 'team_member_emails table',
    sql: `CREATE TABLE IF NOT EXISTS "team_member_emails" (
      "id" serial PRIMARY KEY NOT NULL,
      "team_member_id" integer NOT NULL,
      "email" text NOT NULL,
      "created_at" timestamp DEFAULT now() NOT NULL,
      CONSTRAINT "team_member_emails_email_unique" UNIQUE ("email"),
      CONSTRAINT "team_member_emails_team_member_id_team_members_id_fk" FOREIGN KEY ("team_member_id") REFERENCES "team_members"("id")
    )`,
  },
  {
    label: 'contacts table',
    sql: `CREATE TABLE IF NOT EXISTS "contacts" (
      "id" serial PRIMARY KEY NOT NULL,
      "name" text NOT NULL,
      "first_name" text,
      "last_name" text,
      "phone" text NOT NULL,
      "email" text,
      "source" "contact_source" DEFAULT 'other' NOT NULL,
      "status" "contact_status" DEFAULT 'new' NOT NULL,
      "notes" text,
      "assigned_to" integer,
      "created_at" timestamp DEFAULT now() NOT NULL,
      CONSTRAINT "contacts_assigned_to_team_members_id_fk" FOREIGN KEY ("assigned_to") REFERENCES "team_members"("id")
    )`,
  },
  { label: 'contacts phone index', sql: `CREATE INDEX IF NOT EXISTS "contacts_phone_idx" ON "contacts" ("phone")` },
  { label: 'contacts assigned_to index', sql: `CREATE INDEX IF NOT EXISTS "contacts_assigned_to_idx" ON "contacts" ("assigned_to")` },
  { label: 'contacts phone unique (partial)', sql: `CREATE UNIQUE INDEX IF NOT EXISTS "contacts_phone_unique" ON "contacts" ("phone") WHERE "phone" <> ''` },
  { label: 'contacts email unique (partial)', sql: `CREATE UNIQUE INDEX IF NOT EXISTS "contacts_email_unique" ON "contacts" ("email") WHERE "email" IS NOT NULL` },
  {
    label: 'conversations table',
    sql: `CREATE TABLE IF NOT EXISTS "conversations" (
      "id" serial PRIMARY KEY NOT NULL,
      "contact_id" integer NOT NULL,
      "team_member_id" integer NOT NULL,
      "zernio_conversation_id" text,
      "zernio_account_id" text,
      "last_message_at" timestamp,
      "last_read_at" timestamp,
      "created_at" timestamp DEFAULT now() NOT NULL,
      CONSTRAINT "conversations_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "contacts"("id"),
      CONSTRAINT "conversations_team_member_id_team_members_id_fk" FOREIGN KEY ("team_member_id") REFERENCES "team_members"("id")
    )`,
  },
  { label: 'conversations contact_id index', sql: `CREATE INDEX IF NOT EXISTS "conversations_contact_id_idx" ON "conversations" ("contact_id")` },
  { label: 'conversations team_member_id index', sql: `CREATE INDEX IF NOT EXISTS "conversations_team_member_id_idx" ON "conversations" ("team_member_id")` },
  {
    label: 'messages table',
    sql: `CREATE TABLE IF NOT EXISTS "messages" (
      "id" serial PRIMARY KEY NOT NULL,
      "conversation_id" integer NOT NULL,
      "direction" "message_direction" NOT NULL,
      "body" text,
      "attachment_type" text,
      "attachment_url" text,
      "zernio_message_id" text,
      "status" "message_status" DEFAULT 'sent' NOT NULL,
      "status_detail" text,
      "created_at" timestamp DEFAULT now() NOT NULL,
      CONSTRAINT "messages_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id")
    )`,
  },
  { label: 'messages conversation_id index', sql: `CREATE INDEX IF NOT EXISTS "messages_conversation_id_idx" ON "messages" ("conversation_id")` },
  { label: 'messages zernio_message_id unique', sql: `CREATE UNIQUE INDEX IF NOT EXISTS "messages_zernio_message_id_unique" ON "messages" ("zernio_message_id")` },
  {
    label: 'magic_links table',
    sql: `CREATE TABLE IF NOT EXISTS "magic_links" (
      "id" serial PRIMARY KEY NOT NULL,
      "email" text NOT NULL,
      "token" text NOT NULL,
      "expires_at" timestamp NOT NULL,
      "used_at" timestamp,
      "created_at" timestamp DEFAULT now() NOT NULL,
      CONSTRAINT "magic_links_token_unique" UNIQUE ("token")
    )`,
  },
  {
    label: 'sessions table',
    sql: `CREATE TABLE IF NOT EXISTS "sessions" (
      "id" text PRIMARY KEY NOT NULL,
      "team_member_id" integer NOT NULL,
      "expires_at" timestamp NOT NULL,
      "created_at" timestamp DEFAULT now() NOT NULL,
      CONSTRAINT "sessions_team_member_id_team_members_id_fk" FOREIGN KEY ("team_member_id") REFERENCES "team_members"("id")
    )`,
  },
  {
    label: 'template_variable_mappings table',
    sql: `CREATE TABLE IF NOT EXISTS "template_variable_mappings" (
      "id" serial PRIMARY KEY NOT NULL,
      "template_name" text NOT NULL,
      "param_index" integer NOT NULL,
      "field" "template_variable_field" DEFAULT 'custom' NOT NULL,
      "created_at" timestamp DEFAULT now() NOT NULL,
      CONSTRAINT "template_variable_mappings_template_param_unique" UNIQUE ("template_name", "param_index")
    )`,
  },
]

export async function ensureSchema(client: MinimalSql): Promise<void> {
  for (const { label, sql } of STATEMENTS) {
    try {
      await client.unsafe(sql)
      console.log(`[db] ensureSchema OK: ${label}`)
    } catch (e) {
      // Best-effort: se un singolo statement fallisce logghiamo ma NON blocchiamo il boot.
      console.error(`[db] ensureSchema FALLITO su "${label}":`, (e as Error).message)
    }
  }
}
