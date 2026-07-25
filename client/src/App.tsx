import { useState } from 'react'
import { Redirect, Route, Switch, Link, useLocation } from 'wouter'
import { exitViewAs, logout, useSession, type ImpersonationInfo, type TeamMember } from './lib/auth'
import { APP_NAME } from './brand'
import Login from './pages/Login'
import Inbox from './pages/Inbox'
import Team from './pages/Team'

function NavLink({ href, children }: { href: string; children: string }) {
  const [location] = useLocation()
  const isActive = location === href

  return (
    <Link
      href={href}
      style={{
        fontFamily: 'var(--ui-font-body)',
        fontSize: '0.9rem',
        fontWeight: isActive ? 600 : 500,
        color: isActive ? 'var(--ui-accent)' : 'var(--ui-ice-mint)',
        textDecoration: 'none',
      }}
    >
      {children}
    </Link>
  )
}

function NavBar({ role }: { role: string }) {
  const isAdmin = role === 'admin'

  return (
    <nav
      style={{
        display: 'flex',
        alignItems: 'center',
        flexWrap: 'wrap',
        rowGap: '0.6rem',
        columnGap: '1.75rem',
        padding: '0.75rem 1.5rem',
        background: 'var(--ui-deep-forest)',
        position: 'sticky',
        top: 0,
        zIndex: 40,
      }}
    >
      <Link href="/inbox" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.6rem', textDecoration: 'none' }}>
        <img src="/brand/mark.svg" alt={APP_NAME} style={{ height: 28 }} />
        <span style={{ fontFamily: 'var(--ui-font-display)', fontWeight: 600, fontSize: '1.05rem', color: 'var(--ui-white)' }}>
          {APP_NAME}
        </span>
      </Link>

      <NavLink href="/inbox">Inbox</NavLink>
      {isAdmin && <NavLink href="/team">Team</NavLink>}

      <button
        onClick={() => logout().then(() => window.location.assign('/login'))}
        className="ui-btn ui-btn-secondary"
        style={{
          marginLeft: 'auto',
          padding: '0.4rem 0.9rem',
          fontSize: '0.85rem',
          background: 'transparent',
          color: 'var(--ui-ice-mint)',
          borderColor: 'rgba(199, 210, 254, 0.3)',
        }}
      >
        Esci
      </button>
    </nav>
  )
}

function ImpersonationBanner({ teamMember, impersonation }: { teamMember: TeamMember; impersonation: ImpersonationInfo }) {
  const [exiting, setExiting] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)

  // Naviga solo se il cookie viewAs è stato davvero cancellato lato server — altrimenti un
  // fallimento passerebbe inosservato e si tornerebbe su /team ancora nella vista impersonata.
  async function handleExit() {
    setExiting(true)
    setFailed(null)
    const result = await exitViewAs()
    if (!result.ok) {
      setFailed(result.detail ?? 'motivo sconosciuto')
      setExiting(false)
      return
    }
    window.location.assign('/team')
  }

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: '0.75rem',
        padding: '0.5rem 1rem',
        background: '#7a5c00',
        color: '#fdf3d8',
        fontSize: '0.85rem',
        fontFamily: 'var(--ui-font-body)',
        flexWrap: 'wrap',
      }}
    >
      <span>
        {impersonation.adminName} sta visualizzando come <strong>{teamMember.name}</strong> ({teamMember.role})
      </span>
      {failed && <span style={{ fontWeight: 600 }}>Non sono riuscito a uscire ({failed}), riprova.</span>}
      <button
        onClick={handleExit}
        disabled={exiting}
        className="ui-btn ui-btn-secondary"
        style={{
          padding: '0.25rem 0.7rem',
          fontSize: '0.78rem',
          background: 'transparent',
          color: '#fdf3d8',
          borderColor: 'rgba(253, 243, 216, 0.4)',
          opacity: exiting ? 0.6 : 1,
        }}
      >
        {exiting ? 'Uscita in corso…' : 'Torna al tuo account'}
      </button>
    </div>
  )
}

function CenteredMessage({ children }: { children: string }) {
  return (
    <main
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontFamily: 'var(--ui-font-body)',
        color: 'var(--ui-steel)',
        fontSize: '0.95rem',
      }}
    >
      <p>{children}</p>
    </main>
  )
}

// component è un componente React (function) reso dentro la route protetta.
function ProtectedRoute({ component: Component, adminOnly }: { component: () => JSX.Element; adminOnly?: boolean }) {
  const { teamMember, impersonation, loading } = useSession()

  if (loading) {
    return <CenteredMessage>Caricamento…</CenteredMessage>
  }

  if (!teamMember) {
    return <Redirect to="/login" />
  }

  if (adminOnly && teamMember.role !== 'admin') {
    return <Redirect to="/inbox" />
  }

  return (
    <>
      {impersonation && <ImpersonationBanner teamMember={teamMember} impersonation={impersonation} />}
      <NavBar role={teamMember.role} />
      <Component />
    </>
  )
}

function LoginRoute() {
  const { teamMember, loading } = useSession()

  if (loading) {
    return <CenteredMessage>Caricamento…</CenteredMessage>
  }

  if (teamMember) {
    return <Redirect to="/" />
  }

  return <Login />
}

function RootRoute() {
  const { teamMember, loading } = useSession()

  if (loading) {
    return <CenteredMessage>Caricamento…</CenteredMessage>
  }

  return <Redirect to={teamMember ? '/inbox' : '/login'} />
}

export default function App() {
  return (
    <Switch>
      <Route path="/login" component={LoginRoute} />
      <Route path="/inbox">
        <ProtectedRoute component={Inbox} />
      </Route>
      <Route path="/team">
        <ProtectedRoute component={Team} adminOnly />
      </Route>
      <Route path="/" component={RootRoute} />
      {/* Qualsiasi altra rotta → root (che reindirizza a inbox o login). */}
      <Route>
        <RootRoute />
      </Route>
    </Switch>
  )
}
