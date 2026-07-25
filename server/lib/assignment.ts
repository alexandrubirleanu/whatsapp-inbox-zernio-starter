import { and, count, eq, isNotNull, max, ne } from 'drizzle-orm'
import type { db as Db } from '../db/index'
import { contacts, teamMembers } from '../db/schema'

// Round-robin per i nuovi contatti in arrivo: assegna a un membro attivo, NON admin, CON un
// numero WhatsApp già collegato (zernioProfileId non null) — altrimenti il contatto finirebbe
// assegnato a qualcuno che non può nemmeno scrivergli. Tra gli eleggibili sceglie chi ha meno
// contatti assegnati in totale; a parità, chi ha ricevuto l'ultimo contatto meno di recente.
// Ritorna null se non c'è nessun membro eleggibile (nessun non-admin attivo con numero collegato).
// excludeIds: membri da NON considerare (es. in una riassegnazione).
export async function pickNextConsultant(
  db: NonNullable<typeof Db>,
  excludeIds: number[] = [],
): Promise<number | null> {
  const eligibleMembers = (
    await db
      .select({ id: teamMembers.id })
      .from(teamMembers)
      .where(and(eq(teamMembers.active, true), ne(teamMembers.role, 'admin'), isNotNull(teamMembers.zernioProfileId)))
      .orderBy(teamMembers.id)
  ).filter((m) => !excludeIds.includes(m.id))

  if (eligibleMembers.length === 0) {
    return null
  }

  const assignmentStats = await db
    .select({
      assignedTo: contacts.assignedTo,
      total: count(contacts.id),
      lastAssignedAt: max(contacts.createdAt),
    })
    .from(contacts)
    .groupBy(contacts.assignedTo)

  const statsByMember = new Map<number, { total: number; lastAssignedAt: Date | null }>()
  for (const row of assignmentStats) {
    if (row.assignedTo !== null) {
      statsByMember.set(row.assignedTo, { total: row.total, lastAssignedAt: row.lastAssignedAt })
    }
  }

  let bestMemberId = eligibleMembers[0].id
  let bestStats = statsByMember.get(bestMemberId) ?? { total: 0, lastAssignedAt: null }

  for (const member of eligibleMembers.slice(1)) {
    const memberStats = statsByMember.get(member.id) ?? { total: 0, lastAssignedAt: null }

    const isFewerAssignments = memberStats.total < bestStats.total
    const isTieButLessRecent =
      memberStats.total === bestStats.total &&
      (memberStats.lastAssignedAt?.getTime() ?? 0) < (bestStats.lastAssignedAt?.getTime() ?? 0)

    if (isFewerAssignments || isTieButLessRecent) {
      bestMemberId = member.id
      bestStats = memberStats
    }
  }

  return bestMemberId
}
