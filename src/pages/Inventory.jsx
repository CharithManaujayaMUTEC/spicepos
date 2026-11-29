import { useEffect, useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { api } from '../lib/api.js'
import { db } from '../lib/db.js'
import { enqueue, useSyncState } from '../lib/sync.js'
import { useAuth } from '../lib/auth.jsx'
import { fmtQty, fmtDateTime } from '../lib/format.js'
import { Modal, Field, PageHead } from '../components/ui.jsx'

export default function Inventory() {
  const { can, branchId, branch } = useAuth()
  const sync = useSyncState()
  const products = useLiveQuery(() => db.products.orderBy('code').toArray(), [], [])
  const stock = useLiveQuery(() => db.stock.toArray(), [], [])
  const map = useMemo(() => new Map(stock.map((s) => [s.product_id, Number(s.qty)])), [stock])
  const [q, setQ] = useState('')
  const [lowOnly, setLow] = useState(false)
  const [adj, setAdj] = useState(null)
  const [moves, setMoves] = useState([])

  useEffect(() => {
    if (!sync.online || !branchId) return
    api.get(`stock/movements?branch=${branchId}`).then(setMoves).catch(() => {})
  }, [sync.online, sync.pending, branchId])

  const rows = products.filter((p) => {
    const s = q.trim().toLowerCase()
    const qty = map.get(p.id) ?? 0
    const low = Number(p.reorder_level) > 0 && qty <= Number(p.reorder_level)
    return (!s || [p.name, p.code].some((x) => x && x.toLowerCase().includes(s))) && (!lowOnly || low)
  })

  return (
    <>
      <PageHead title="Inventory" sub={`Stock at ${branch?.name || ''}`}>
        <input placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} />
        <label className="check"><input type="checkbox" checked={lowOnly} onChange={(e) => setLow(e.target.checked)} /> Low stock only</label>
      </PageHead>
      <div className="card table-wrap">
        <table>
          <thead><tr><th>Code</th><th>Product</th><th className="r">In stock</th><th className="r">Low level</th><th /></tr></thead>
          <tbody>
            {rows.map((p) => {
              const qty = map.get(p.id) ?? 0
              const low = Number(p.reorder_level) > 0 && qty <= Number(p.reorder_level)
              return (
                <tr key={p.id}>
                  <td><b>{p.code}</b></td>
                  <td>{p.name}</td>
                  <td className="r"><span className={`pill ${qty < 0 ? 'bad' : low ? 'warn' : 'ok'}`}>{fmtQty(qty, p.unit)}</span></td>
                  <td className="r">{Number(p.reorder_level) ? fmtQty(p.reorder_level, p.unit) : '—'}</td>
                  <td className="r">{can('inventory.adjust') && <button className="btn sm" onClick={() => setAdj(p)}>Adjust</button>}</td>
                </tr>
              )
            })}
            {!rows.length && <tr><td colSpan="5" className="empty">Nothing to show</td></tr>}
          </tbody>
        </table>
      </div>

      {sync.online && moves.length > 0 && (
        <>
          <h3 className="section">Recent stock movements</h3>
          <div className="card table-wrap">
            <table>
              <thead><tr><th>When</th><th>Product</th><th className="r">Change</th><th>Reason</th><th>By</th></tr></thead>
              <tbody>
                {moves.map((m) => (
                  <tr key={m.id}>
                    <td>{fmtDateTime(m.created_at)}</td><td>{m.code} · {m.name}</td>
                    <td className={`r ${m.delta < 0 ? 'text-bad' : 'text-ok'}`}>{m.delta > 0 ? '+' : ''}{Number(m.delta)}</td>
                    <td className="cap">{m.reason}</td><td>{m.user_name || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {adj && <AdjustForm product={adj} current={map.get(adj.id) ?? 0} branchId={branchId} onClose={() => setAdj(null)} />}
    </>
  )
}

function AdjustForm({ product, current, branchId, onClose }) {
  const [mode, setMode] = useState('add')
  const [qty, setQty] = useState('')
  const [reason, setReason] = useState('received')
  const [err, setErr] = useState('')
  async function save(e) {
    e.preventDefault()
    const n = Number(qty)
    if (!(n > 0)) return setErr('Enter a quantity greater than 0')
    const delta = mode === 'add' ? n : mode === 'remove' ? -n : n - current
    if (delta === 0) return setErr('No change')
    await enqueue('stock.adjust', { productId: product.id, delta, reason: mode === 'set' ? 'count correction' : reason }, branchId)
    onClose()
  }
  return (
    <Modal title={`Adjust stock · ${product.name}`} onClose={onClose}>
      <p className="muted">Current: <b>{fmtQty(current, product.unit)}</b>. Works offline - the change syncs automatically.</p>
      <form onSubmit={save}>
        <div className="pay-methods">
          {[['add', 'Add'], ['remove', 'Remove'], ['set', 'Set to']].map(([k, l]) => (
            <button type="button" key={k} className={`pm ${mode === k ? 'active' : ''}`} onClick={() => setMode(k)}>{l}</button>
          ))}
        </div>
        <Field label={`Quantity (${product.unit})`}><input autoFocus type="number" min="0" step="0.001" value={qty} onChange={(e) => setQty(e.target.value)} /></Field>
        {mode !== 'set' && (
          <Field label="Reason">
            <select value={reason} onChange={(e) => setReason(e.target.value)}>
              <option value="received">Stock received</option><option value="wastage">Wastage / spoilage</option>
              <option value="transfer">Transfer between branches</option><option value="other">Other</option>
            </select>
          </Field>
        )}
        {err && <div className="banner bad">{err}</div>}
        <div className="row gap end"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn primary">Save</button></div>
      </form>
    </Modal>
  )
}
