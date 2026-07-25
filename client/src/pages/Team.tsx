import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { useSession, viewAs } from '../lib/auth'

type Role = 'admin' | 'manager' | 'agent'

type TeamMemberRow = {
  id: number
  name: string
  email: string
  role: Role
  zernioProfileId: string | null
  zernioPhoneNumber: string | null
  originContactId: number | null
  active: boolean
  createdAt: string
}

type ConnectedNumber = {
  accountId: string
  phoneNumber: string | null
  displayName: string | null
  profileId: string | null
  connectedAt: string | null
}

type SandboxNumber = {
  accountId: string
  phoneNumber?: string | null
  template?: string
}

type ProvisionedNumber = {
  socialAccountId?: string
  phoneNumber: string
  profileId?: { _id: string; name?: string } | null
}

type AvailableNumbersResponse = {
  numbers: ProvisionedNumber[]
  connected: ConnectedNumber[]
  sandbox: SandboxNumber | null
}

type AvailableNumberOption = {
  accountId: string
  phoneNumber: string
  label: string
}

type MemberNumberRow = {
  id: number
  zernioProfileId: string
  zernioPhoneNumber: string
  label: string | null
  isActive: boolean
}

type MemberEmailRow = {
  id: number
  email: string
  createdAt: string
}

type DependentCounts = {
  contacts: number
  conversations: number
}

const ROLE_LABELS: Record<Role, string> = {
  agent: 'Operatore',
  manager: 'Manager',
  admin: 'Admin',
}

const ROLE_OPTIONS: Role[] = ['agent', 'manager', 'admin']

function errorMessage(code: string): string {
  switch (code) {
    case 'email_already_exists':
      return "Esiste già una persona con questa email."
    case 'invalid_role':
      return 'Ruolo non valido.'
    case 'cannot_remove_last_admin':
      return "Non puoi disattivare, degradare o eliminare l'ultimo admin attivo."
    case 'invalid_input':
      return 'Nome o email non validi.'
    case 'invalid_email':
      return 'Email non valida.'
    case 'not_found':
      return 'Persona non trovata.'
    case 'forbidden':
      return 'Sezione riservata agli amministratori.'
    case 'cannot_view_as_admin':
      return 'Non puoi visualizzare come un altro admin.'
    default:
      return `Errore: ${code}`
  }
}

