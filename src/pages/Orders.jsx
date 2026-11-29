import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { api } from '../lib/api.js'
import { db } from '../lib/db.js'
import { syncNow, useSyncState } from '../lib/sync.js'
import { useAuth } from '../lib/auth.jsx'
import { money, fmtDateTime, toInputDate, addDays } from '../lib/format.js'
import { PageHead, Banner } from '../components/ui.jsx'
import Receipt from '../components/Receipt.jsx'

export default function Orders() {
  const { can, user, branch, branchId } = useAuth()
  const sync = useSyncState()
  const today = toInputDate(new Date())
  const [from, setFrom] = useState(today)
  const [to, setTo] = useState(today)
  const [search, setSearch] = useState('')
  const [allBranches, setAll] = useState(false)
  const [loading, setLoading] = useState(false)
  const [msg, setMsg] = useState('')
  const [open, setOpen] = useState(null)

  const fromD = new Date(`${from}T00:00:00`)
  const toD = addDays(new Date(`${to}T00:00:00`), 1)
  const scopeAll = allBranches && can('orders.view_all') && !user.branchId

  // Online: refresh the local cache from the server. The list below always reads the cache,
  // so the screen looks the same offline.
  useEffect(() => {
    if (!sync.online || !branchId) return
    let live = true
    setLoading(true)
    const qs = new URLSearchParams({ from: fromD.toISOString(), to: toD.toISOString() })
    if (!scopeAll) qs.set('branch', branchId)
    api.get(`orders?${qs}`)
      .then((rows) => live && db.orders.bulkPut(rows.map((r) => ({ ...r, synced: true }))))
      .catch((e) => live && setMsg(e.message))
      .finally(() => live && setLoading(false))
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sync.online, sync.pending, from, to, scopeAll, branchId])

  const orders = useLiveQuery(async () => {
    const rows = await db.orders.where('created_at').between(fromD.toISOString(), toD.toISOString(), true, false).toArray()
    const s = search.trim().toLowerCase()
    return rows
      .filter((o) => (scopeAll || o.branch_id === branchId) && (!s || o.receipt_no.toLowerCase().includes(s)))
      .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
  }, [from, to, search, scopeAll, branchId], [])

  const completed = orders.filter((o) => o.status !== 'void')
  const revenue = completed.reduce((s, o) => s + Number(o.total), 0)

  async function view(o) {
    setMsg('')
    if (o.items) return setOpen(o)
    if (!sync.online) return setMsg('Order details are not stored on this device. Reconnect to view them.')
    try {
      const full = await api.get(`orders/${o.id}`)
      const merged = { ...o, ...full, synced: true }
      await db.orders.put(merged)
      setOpen(merged)
    } catch (e) { setMsg(e.message) }
  }

  async function voidOrder(o) {
    if (!confirm(`Void order ${o.receipt_no}? Stock will be returned.`)) return
    try {
      await api.post(`orders/${o.id}/void`)
      await db.orders.update(o.id, { status: 'void' })
      syncNow()
    } catch (e) { setMsg(e.message) }
  }

  return (
    <>
      <PageHead title="Orders" sub={`${completed.length} completed · ${money(revenue)}`}>
        <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
        <input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
        <input placeholder="Receipt no…" value={search} onChange={(e) => setSearch(e.target.value)} />
        {can('orders.view_all') && !user.branchId && (
          <label className="check"><input type="checkbox" checked={allBranches} onChange={(e) => setAll(e.target.checked)} /> All branches</label>
        )}
      </PageHead>
      {msg && <Banner kind="bad">{msg}</Banner>}
      {!sync.online && <Banner kind="warn">Offline - showing orders stored on this device only.</Banner>}
      <div className="card table-wrap">
        <table>
          <thead><tr><th>Receipt</th><th>Time</th>{scopeAll && <th>Branch</th>}<th>Cashier</th><th>Payment</th><th className="r">Total</th><th>Status</th><th /></tr></thead>
          <tbody>
            {orders.map((o) => (
              <tr key={o.id}>
                <td><b>{o.receipt_no}</b></td>
                <td>{fmtDateTime(o.created_at)}</td>
                {scopeAll && <td>{o.branch_code}</td>}
                <td>{o.cashier}</td>
                <td className="cap">{o.payment_method}</td>
                <td className="r">{money(o.total)}</td>
                <td>
                  {o.status === 'void' ? <span className="pill bad">Void</span>
                    : o.synced === false ? <span className="pill warn">{o.syncError ? 'Rejected' : 'Not synced'}</span>
                      : <span className="pill ok">Completed</span>}
                </td>
                <td className="r nowrap">
                  <button className="btn sm" onClick={() => view(o)}>View</button>{' '}
                  {can('orders.void') && o.status !== 'void' && o.synced !== false &&
                    <button className="btn sm danger" disabled={!sync.online} onClick={() => voidOrder(o)}>Void</button>}
                </td>
              </tr>
            ))}
            {!orders.length && <tr><td colSpan="8" className="empty">{loading ? 'Loading…' : 'No orders in this range'}</td></tr>}
          </tbody>
        </table>
      </div>
      {open && <Receipt order={open} branch={branch} onClose={() => setOpen(null)} />}
    </>
  )
}
