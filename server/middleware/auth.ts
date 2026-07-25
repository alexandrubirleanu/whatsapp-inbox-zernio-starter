import type { NextFunction, Request, Response } from 'express'
import { eq } from 'drizzle-orm'
import { db } from '../db/index'
import { sessions, teamMembers } from '../db/schema'

export type AuthenticatedTeamMember = {
  id: number
  name: string
  email: string
  role: string
}

// Presente solo mentre un admin sta "visualizzando come" un altro account (cookie viewAs in
// routes/auth.ts): identifica l'admin REALE dietro la sessione, così le route possono
// distinguere "sono davvero questo membro" da "sto impersonando questo membro".
export type ImpersonationInfo = {
  adminId: number
  adminName: string
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      teamMember?: AuthenticatedTeamMember
      impersonation?: ImpersonationInfo
    }
  }
}

export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  // Express 4 non cattura automaticamente un reject in un handler async: senza questo try/catch
  // un errore DB transitorio qui restava non gestito e la richiesta si bloccava.
  try {
    const sessionId = req.signedCookies?.session as string | undefined

    if (!sessionId || !db) {
      res.status(401).json({ error: 'unauthorized' })
      return
    }

    const rows = await db
      .select({
        sessionExpiresAt: sessions.expiresAt,
        teamMemberId: teamMembers.id,
        teamMemberName: teamMembers.name,
        teamMemberEmail: teamMembers.email,
        teamMemberRole: teamMembers.role,
        teamMemberActive: teamMembers.active,
      })
      .from(sessions)
      .innerJoin(teamMembers, eq(sessions.teamMemberId, teamMembers.id))
      .where(eq(sessions.id, sessionId))

    const row = rows[0]

    if (!row || row.sessionExpiresAt.getTime() <= Date.now() || !row.teamMemberActive) {
      res.status(401).json({ error: 'unauthorized' })
      return
    }

    const realTeamMember: AuthenticatedTeamMember = {
      id: row.teamMemberId,
      name: row.teamMemberName,
      email: row.teamMemberEmail,
      role: row.teamMemberRole,
    }

    // "Visualizza come": solo un admin reale può attivarlo (cookie firmato, non manomettibile).
    // Se il cookie punta a un account valido, attivo e non admin, TUTTA l'app a valle vede
    // req.teamMember come quell'account — ogni check "role !== 'admin'" già esistente lo
    // restringe automaticamente alla visualizzazione limitata, senza duplicare logica.
    const viewAsRaw = req.signedCookies?.viewAs as string | undefined

    if (viewAsRaw && realTeamMember.role === 'admin') {
      const targetId = Number(viewAsRaw)

      if (targetId && !Number.isNaN(targetId)) {
        const [target] = await db.select().from(teamMembers).where(eq(teamMembers.id, targetId))

        if (target && target.active && target.role !== 'admin') {
          req.teamMember = { id: target.id, name: target.name, email: target.email, role: target.role }
          req.impersonation = { adminId: realTeamMember.id, adminName: realTeamMember.name }
          next()
          return
        }
      }
      // Cookie presente ma target non valido/non più attivo/diventato admin: ignora
      // silenziosamente e procedi con l'identità reale.
    }

    req.teamMember = realTeamMember
    next()
  } catch (e) {
    console.error(`[auth] requireAuth ha fallito su ${req.method} ${req.path}:`, e)
    res.status(500).json({ error: 'internal_error' })
  }
}
