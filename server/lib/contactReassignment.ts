import { eq } from 'drizzle-orm'
import type { db as Db } from '../db/index'
import { contacts, conversations, teamMemberNumbers } from '../db/schema'

// Chiamata dopo aver eliminato una conversazione o un numero collegato: se il membro
// del team resta senza NESSUNA conversazione e senza NESSUN numero, i suoi contatti
// ancora assegnati a lui non sono piu' raggiungibili da nessuno (nessun canale WhatsApp
// residuo) — passano all'admin che ha eseguito l'eliminazione invece di restare
// assegnati a qualcuno che non puo' piu' scrivergli.
export async function reassignContactsIfOrphaned(db: NonNullable<typeof Db>, teamMemberId: number, adminId: number): Promise<void> {
  const [remainingConversation] = await db
    .select({ id: conversations.id })
    .from(conversations)
    .where(eq(conversations.teamMemberId, teamMemberId))
    .limit(1)
  if (remainingConversation) return

  const [remainingNumber] = await db
    .select({ id: teamMemberNumbers.id })
    .from(teamMemberNumbers)
    .where(eq(teamMemberNumbers.teamMemberId, teamMemberId))
    .limit(1)
  if (remainingNumber) return

  await db.update(contacts).set({ assignedTo: adminId }).where(eq(contacts.assignedTo, teamMemberId))
}
