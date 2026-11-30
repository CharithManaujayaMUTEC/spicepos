import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { api } from '../lib/api.js'
import { db } from '../lib/db.js'
import { enqueue, syncNow, useSyncState } from '../lib/sync.js'
import { localReturn, refundFor } from '../lib/orderLocal.js'
import { activeShiftId } from '../lib/shift.js'
import { useAuth } from '../lib/auth.jsx'
import { money, fmtQty, fmtDateTime, toInputDate, addDays } from '../lib/format.js'
import { PageHead, Banner, Modal, Field } from '../components/ui.jsx'
import Icon from '../components/Icon.jsx'
import Receipt from '../components/Receipt.jsx'

const num = (n) => Number(n || 0)
const remaining = (it) => Math.round((num(it.qty) - num(it.returned_qty)) * 1000) / 1000

function statusPill(o) {
  if (o.status === 'void') return <span className="pill bad">Void</span>
  if (o.synced === false) return <span className="pill warn">{o.syncError ? 'Rejected' : 'Not synced'}</span>
  if (num(o.returned_total) > 0 && num(o.returned_total) >= num(o.total)) return <span className="pill bad">Returned</span>
  if (num(o.returned_total) > 0) return <span className="pill warn">Part returned</span>
  return <span className="pill ok">Completed</span>
}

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
  const [openId, setOpenId] = useState(null)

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
      .then(async (rows) => {
        if (!live) return
        // Keep the details (items/events) we already fetched; the list rows do not carry them.
        const have = new Map((await db.orders.bulkGet(rows.map((r) => r.id))).filter(Boolean).map((o) => [o.id, o]))
        await db.orders.bulkPut(rows.map((r) => ({ ...have.get(r.id), ...r, synced: true })))
      })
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
  const revenue = completed.reduce((s, o) => s + num(o.total) - num(o.returned_total), 0)

  async function open(o) {
    setMsg('')
    setOpenId(o.id)
    if (sync.online && o.synced !== false) {
      try {
        const full = await api.get(`orders/${o.id}`)
        const cur = await db.orders.get(o.id)
        await db.orders.put({ ...cur, ...full, synced: true, syncError: undefined })
      } catch (e) { if (!o.items) setMsg(e.message) }
    } else if (!o.items) setMsg('Order details are not stored on this device. Reconnect to view them.')
  }

  return (
    <>
      <PageHead title="Orders" sub={`${completed.length} completed · net ${money(revenue)}`}>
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
                <td className="r">{money(o.total)}{num(o.returned_total) > 0 && <small className="text-bad" style={{ display: 'block' }}>Refunded {money(o.returned_total)}</small>}</td>
                <td>{statusPill(o)}</td>
                <td className="r nowrap"><button className="btn sm" onClick={() => open(o)}>View</button></td>
              </tr>
            ))}
            {!orders.length && <tr><td colSpan="8" className="empty">{loading ? 'Loading…' : 'No orders in this range'}</td></tr>}
          </tbody>
        </table>
      </div>
      {openId && <OrderDetail id={openId} branch={branch} onClose={() => setOpenId(null)} />}
    </>
  )
}

