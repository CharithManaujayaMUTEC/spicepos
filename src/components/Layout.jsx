import { NavLink } from 'react-router-dom'
import { useAuth } from '../lib/auth.jsx'
import { useSyncState, syncNow, retryFailed, discardFailed } from '../lib/sync.js'
import Icon from './Icon.jsx'

const NAV = [
  { to: '/pos', label: 'POS', icon: 'cart', perm: ['pos.sell'] },
  { to: '/orders', label: 'Orders', icon: 'receipt', perm: ['orders.view', 'orders.view_all'] },
  { to: '/products', label: 'Products', icon: 'leaf', perm: ['products.view', 'products.manage'] },
  { to: '/inventory', label: 'Inventory', icon: 'boxes', perm: ['inventory.view'] },
  { to: '/dashboard', label: 'Dashboard', icon: 'chart', perm: ['reports.view'] },
  { to: '/finance', label: 'Finance', icon: 'trend', perm: ['finance.view'], group: 'Finance' },
  { to: '/expenses', label: 'Expenses', icon: 'wallet', perm: ['finance.view', 'finance.manage'], group: 'Finance' },
  { to: '/users', label: 'Users', icon: 'users', perm: ['users.view', 'users.manage'], group: 'Admin' },
  { to: '/roles', label: 'Access', icon: 'shield', perm: ['roles.manage'], group: 'Admin' },
  { to: '/branches', label: 'Branches', icon: 'store', perm: ['branches.manage'], group: 'Admin' },
]

function SyncBadge() {
  const s = useSyncState()
  const label = !s.online ? 'Offline mode' : s.syncing ? 'Syncing…' : s.pending ? `${s.pending} to sync` : 'Online'
  const cls = !s.online ? 'bad' : s.pending || s.syncing ? 'warn' : 'ok'
  const icon = !s.online ? 'wifioff' : s.syncing || s.pending ? 'refresh' : 'wifi'
  return (
    <button className={`sync-badge ${cls}`} onClick={syncNow} title={s.lastSync ? `Last sync ${new Date(s.lastSync).toLocaleTimeString()}` : 'Not synced yet'}>
      <Icon name={icon} size={16} /> {label}
    </button>
  )
}

export function BrandMark() {
  return <span className="logo"><Icon name="leaf" size={22} strokeWidth={2} /></span>
}

export default function Layout({ children }) {
  const { user, canAny, branch, branches, setBranchId, logout } = useAuth()
  const s = useSyncState()
  const items = NAV.filter((n) => canAny(...n.perm))

  const signOut = () => {
    if (s.pending && !confirm(`${s.pending} operation(s) are still waiting to sync. They stay saved on this device and will upload after you sign in again. Sign out anyway?`)) return
    logout()
  }

  return (
    <div className="shell">
      <aside className="sidebar no-print">
        <div className="brand"><BrandMark /><div>SpicePOS<small>Spice shop manager</small></div></div>
        <nav>
          {items.map((n, i) => (
            <div key={n.to}>
              {n.group && items[i - 1]?.group !== n.group && <div className="nav-group">{n.group}</div>}
              <NavLink to={n.to} className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}>
                <Icon name={n.icon} size={19} />{n.label}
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
          <button className="icon-btn" onClick={signOut} title="Sign out"><Icon name="logout" size={18} /></button>
        </div>
      </aside>

      <div className="main">
        <header className="topbar no-print">
          {user.branchId || branches.length <= 1 ? (
            <div className="chip"><Icon name="store" size={16} /> {branch?.name || '—'}</div>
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
