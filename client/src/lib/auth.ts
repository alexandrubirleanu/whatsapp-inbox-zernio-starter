import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from './api'

export type TeamMember = {
  id: number
  name: string
  email: string
  role: string
}

export type ImpersonationInfo = {
  adminId: number
  adminName: string
}

export type UseSessionResult = {
  teamMember: TeamMember | null
  impersonation: ImpersonationInfo | null
  loading: boolean
  refresh: () => void
}

export function useSession(): UseSessionResult {
  const [teamMember, setTeamMember] = useState<TeamMember | null>(null)
  const [impersonation, setImpersonation] = useState<ImpersonationInfo | null>(null)
  const [loading, setLoading] = useState(true)
  const [nonce, setNonce] = useState(0)

  const refresh = useCallback(() => {
    setNonce((n) => n + 1)
  }, [])

  useEffect(() => {
    let cancelled = false
    setLoading(true)

    apiFetch('/api/auth/me')
      .then((r) => (r.ok ? r.json() : { teamMember: null, impersonation: null }))
      .then((data: { teamMember: TeamMember | null; impersonation: ImpersonationInfo | null }) => {
        if (!cancelled) {
          setTeamMember(data.teamMember ?? null)
          setImpersonation(data.impersonation ?? null)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setTeamMember(null)
          setImpersonation(null)
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [nonce])

  return { teamMember, impersonation, loading, refresh }
}

export async function logout(): Promise<void> {
  await apiFetch('/api/auth/logout', { method: 'POST' })
}

// Admin "visualizza come" un sub-account: dopo, ricarica la pagina cosi ogni
// fetch in corso nell'app riparte da zero con l'identita impersonata (piu
// robusto che affidarsi a un refresh() locale che altre pagine non vedrebbero).
export async function viewAs(teamMemberId: number): Promise<{ ok: boolean; error?: string }> {
  const res = await apiFetch(`/api/auth/view-as/${teamMemberId}`, { method: 'POST' })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) return { ok: false, error: body.error ?? `http_${res.status}` }
  return { ok: true }
}

// detail e' diagnostico (status HTTP + eventuale error del body, o il messaggio
// dell'eccezione di rete) — mostrato nel banner quando l'uscita fallisce, cosi la
// PROSSIMA volta che fallisce si vede subito il motivo reale invece di doverlo
// dedurre dai log server (qui non c'e' request logging).
export async function exitViewAs(): Promise<{ ok: boolean; detail?: string }> {
  try {
    const res = await apiFetch('/api/auth/view-as/exit', { method: 'POST' })
    if (res.ok) return { ok: true }
    const body = await res.json().catch(() => ({}))
    return { ok: false, detail: `HTTP ${res.status}${body?.error ? ` — ${body.error}` : ''}` }
  } catch (e) {
    return { ok: false, detail: e instanceof Error ? e.message : 'errore di rete' }
  }
}