export default function Team() {
  const { teamMember, loading: sessionLoading } = useSession()
  const isAdmin = teamMember?.role === 'admin'

  const [members, setMembers] = useState<TeamMemberRow[]>([])
  const [loading, setLoading] = useState(true)
  const [banner, setBanner] = useState<string | null>(null)
  const [infoBanner, setInfoBanner] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<number | null>(null)

  const [availableNumbers, setAvailableNumbers] = useState<AvailableNumberOption[]>([])
  const [numberSelection, setNumberSelection] = useState<Record<number, string>>({})

  const [memberNumbers, setMemberNumbers] = useState<Record<number, MemberNumberRow[]>>({})
  const [numbersLoading, setNumbersLoading] = useState<Record<number, boolean>>({})
  const [numberBusy, setNumberBusy] = useState<number | null>(null)

  const [memberEmails, setMemberEmails] = useState<Record<number, MemberEmailRow[]>>({})
  const [emailsLoading, setEmailsLoading] = useState<Record<number, boolean>>({})
  const [emailBusy, setEmailBusy] = useState<number | null>(null)
  const [emailInput, setEmailInput] = useState<Record<number, string>>({})

  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<Role>('agent')
  const [creating, setCreating] = useState(false)

  // Solo un pannello "Dettagli e numeri" e un menu azioni aperti alla volta: la Rubrica
  // aveva prima tutto sempre espanso, qui l'espansione e' on-demand per riga.
  const [expandedId, setExpandedId] = useState<number | null>(null)
  const [menuOpenId, setMenuOpenId] = useState<number | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (menuOpenId === null) return
    function handleClickOutside(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpenId(null)
      }
    }
    function handleEscape(e: KeyboardEvent) {
      if (e.key === 'Escape') setMenuOpenId(null)
    }
    document.addEventListener('mousedown', handleClickOutside)
    document.addEventListener('keydown', handleEscape)
    return () => {
      document.removeEventListener('mousedown', handleClickOutside)
      document.removeEventListener('keydown', handleEscape)
    }
  }, [menuOpenId])

  async function loadMembers() {
    setLoading(true)
    try {
      const res = await fetch('/api/team', { credentials: 'include' })
      if (!res.ok) {
        const body = await res.json().catch(() => ({ error: `http_${res.status}` }))
        throw new Error(body.error ?? `http_${res.status}`)
      }
      const data: TeamMemberRow[] = await res.json()
      setMembers(data)
    } catch (e) {
      setBanner(errorMessage(String(e instanceof Error ? e.message : e)))
    } finally {
      setLoading(false)
    }
  }

  async function loadAvailableNumbers() {
    try {
      const res = await fetch('/api/team/available-numbers', { credentials: 'include' })
      if (!res.ok) return
      const data: AvailableNumbersResponse = await res.json()

      const connectedOptions: AvailableNumberOption[] = data.connected
        .filter((c) => c.phoneNumber)
        .map((c) => ({
          accountId: c.accountId,
          phoneNumber: c.phoneNumber as string,
          label: `${c.displayName || c.phoneNumber} · ${c.accountId}`,
        }))

      const connectedAccountIds = new Set(connectedOptions.map((o) => o.accountId))

      const provisionedOptions: AvailableNumberOption[] = data.numbers
        .filter((n) => n.socialAccountId && n.phoneNumber && !connectedAccountIds.has(n.socialAccountId))
        .map((n) => ({
          accountId: n.socialAccountId as string,
          phoneNumber: n.phoneNumber,
          label: `${n.profileId?.name || n.phoneNumber} · ${n.socialAccountId}`,
        }))

      const options: AvailableNumberOption[] = [
        ...connectedOptions,
        ...provisionedOptions,
        ...(data.sandbox && data.sandbox.phoneNumber
          ? [
              {
                accountId: data.sandbox.accountId,
                phoneNumber: data.sandbox.phoneNumber,
                label: `Sandbox · ${data.sandbox.phoneNumber} · ${data.sandbox.accountId}`,
              },
            ]
          : []),
      ]

      setAvailableNumbers(options)
    } catch {
      // Selettore numeri non critico: se Zernio non risponde, la lista resta vuota.
    }
  }

  async function loadMemberNumbers(memberId: number) {
    setNumbersLoading((prev) => ({ ...prev, [memberId]: true }))
    try {
      const res = await fetch(`/api/team/${memberId}/numbers`, { credentials: 'include' })
      if (!res.ok) return
      const data: MemberNumberRow[] = await res.json()
      setMemberNumbers((prev) => ({ ...prev, [memberId]: data }))
    } catch {
      // Non critico: lasciamo la lista vuota, l'utente può riprovare espandendo di nuovo.
    } finally {
      setNumbersLoading((prev) => ({ ...prev, [memberId]: false }))
    }
  }

  async function loadMemberEmails(memberId: number) {
    setEmailsLoading((prev) => ({ ...prev, [memberId]: true }))
    try {
      const res = await fetch(`/api/team/${memberId}/emails`, { credentials: 'include' })
      if (!res.ok) return
      const data: MemberEmailRow[] = await res.json()
      setMemberEmails((prev) => ({ ...prev, [memberId]: data }))
    } catch {
      // Non critico: lasciamo la lista vuota, l'utente può riprovare espandendo di nuovo.
    } finally {
      setEmailsLoading((prev) => ({ ...prev, [memberId]: false }))
    }
  }

  useEffect(() => {
    if (isAdmin) {
      loadMembers()
      loadAvailableNumbers()
    }
  }, [isAdmin])

  useEffect(() => {
    if (!isAdmin || members.length === 0) return
    for (const member of members) {
      if (!(member.id in memberNumbers)) {
        loadMemberNumbers(member.id)
      }
      if (!(member.id in memberEmails)) {
        loadMemberEmails(member.id)
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAdmin, members])

  async function patchMember(id: number, updates: Record<string, unknown>) {
    setBusyId(id)
    try {
      const res = await fetch(`/api/team/${id}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updates),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(body.error ?? `http_${res.status}`)
      }
      const updated: TeamMemberRow = body
      setMembers((prev) => prev.map((m) => (m.id === updated.id ? updated : m)))
      setBanner(null)
    } catch (e) {
      setBanner(errorMessage(String(e instanceof Error ? e.message : e)))
    } finally {
      setBusyId(null)
    }
  }

  async function handleDelete(member: TeamMemberRow, reassign = false) {
    if (!reassign && !window.confirm(`Eliminare ${member.name} definitivamente?`)) return

    setBusyId(member.id)
    try {
      const res = await fetch(`/api/team/${member.id}${reassign ? '?reassign=1' : ''}`, {
        method: 'DELETE',
        credentials: 'include',
      })
      const body = await res.json().catch(() => ({}))

      if (res.status === 409 && body.error === 'has_dependent_records') {
        const counts: DependentCounts = body.counts
        // Invece di limitarci a rifiutare: proponiamo di riassegnare tutto all'admin
        // (te) e procedere. Un solo click, niente disattivazione forzata.
        const ok = window.confirm(
          `${member.name} ha ${counts.contacts} contatti e ${counts.conversations} conversazioni assegnate.\n\nRiassegnare tutto al tuo account admin ed eliminarla comunque?`,
        )
        if (ok) {
          await handleDelete(member, true)
        }
        return
      }

      if (!res.ok) {
        throw new Error(body.error ?? `http_${res.status}`)
      }

      setMembers((prev) => prev.filter((m) => m.id !== member.id))
      setMemberNumbers((prev) => {
        const next = { ...prev }
        delete next[member.id]
        return next
      })
      setBanner(null)
    } catch (e) {
      setBanner(errorMessage(String(e instanceof Error ? e.message : e)))
    } finally {
      setBusyId(null)
    }
  }

  // Reindirizza a /inbox dopo l'attivazione: la vista impersonata parte sempre
  // dall'Inbox, coerente con dove atterra un consulente reale al login.
  async function handleChangeRole(member: TeamMemberRow, nextRole: Role) {
    if (nextRole === member.role) return

    const isSelf = teamMember?.id === member.id
    const confirmMessage = isSelf
      ? `Stai per cambiare il TUO ruolo da ${ROLE_LABELS[member.role]} a ${ROLE_LABELS[nextRole]}. Continuare?`
      : `Cambiare il ruolo di ${member.name} da ${ROLE_LABELS[member.role]} a ${ROLE_LABELS[nextRole]}?`

    if (!window.confirm(confirmMessage)) return

    await patchMember(member.id, { role: nextRole })
  }

  async function handleViewAs(member: TeamMemberRow) {
    setBusyId(member.id)
    try {
      const result = await viewAs(member.id)
      if (!result.ok) {
        setBanner(errorMessage(result.error ?? 'unknown_error'))
        return
      }
      window.location.assign('/inbox')
    } finally {
      setBusyId(null)
    }
  }

  function toggleExpand(memberId: number) {
    setExpandedId((prev) => (prev === memberId ? null : memberId))
  }

  async function handleCreate(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!name.trim() || !email.trim() || creating) return

    setCreating(true)
    try {
      const res = await fetch('/api/team', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.trim(), email: email.trim(), role }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(body.error ?? `http_${res.status}`)
      }
      const created: TeamMemberRow = body
      setMembers((prev) => [...prev, created])
      setName('')
      setEmail('')
      setRole('agent')
      setBanner(null)
      setInfoBanner('Persona creata, le abbiamo inviato una email con le istruzioni di accesso.')
    } catch (e) {
      setBanner(errorMessage(String(e instanceof Error ? e.message : e)))
    } finally {
      setCreating(false)
    }
  }

  async function handleActivateNumber(memberId: number, numberId: number) {
    setNumberBusy(numberId)
    try {
      const res = await fetch(`/api/team/${memberId}/numbers/${numberId}/activate`, {
        method: 'POST',
        credentials: 'include',
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(body.error ?? `http_${res.status}`)
      }
      const updated: TeamMemberRow = body
      setMembers((prev) => prev.map((m) => (m.id === updated.id ? updated : m)))
      await loadMemberNumbers(memberId)
      setBanner(null)
    } catch (e) {
      setBanner(errorMessage(String(e instanceof Error ? e.message : e)))
    } finally {
      setNumberBusy(null)
    }
  }

  async function handleRemoveNumber(memberId: number, numberId: number) {
    setNumberBusy(numberId)
    try {
      const res = await fetch(`/api/team/${memberId}/numbers/${numberId}`, {
        method: 'DELETE',
        credentials: 'include',
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(body.error ?? `http_${res.status}`)
      }
      await loadMemberNumbers(memberId)
      await loadMembers()
      setBanner(null)
    } catch (e) {
      setBanner(errorMessage(String(e instanceof Error ? e.message : e)))
    } finally {
      setNumberBusy(null)
    }
  }

  async function handleLinkNumber(memberId: number) {
    const accountId = numberSelection[memberId]
    if (!accountId) return
    const option = availableNumbers.find((n) => n.accountId === accountId)
    if (!option) return

    setBusyId(memberId)
    try {
      const res = await fetch(`/api/team/${memberId}/numbers`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ zernioProfileId: option.accountId, zernioPhoneNumber: option.phoneNumber }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(body.error ?? `http_${res.status}`)
      }
      setNumberSelection((prev) => ({ ...prev, [memberId]: '' }))
      await loadMemberNumbers(memberId)
      await loadMembers()
      setBanner(null)
    } catch (e) {
      setBanner(errorMessage(String(e instanceof Error ? e.message : e)))
    } finally {
      setBusyId(null)
    }
  }

  async function handleAddEmail(memberId: number) {
    const value = (emailInput[memberId] ?? '').trim()
    if (!value) return

    setBusyId(memberId)
    try {
      const res = await fetch(`/api/team/${memberId}/emails`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: value }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(body.error ?? `http_${res.status}`)
      }
      setEmailInput((prev) => ({ ...prev, [memberId]: '' }))
      await loadMemberEmails(memberId)
      setBanner(null)
    } catch (e) {
      setBanner(errorMessage(String(e instanceof Error ? e.message : e)))
    } finally {
      setBusyId(null)
    }
  }

  async function handleRemoveEmail(memberId: number, emailId: number) {
    setEmailBusy(emailId)
    try {
      const res = await fetch(`/api/team/${memberId}/emails/${emailId}`, {
        method: 'DELETE',
        credentials: 'include',
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(body.error ?? `http_${res.status}`)
      }
      await loadMemberEmails(memberId)
      setBanner(null)
    } catch (e) {
      setBanner(errorMessage(String(e instanceof Error ? e.message : e)))
    } finally {
      setEmailBusy(null)
    }
  }

  if (sessionLoading) {
    return (
      <main style={{ maxWidth: 900, margin: '2rem auto', padding: '0 1.5rem' }}>
        <p style={{ color: 'var(--ui-steel)' }}>Caricamento…</p>
      </main>
    )
  }

  if (!isAdmin) {
    return (
      <main style={{ maxWidth: 900, margin: '2rem auto', padding: '0 1.5rem' }}>
        <div style={{ marginBottom: '2rem' }}>
          <p className="ui-kicker" style={{ marginBottom: '0.35rem' }}>
            Team
          </p>
          <h1 style={{ fontSize: '1.75rem' }}>Gestione Team</h1>
        </div>
        <p style={{ color: 'var(--ui-steel)' }}>Sezione riservata agli amministratori.</p>
      </main>
    )
  }

  return (
    <main style={{ maxWidth: 900, margin: '2rem auto', padding: '0 1.5rem' }}>
      <div style={{ marginBottom: '2rem' }}>
        <p className="ui-kicker" style={{ marginBottom: '0.35rem' }}>
          Team
        </p>
        <h1 style={{ fontSize: '1.75rem' }}>Gestione Team</h1>
        <p style={{ color: 'var(--ui-steel)', marginTop: '0.35rem' }}>
          Aggiungi persone, gestisci ruoli e collega i numeri WhatsApp Zernio.
        </p>
      </div>

      {banner && (
        <div
          className="ui-card"
          style={{ padding: '0.85rem 1.1rem', marginBottom: '1.5rem', borderColor: 'var(--ui-danger-text)', color: 'var(--ui-danger-text)' }}
        >
          {banner}
        </div>
      )}

      {infoBanner && !banner && (
        <div className="ui-card" style={{ padding: '0.85rem 1.1rem', marginBottom: '1.5rem' }}>
          {infoBanner}
        </div>
      )}

      {/* Azione centrale della pagina: aggiungere una persona. Sta in cima, non in
          fondo, ed e' l'unico bottone a piena intensita' (ui-btn-primary) della pagina.
          Sfondo mint tenue (non bianco) per farla leggere come modulo "in brand",
          non un box bianco con solo un bordo verde. */}
      <div className="ui-card" style={{ padding: '1.25rem', marginBottom: '2rem', background: 'var(--ui-foam)', border: '1px solid var(--ui-accent)' }}>
        <p className="ui-kicker" style={{ marginBottom: '0.85rem' }}>
          + Aggiungi persona
        </p>

        <form onSubmit={handleCreate} style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div style={{ flex: '1 1 200px' }}>
            <label htmlFor="member-name" style={{ display: 'block', marginBottom: '0.4rem', fontSize: '0.85rem', color: 'var(--ui-steel)' }}>
              Nome
            </label>
            <input
              id="member-name"
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Nome e cognome"
              className="ui-input"
            />
          </div>

          <div style={{ flex: '1 1 220px' }}>
            <label htmlFor="member-email" style={{ display: 'block', marginBottom: '0.4rem', fontSize: '0.85rem', color: 'var(--ui-steel)' }}>
              Email
            </label>
            <input
              id="member-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="nome@esempio.it"
              className="ui-input"
            />
          </div>

          <div style={{ flex: '1 1 140px' }}>
            <label htmlFor="member-role" style={{ display: 'block', marginBottom: '0.4rem', fontSize: '0.85rem', color: 'var(--ui-steel)' }}>
              Ruolo
            </label>
            <select id="member-role" value={role} onChange={(e) => setRole(e.target.value as Role)} className="ui-input">
              {ROLE_OPTIONS.map((r) => (
                <option key={r} value={r}>
                  {ROLE_LABELS[r]}
                </option>
              ))}
            </select>
          </div>

          <button
            type="submit"
            disabled={creating}
            className="ui-btn ui-btn-primary"
            style={{ opacity: creating ? 0.7 : 1 }}
          >
            {creating ? 'Creazione in corso…' : 'Aggiungi persona'}
          </button>
        </form>
      </div>

      {loading && <p style={{ color: 'var(--ui-steel)' }}>Caricamento…</p>}

      {!loading && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
          <p className="ui-kicker" style={{ marginBottom: '0.25rem' }}>
            Persone in team
          </p>

          {members.length === 0 && <p style={{ color: 'var(--ui-steel)' }}>Nessuna persona in team.</p>}

          {members.map((member) => {
            const numbers = memberNumbers[member.id] ?? []
            const isNumbersLoading = numbersLoading[member.id]
            const isExpanded = expandedId === member.id
            const isMenuOpen = menuOpenId === member.id

            return (
              <div key={member.id} className="ui-card ui-card-static" style={{ padding: '1rem 1.25rem' }}>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '1rem',
                    flexWrap: 'wrap',
                  }}
                >
                  <div>
                    <p style={{ fontWeight: 600, margin: 0 }}>{member.name}</p>
                    <p style={{ margin: '0.2rem 0 0', fontSize: '0.9rem', color: 'var(--ui-steel)' }}>{member.email}</p>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                    <select
                      className="ui-input"
                      style={{ width: 'auto', padding: '0.35rem 0.6rem', fontSize: '0.8rem' }}
                      value={member.role}
                      disabled={busyId === member.id}
                      onChange={(e) => handleChangeRole(member, e.target.value as Role)}
                      title="Cambia il ruolo di questa persona"
                    >
                      {ROLE_OPTIONS.map((r) => (
                        <option key={r} value={r}>
                          {ROLE_LABELS[r]}
                        </option>
                      ))}
                    </select>

                    <span
                      className="ui-pill"
                      style={
                        !member.active
                          ? { background: 'transparent', border: 'var(--ui-border-hairline)', color: 'var(--ui-steel)' }
                          : undefined
                      }
                    >
                      {member.active ? 'Attivo' : 'Disattivo'}
                    </span>

                    <button type="button" className="ui-row-toggle" onClick={() => toggleExpand(member.id)} aria-expanded={isExpanded}>
                      Dettagli e numeri
                      <svg
                        width="10"
                        height="10"
                        viewBox="0 0 12 12"
                        fill="none"
                        style={{ transform: isExpanded ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s ease' }}
                      >
                        <path d="M2.5 4.5L6 8L9.5 4.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    </button>

                    <div ref={isMenuOpen ? menuRef : undefined} style={{ position: 'relative' }}>
                      <button
                        type="button"
                        className="ui-icon-btn"
                        onClick={() => setMenuOpenId(isMenuOpen ? null : member.id)}
                        aria-haspopup="true"
                        aria-expanded={isMenuOpen}
                        title="Altre azioni"
                      >
                        <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
                          <circle cx="8" cy="3.2" r="1.4" />
                          <circle cx="8" cy="8" r="1.4" />
                          <circle cx="8" cy="12.8" r="1.4" />
                        </svg>
                      </button>

                      {isMenuOpen && (
                        <div
                          className="ui-card ui-card-static"
                          role="menu"
                          style={{ position: 'absolute', right: 0, top: 'calc(100% + 0.35rem)', zIndex: 10, minWidth: 180, padding: '0.35rem' }}
                        >
                          {member.role !== 'admin' && member.active && (
                            <button
                              type="button"
                              role="menuitem"
                              className="ui-menu-item"
                              disabled={busyId === member.id}
                              onClick={() => {
                                setMenuOpenId(null)
                                handleViewAs(member)
                              }}
                              title="Visualizza l'app come la vedrebbe questa persona, con le funzioni limitate al suo ruolo"
                            >
                              Visualizza come
                            </button>
                          )}

                          <button
                            type="button"
                            role="menuitem"
                            className="ui-menu-item"
                            disabled={busyId === member.id}
                            onClick={() => {
                              setMenuOpenId(null)
                              patchMember(member.id, { active: !member.active })
                            }}
                          >
                            {member.active ? 'Disattiva' : 'Attiva'}
                          </button>

                          <button
                            type="button"
                            role="menuitem"
                            className="ui-menu-item ui-menu-item-danger"
                            disabled={busyId === member.id}
                            onClick={() => {
                              setMenuOpenId(null)
                              handleDelete(member)
                            }}
                          >
                            Elimina
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {isExpanded && (
                  <div
                    style={{
                      marginTop: '1rem',
                      paddingTop: '1rem',
                      borderTop: 'var(--ui-border-hairline)',
                    }}
                  >
                    <p className="ui-kicker" style={{ marginBottom: '0.6rem' }}>
                      Numeri collegati
                    </p>

                    {isNumbersLoading && <p style={{ color: 'var(--ui-steel)', fontSize: '0.9rem' }}>Caricamento numeri…</p>}

                    {!isNumbersLoading && numbers.length === 0 && (
                      <p style={{ color: 'var(--ui-steel)', fontSize: '0.9rem', marginBottom: '0.75rem' }}>
                        Nessun numero collegato.
                      </p>
                    )}

                    {!isNumbersLoading && numbers.length > 0 && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginBottom: '0.75rem' }}>
                        {numbers.map((n) => (
                          <div
                            key={n.id}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: '0.6rem',
                              flexWrap: 'wrap',
                            }}
                          >
                            <span className="ui-pill" style={{ fontFamily: 'var(--ui-font-mono)' }}>
                              {n.zernioPhoneNumber}
                            </span>

                            {n.label && (
                              <span style={{ fontSize: '0.85rem', color: 'var(--ui-steel)' }}>{n.label}</span>
                            )}

                            {n.isActive ? (
                              <span className="ui-pill">Attivo</span>
                            ) : (
                              <button
                                type="button"
                                className="ui-btn-soft"
                                disabled={numberBusy === n.id}
                                onClick={() => handleActivateNumber(member.id, n.id)}
                                style={{ opacity: numberBusy === n.id ? 0.6 : 1 }}
                              >
                                Usa questo
                              </button>
                            )}

                            <button
                              type="button"
                              className="ui-btn-soft ui-btn-soft-danger"
                              disabled={numberBusy === n.id}
                              onClick={() => handleRemoveNumber(member.id, n.id)}
                              style={{ opacity: numberBusy === n.id ? 0.6 : 1 }}
                            >
                              Elimina
                            </button>
                          </div>
                        ))}
                      </div>
                    )}

                    <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
                      <select
                        className="ui-input"
                        style={{ flex: '1 1 260px' }}
                        value={numberSelection[member.id] ?? ''}
                        onChange={(e) => setNumberSelection((prev) => ({ ...prev, [member.id]: e.target.value }))}
                      >
                        <option value="">Seleziona numero…</option>
                        {availableNumbers.map((n) => (
                          <option key={n.accountId} value={n.accountId}>
                            {n.label}
                          </option>
                        ))}
                      </select>

                      <button
                        type="button"
                        className="ui-btn-soft"
                        disabled={busyId === member.id || !numberSelection[member.id]}
                        onClick={() => handleLinkNumber(member.id)}
                        style={{ opacity: busyId === member.id ? 0.6 : 1 }}
                      >
                        + Collega un altro numero
                      </button>
                    </div>

                    <p className="ui-kicker" style={{ margin: '1.1rem 0 0.6rem' }}>
                      Email collegate
                    </p>

                    <p style={{ color: 'var(--ui-steel)', fontSize: '0.85rem', marginTop: 0, marginBottom: '0.75rem' }}>
                      Oltre all&apos;email principale ({member.email}), questa persona può accedere allo stesso
                      account anche con le email qui sotto (sempre via link magico).
                    </p>

                    {emailsLoading[member.id] && (
                      <p style={{ color: 'var(--ui-steel)', fontSize: '0.9rem' }}>Caricamento email…</p>
                    )}

                    {!emailsLoading[member.id] && (memberEmails[member.id] ?? []).length === 0 && (
                      <p style={{ color: 'var(--ui-steel)', fontSize: '0.9rem', marginBottom: '0.75rem' }}>
                        Nessuna email aggiuntiva collegata.
                      </p>
                    )}

                    {!emailsLoading[member.id] && (memberEmails[member.id] ?? []).length > 0 && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginBottom: '0.75rem' }}>
                        {(memberEmails[member.id] ?? []).map((em) => (
                          <div key={em.id} style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                            <span className="ui-pill">{em.email}</span>

                            <button
                              type="button"
                              className="ui-btn-soft ui-btn-soft-danger"
                              disabled={emailBusy === em.id}
                              onClick={() => handleRemoveEmail(member.id, em.id)}
                              style={{ opacity: emailBusy === em.id ? 0.6 : 1 }}
                            >
                              Elimina
                            </button>
                          </div>
                        ))}
                      </div>
                    )}

                    <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
                      <input
                        type="email"
                        className="ui-input"
                        style={{ flex: '1 1 260px' }}
                        placeholder="altra-email@esempio.it"
                        value={emailInput[member.id] ?? ''}
                        onChange={(e) => setEmailInput((prev) => ({ ...prev, [member.id]: e.target.value }))}
                      />

                      <button
                        type="button"
                        className="ui-btn-soft"
                        disabled={busyId === member.id || !(emailInput[member.id] ?? '').trim()}
                        onClick={() => handleAddEmail(member.id)}
                        style={{ opacity: busyId === member.id ? 0.6 : 1 }}
                      >
                        + Collega email
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </main>
  )
}
