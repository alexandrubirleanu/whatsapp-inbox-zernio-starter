import { eq } from 'drizzle-orm'
import { db as sharedDb } from './index'
import { teamMembers } from './schema'

// Crea il PRIMO admin se non esiste ancora nessun admin. Idempotente: no-op se un admin c'è già.
// Valori dall'ambiente: SEED_ADMIN_EMAIL (obbligatoria) + SEED_ADMIN_NAME (opzionale).
//
// Viene chiamata sia allo start del server (server/index.ts, così funziona anche quando il DB è
// raggiungibile SOLO dall'interno dell'host di deploy) sia da `npm run db:seed` per lo sviluppo.
export async function ensureSeedAdmin(db: NonNullable<typeof sharedDb>): Promise<void> {
  const email = process.env.SEED_ADMIN_EMAIL?.trim().toLowerCase()
  if (!email) {
    console.log('[seed] SEED_ADMIN_EMAIL non impostata: salto la creazione dell\'admin iniziale')
    return
  }

  const name = process.env.SEED_ADMIN_NAME?.trim() || 'Admin'

  const [existingAdmin] = await db.select().from(teamMembers).where(eq(teamMembers.role, 'admin'))
  if (existingAdmin) {
    console.log(`[seed] admin già presente (${existingAdmin.email}), nessuna azione`)
    return
  }

  // Se esiste già una persona con questa email (ma non admin), la promuoviamo ad admin invece
  // di creare un duplicato (l'email è unique).
  const [existingByEmail] = await db.select().from(teamMembers).where(eq(teamMembers.email, email))
  if (existingByEmail) {
    await db.update(teamMembers).set({ role: 'admin', active: true }).where(eq(teamMembers.id, existingByEmail.id))
    console.log(`[seed] promosso ad admin l'utente esistente ${email}`)
    return
  }

  const [created] = await db.insert(teamMembers).values({ name, email, role: 'admin', active: true }).returning()
  console.log(`[seed] admin iniziale creato: ${created.email} (accedi con questa email via magic link)`)
}

// Esecuzione diretta da CLI (`npm run db:seed`).
if (import.meta.url === `file://${process.argv[1]}`) {
  if (!sharedDb) {
    console.error('[seed] DATABASE_URL non impostata')
    process.exit(1)
  }
  ensureSeedAdmin(sharedDb)
    .then(() => process.exit(0))
    .catch((e) => {
      console.error('[seed] errore:', e)
      process.exit(1)
    })
}