function OrderDetail({ id, branch, onClose }) {
  const { can, user } = useAuth()
  const sync = useSyncState()
  const navigate = useNavigate()
  const order = useLiveQuery(() => db.orders.get(id), [id])
  const [showReceipt, setShowReceipt] = useState(false)
  const [returning, setReturning] = useState(false)
  const [err, setErr] = useState('')
  if (!order) return null

  const items = order.items
  const open = order.status === 'completed' || (order.status !== 'void')
  const canAmend = open && can('orders.amend') && items
  const canReturn = open && can('orders.return') && items && items.some((i) => remaining(i) > 0)
  const canVoid = open && can('orders.void') && sync.online && order.synced !== false
  const net = num(order.total) - num(order.returned_total)

  async function doVoid() {
    if (!confirm(`Void order ${order.receipt_no}? Stock will be returned.`)) return
    try {
      await api.post(`orders/${order.id}/void`)
      await db.orders.update(order.id, { status: 'void' })
      syncNow()
    } catch (e) { setErr(e.message) }
  }

  return (
    <>
      <Modal title={`Order ${order.receipt_no}`} onClose={onClose} wide>
        <div className="row gap wrap" style={{ marginBottom: 12 }}>
          {statusPill(order)}
          <span className="muted">{fmtDateTime(order.created_at)} · {order.cashier} · <span className="cap">{order.payment_method}</span></span>
        </div>
        {err && <Banner kind="bad">{err}</Banner>}
        {!items ? <div className="empty">Order lines are not stored on this device. Reconnect to view them.</div> : (
          <div className="table-scroll">
            <table>
              <thead><tr><th>Item</th><th className="r">Qty</th><th className="r">Price</th><th className="r">Total</th><th className="r">Returned</th></tr></thead>
              <tbody>
                {items.map((it) => (
                  <tr key={it.id || it.name}>
                    <td>{it.name}{it.added_at && <span className="pill" style={{ marginLeft: 8 }}>added later</span>}</td>
                    <td className="r">{fmtQty(it.qty, it.unit)}</td>
                    <td className="r">{money(it.unit_price)}</td>
                    <td className="r">{money(it.line_total)}</td>
                    <td className="r">{num(it.returned_qty) > 0 ? <span className="text-bad">{fmtQty(it.returned_qty, it.unit)}</span> : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="totals" style={{ margin: '14px 0' }}>
          <div className="row between"><span>Subtotal</span><span>{money(order.subtotal)}</span></div>
          {num(order.discount) > 0 && <div className="row between"><span>Discount</span><span>- {money(order.discount)}</span></div>}
          <div className="row between"><b>Total billed</b><b>{money(order.total)}</b></div>
          {num(order.returned_total) > 0 && <div className="row between text-bad"><span>Refunded</span><span>- {money(order.returned_total)}</span></div>}
          {num(order.returned_total) > 0 && <div className="row between total"><b>Net</b><b>{money(net)}</b></div>}
        </div>

        {order.events?.length > 0 && (
          <>
            <h4 style={{ margin: '4px 0 6px' }}>History</h4>
            <ul className="timeline">
              <li><span className="tl-dot" /><div><b>Billed</b><small className="muted"> {fmtDateTime(order.created_at)} · {order.cashier}</small></div></li>
              {order.events.map((e) => (
                <li key={e.id}>
                  <span className={`tl-dot ${e.type === 'return' ? 'bad' : 'ok'}`} />
                  <div>
                    <b>{e.type === 'add' ? 'Items added' : 'Return'} · {money(e.amount)}{e.method ? ` (${e.method})` : ''}</b>
                    <small className="muted"> {fmtDateTime(e.created_at)}{e.user_name ? ` · ${e.user_name}` : ''}</small>
                    <small style={{ display: 'block' }} className="muted">
                      {(e.details?.items || []).map((x) => (typeof x === 'string' ? x : `${x.name} x ${x.qty}${x.unit}`)).join(', ')}
                      {e.reason ? ` — ${e.reason}` : ''}{e.type === 'return' && e.details?.restock === false ? ' (not restocked)' : ''}
                    </small>
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}

        <div className="row gap wrap end" style={{ marginTop: 14 }}>
          {canVoid && <button className="btn danger" onClick={doVoid}>Void order</button>}
          {canReturn && <button className="btn" onClick={() => setReturning(true)}><Icon name="undo" size={16} /> Return items</button>}
          {canAmend && <button className="btn" onClick={() => navigate('/pos', { state: { amend: { id: order.id, receipt_no: order.receipt_no } } })}><Icon name="plus" size={16} /> Add items</button>}
          {items && <button className="btn primary" onClick={() => setShowReceipt(true)}><Icon name="print" size={16} /> Receipt</button>}
        </div>
      </Modal>
      {showReceipt && <Receipt order={order} branch={branch} onClose={() => setShowReceipt(false)} />}
      {returning && <ReturnModal order={order} userName={user.fullName} onClose={() => setReturning(false)} />}
    </>
  )
}

function ReturnModal({ order, userName, onClose }) {
  const { branchId } = useAuth()
  const lines = order.items.filter((i) => remaining(i) > 0)
  const [qty, setQty] = useState({})        // itemId -> entered amount (grams for kg, pieces for pcs)
  const [method, setMethod] = useState(order.payment_method === 'card' || order.payment_method === 'qr' ? order.payment_method : 'cash')
  const [reason, setReason] = useState('')
  const [restock, setRestock] = useState(true)
  const [err, setErr] = useState('')
  const toQty = (it, v) => (it.unit === 'kg' ? Number(v) / 1000 : Number(v))
  const picks = lines.map((it) => ({ itemId: it.id, productId: it.product_id, qty: Math.round(toQty(it, qty[it.id] || 0) * 1000) / 1000 })).filter((p) => p.qty > 0)
  const refund = picks.length ? refundFor(order, picks) : 0

  async function submit(e) {
    e.preventDefault()
    for (const p of picks) {
      const it = lines.find((l) => l.id === p.itemId)
      if (p.qty > remaining(it) + 0.0005) return setErr(`You can return at most ${fmtQty(remaining(it), it.unit)} of ${it.name}`)
    }
    if (!picks.length) return setErr('Enter the quantity to return for at least one item')
    const createdAt = new Date().toISOString()
    await localReturn(order.id, picks, { method, reason, restock, userName })
    await enqueue('order.return', { orderId: order.id, items: picks, method, reason, restock, createdAt, shiftId: await activeShiftId(branchId || order.branch_id) }, branchId || order.branch_id)
    onClose()
  }

  return (
    <Modal title={`Return items · ${order.receipt_no}`} onClose={onClose}>
      <form onSubmit={submit}>
        <ul className="list" style={{ marginTop: 0 }}>
          {lines.map((it) => (
            <li key={it.id}>
              <div className="grow">
                <b>{it.name}</b>
                <small className="muted" style={{ display: 'block' }}>Can return up to {fmtQty(remaining(it), it.unit)} · {money(it.unit_price)}/{it.unit}</small>
              </div>
              <input type="number" min="0" step={it.unit === 'kg' ? '1' : '1'} inputMode="decimal" className="mini" placeholder={it.unit === 'kg' ? 'grams' : 'pcs'}
                value={qty[it.id] ?? ''} onChange={(e) => setQty({ ...qty, [it.id]: e.target.value })} />
              <button type="button" className="btn sm" onClick={() => setQty({ ...qty, [it.id]: it.unit === 'kg' ? Math.round(remaining(it) * 1000) : remaining(it) })}>All</button>
            </li>
          ))}
        </ul>
        <div className="grid2" style={{ marginTop: 12 }}>
          <Field label="Refund by">
            <select value={method} onChange={(e) => setMethod(e.target.value)}><option value="cash">Cash</option><option value="card">Card</option><option value="qr">QR</option></select>
          </Field>
          <Field label="Reason (optional)"><input placeholder="e.g. wrong item, damaged" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        </div>
        <label className="check" style={{ marginBottom: 12 }}>
          <input type="checkbox" checked={restock} onChange={(e) => setRestock(e.target.checked)} />
          Put the items back into stock <small className="muted">(untick if damaged / not resellable)</small>
        </label>
        <div className="totals" style={{ marginBottom: 12 }}>
          <div className="row between total"><b>Refund to customer</b><b>{money(refund)}</b></div>
        </div>
        {err && <Banner kind="bad">{err}</Banner>}
        <div className="row gap end"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!picks.length}>Confirm return</button></div>
      </form>
    </Modal>
  )
}
