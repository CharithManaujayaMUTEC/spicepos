import { useEffect, useState } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'
import { useAuth } from './lib/auth.jsx'
import { api, NetworkError } from './lib/api.js'
import Layout from './components/Layout.jsx'
import Login from './pages/Login.jsx'
import POS from './pages/POS.jsx'
import Orders from './pages/Orders.jsx'
import Products from './pages/Products.jsx'
import Inventory from './pages/Inventory.jsx'
import Users from './pages/Users.jsx'
import Roles from './pages/Roles.jsx'
import Branches from './pages/Branches.jsx'
import Dashboard from './pages/Dashboard.jsx'
import Finance from './pages/Finance.jsx'
import Expenses from './pages/Expenses.jsx'
import Logs from './pages/Logs.jsx'
import Drawer from './pages/Drawer.jsx'
import Sales from './pages/Sales.jsx'
import Shifts from './pages/Shifts.jsx'

function Guard({ perm, children }) {
  const { canAny } = useAuth()
  const perms = [].concat(perm)
  if (!canAny(...perms)) return <div className="card pad empty">You do not have access to this section.</div>
  return children
}

// First page a user lands on depends on what they are allowed to do.
function Home() {
  const { can, canAny } = useAuth()
  if (can('pos.sell')) return <Navigate to="/pos" replace />
  if (can('reports.view')) return <Navigate to="/dashboard" replace />
  if (canAny('orders.view', 'orders.view_all')) return <Navigate to="/orders" replace />
  return <Navigate to="/products" replace />
}

export default function App() {
  const { user } = useAuth()
  const [needsSetup, setNeedsSetup] = useState(null)

  useEffect(() => {
    if (user) return
    api.get('setup/status', { auth: false })
      .then((r) => setNeedsSetup(r.needsSetup))
      .catch((e) => setNeedsSetup(e instanceof NetworkError ? 'offline' : false))
  }, [user])

  if (!user) return <Login needsSetup={needsSetup} onSetupDone={() => setNeedsSetup(false)} />

  return (
    <Layout>
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/pos" element={<Guard perm="pos.sell"><POS /></Guard>} />
        <Route path="/drawer" element={<Guard perm="shifts.operate"><Drawer /></Guard>} />
        <Route path="/orders" element={<Guard perm={['orders.view', 'orders.view_all']}><Orders /></Guard>} />
        <Route path="/products" element={<Guard perm={['products.view', 'products.manage']}><Products /></Guard>} />
        <Route path="/inventory" element={<Guard perm="inventory.view"><Inventory /></Guard>} />
        <Route path="/sales" element={<Guard perm="sales.view"><Sales /></Guard>} />
        <Route path="/shifts" element={<Guard perm={['shifts.view', 'shifts.operate']}><Shifts /></Guard>} />
        <Route path="/finance" element={<Guard perm="finance.view"><Finance /></Guard>} />
        <Route path="/expenses" element={<Guard perm={['finance.view', 'finance.manage']}><Expenses /></Guard>} />
        <Route path="/logs" element={<Guard perm="logs.view"><Logs /></Guard>} />
        <Route path="/users" element={<Guard perm={['users.view', 'users.manage']}><Users /></Guard>} />
        <Route path="/roles" element={<Guard perm="roles.manage"><Roles /></Guard>} />
        <Route path="/branches" element={<Guard perm="branches.manage"><Branches /></Guard>} />
        <Route path="/dashboard" element={<Guard perm="reports.view"><Dashboard /></Guard>} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Layout>
  )
}
