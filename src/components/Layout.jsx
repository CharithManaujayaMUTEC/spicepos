import { NavLink } from 'react-router-dom'
import { useAuth } from '../lib/auth.jsx'
import { useSyncState, syncNow, retryFailed, discardFailed } from '../lib/sync.js'

const NAV = [
  { to: '/pos', label: 'POS', icon: '🛒', perm: ['pos.sell'] },
  { to: '/orders', label: 'Orders', icon: '🧾', perm: ['orders.view', 'orders.view_all'] },
  { to: '/products', label: 'Products', icon: '🌶️', perm: ['products.view', 'products.manage'] },
  { to: '/inventory', label: 'Inventory', icon: '📦', perm: ['inventory.view'] },
  { to: '/dashboard', label: 'Dashboard', icon: '📊', perm: ['reports.view'] },
  { to: '/finance', label: 'Finance', icon: '💹', perm: ['finance.view'], group: 'Finance' },
  { to: '/expenses', label: 'Expenses', icon: '💸', perm: ['finance.view', 'finance.manage'], group: 'Finance' },
  { to: '/users', label: 'Users', icon: '👥', perm: ['users.view', 'users.manage'], group: 'Admin' },
  { to: '/roles', label: 'Access', icon: '🔐', perm: ['roles.manage'], group: 'Admin' },
  { to: '/branches', label: 'Branches', icon: '🏪', perm: ['branches.manage'], group: 'Admin' },
]

function SyncBadge() {
  const s = useSyncState()
  const label = !s.online ? 'Offline mode' : s.syncing ? 'Syncing…' : s.pending ? `${s.pending} to sync` : 'Online'
  const cls = !s.online ? 'bad' : s.pending || s.syncing ? 'warn' : 'ok'
  return (
    <button className={`sync-badge ${cls}`} onClick={syncNow} title={s.lastSync ? `Last sync ${new Date(s.lastSync).toLocaleTimeString()}` : 'Not synced yet'}>
      <span className="dot" /> {label}
    </button>
  )
}

export default function Layout({ children }) {
  const { user, can, canAny, branch, branches, setBranchId, logout } = useAuth()
  const s = useSyncState()
  const items = NAV.filter((n) => canAny(...n.perm))

  const signOut = () => {
    if (s.pending && !confirm(`${s.pending} operation(s) are still waiting to sync. They stay saved on this device and will upload after you sign in again. Sign out anyway?`)) return
    logout()
  }

  return (
    <div className="shell">
      <aside className="sidebar no-print">
        <div className="brand"><span className="logo">🌿</span><b>SpicePOS</b></div>
        <nav>
          {items.map((n, i) => (
            <div key={n.to}>
              {n.group && items[i - 1]?.group !== n.group && <div className="nav-group">{n.group}</div>}
              <NavLink to={n.to} className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}>
                <span>{n.icon}</span>{n.label}
              </NavLink>
            </div>
          ))}
        </nav>
        <div className="user-card">
          <div className="avatar">{user.fullName.slice(0, 2).toUpperCase()}</div>
          <div className="grow">
            <b>{user.fullName}</b>
            <small>{user.roleName}</small>
          </div>
          <button className="icon-btn" onClick={signOut} title="Sign out">⎋</button>
        </div>
      </aside>

      <div className="main">
        <header className="topbar no-print">
          {user.branchId || branches.length <= 1 ? (
            <div className="chip">🏪 {branch?.name || '—'}</div>
          ) : (
            <select className="branch-select" value={branch?.id || ''} onChange={(e) => setBranchId(e.target.value)}>
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          )}
          <div className="grow" />
          <SyncBadge />
        </header>

        {!s.online && (
          <div className="banner warn no-print">
            You are offline. Sales and stock changes are saved on this device and will upload automatically when the connection returns.
          </div>
        )}
        {s.failed > 0 && (
          <div className="banner bad no-print">
            {s.failed} operation(s) were rejected by the server and need attention.
            <button className="btn sm" onClick={retryFailed}>Retry</button>
            <button className="btn sm ghost" onClick={() => confirm('Discard the rejected operations? Their data will be lost.') && discardFailed()}>Discard</button>
          </div>
        )}
        {s.error && <div className="banner bad no-print">{s.error}</div>}

        <main className="content">{children}</main>
      </div>
    </div>
  )
}
