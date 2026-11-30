import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { api } from '../lib/api.js'
import { db } from '../lib/db.js'
import { enqueue, useSyncState } from '../lib/sync.js'
import { useAuth } from '../lib/auth.jsx'
import { useExpiry, expiryLabel, slToday, addDays } from '../lib/expiry.js'
import { fmtQty, fmtDateTime } from '../lib/format.js'
import { Modal, Field, PageHead, Banner } from '../components/ui.jsx'
import Icon from '../components/Icon.jsx'

const statePill = (r) => (r.state === 'expired' ? 'bad' : r.state === 'soon' ? 'warn' : r.state === 'ok' ? 'ok' : '')

export default function Inventory() {
  const { can, branchId, branch } = useAuth()
  const sync = useSyncState()
  const [params, setParams] = useSearchParams()
  const tab = params.get('tab') === 'expiry' ? 'expiry' : 'stock'
  const products = useLiveQuery(() => db.products.orderBy('code').toArray(), [], [])
  const stock = useLiveQuery(() => db.stock.toArray(), [], [])
  const map = useMemo(() => new Map(stock.map((s) => [s.product_id, Number(s.qty)])), [stock])
  const exp = useExpiry()
  const [q, setQ] = useState('')
  const [lowOnly, setLow] = useState(false)
  const [filter, setFilter] = useState('attention')
  const [adj, setAdj] = useState(null)
  const [receive, setReceive] = useState(null) // null | {} | {product}
  const [moves, setMoves] = useState([])
  const [msg, setMsg] = useState('')

  useEffect(() => {
    if (!sync.online || !branchId) return
    api.get(`stock/movements?branch=${branchId}`).then(setMoves).catch(() => {})
  }, [sync.online, sync.pending, branchId])

  const canAdjust = can('inventory.adjust')
  const rows = products.filter((p) => {
    const s = q.trim().toLowerCase()
    const qty = map.get(p.id) ?? 0
    const low = Number(p.reorder_level) > 0 && qty <= Number(p.reorder_level)
    return (!s || [p.name, p.code].some((x) => x && x.toLowerCase().includes(s))) && (!lowOnly || low)
  })

  const batchRows = exp.rows.filter((r) => {
    const s = q.trim().toLowerCase()
    if (s && ![r.name, r.code, r.batch_no, r.supplier].some((x) => x && String(x).toLowerCase().includes(s))) return false
    if (filter === 'attention') return r.state === 'expired' || r.state === 'soon'
    if (filter === 'all') return true
    return r.state === filter
  })
  const fine = exp.rows.filter((r) => r.state === 'ok' || r.state === 'none').length

  async function writeOff(r) {
    const why = r.state === 'expired' ? 'expired' : 'discarded'
    if (!confirm(`Write off ${fmtQty(r.qty_remaining, r.unit)} of ${r.name}${r.batch_no ? ` (batch ${r.batch_no})` : ''}? This removes it from stock.`)) return
    await enqueue('stock.adjust', { productId: r.product_id, delta: -Number(r.qty_remaining), reason: why, batchId: r.id, writeOff: true }, branchId)
    setMsg(`Wrote off ${r.name} (${why}).`)
  }

  return (
    <>
      <PageHead title="Inventory" sub={`Stock at ${branch?.name || ''}`}>
        <input placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} />
        {tab === 'stock' && <label className="check"><input type="checkbox" checked={lowOnly} onChange={(e) => setLow(e.target.checked)} /> Low stock only</label>}
        {canAdjust && <button className="btn primary" onClick={() => setReceive({})}><Icon name="plus" size={16} /> Receive stock</button>}
      </PageHead>

      <div className="tabs">
        <button className={tab === 'stock' ? 'active' : ''} onClick={() => setParams({})}>Stock levels</button>
        <button className={tab === 'expiry' ? 'active' : ''} onClick={() => setParams({ tab: 'expiry' })}>
          Batches &amp; expiry{exp.total > 0 && <span className={`count-pill ${exp.expired.length ? 'bad' : 'warn'}`}>{exp.total}</span>}
        </button>
      </div>
      {msg && <Banner kind="ok">{msg}</Banner>}

      {tab === 'stock' && (
        <div className="card table-wrap">
          <table>
            <thead><tr><th>Code</th><th>Product</th><th className="r">In stock</th><th>Next expiry</th><th className="r">Low level</th><th /></tr></thead>
            <tbody>
              {rows.map((p) => {
                const ex = exp.byProduct.get(p.id)
                const qty = (map.get(p.id) ?? 0)
                const sellable = qty - (ex?.expiredQty || 0)
                const low = Number(p.reorder_level) > 0 && sellable <= Number(p.reorder_level)
                return (
                  <tr key={p.id}>
                    <td><b>{p.code}</b></td>
                    <td>{p.name}</td>
                    <td className="r">
                      <span className={`pill ${qty < 0 ? 'bad' : low ? 'warn' : 'ok'}`}>{fmtQty(qty, p.unit)}</span>
                      {ex?.expiredQty > 0 && <small className="text-bad" style={{ display: 'block' }}>{fmtQty(ex.expiredQty, p.unit)} expired</small>}
                    </td>
                    <td>{ex?.nextDays != null ? <span className={`pill ${ex.nextState === 'soon' ? 'warn' : 'ok'}`}>{ex.nextDays === 0 ? 'Today' : `${ex.nextDays} days`}</span> : <span className="muted">—</span>}</td>
                    <td className="r">{Number(p.reorder_level) ? fmtQty(p.reorder_level, p.unit) : '—'}</td>
                    <td className="r nowrap">
                      {canAdjust && <>
                        <button className="btn sm" onClick={() => setReceive({ product: p })}>Receive</button>{' '}
                        <button className="btn sm" onClick={() => setAdj(p)}>Adjust</button>
                      </>}
                    </td>
                  </tr>
                )
              })}
              {!rows.length && <tr><td colSpan="6" className="empty">Nothing to show</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'expiry' && (
        <>
          <div className="stats" style={{ marginBottom: 14 }}>
            <button className={`card pad stat clickable ${filter === 'expired' ? 'sel' : ''}`} onClick={() => setFilter('expired')}><small>Expired</small><b className="text-bad">{exp.expired.length}</b><small>batches to write off</small></button>
            <button className={`card pad stat clickable ${filter === 'soon' ? 'sel' : ''}`} onClick={() => setFilter('soon')}><small>Expiring soon</small><b style={{ color: 'var(--amber)' }}>{exp.soon.length}</b><small>sell these first</small></button>
            <button className={`card pad stat clickable ${filter === 'ok' ? 'sel' : ''}`} onClick={() => setFilter('ok')}><small>Fresh</small><b>{fine}</b><small>no action needed</small></button>
            <button className={`card pad stat clickable ${filter === 'all' ? 'sel' : ''}`} onClick={() => setFilter('all')}><small>All batches</small><b>{exp.rows.length}</b><small>with stock remaining</small></button>
          </div>
          <div className="card table-wrap">
            <table>
              <thead><tr><th>Product</th><th>Batch</th><th>Received</th><th>Expires</th><th className="r">Remaining</th><th /></tr></thead>
              <tbody>
                {batchRows.map((r) => (
                  <tr key={r.id}>
                    <td><b>{r.name}</b><small className="muted" style={{ display: 'block' }}>{r.code}</small></td>
                    <td>{r.batch_no || '—'}{r.supplier && <small className="muted" style={{ display: 'block' }}>{r.supplier}</small>}</td>
                    <td>{r.received_date}</td>
                    <td>{r.expiry_date ? <>{r.expiry_date}<span className={`pill ${statePill(r)}`} style={{ marginLeft: 8 }}>{expiryLabel(r.expiry_date)}</span></> : <span className="muted">No expiry</span>}</td>
                    <td className="r"><b>{fmtQty(r.qty_remaining, r.unit)}</b></td>
                    <td className="r">{canAdjust && <button className={`btn sm ${r.state === 'expired' ? 'danger' : ''}`} onClick={() => writeOff(r)}>Write off</button>}</td>
                  </tr>
                ))}
                {!batchRows.length && <tr><td colSpan="6" className="empty">{filter === 'attention' ? 'Nothing is expired or close to expiring.' : 'No batches in this view'}</td></tr>}
              </tbody>
            </table>
          </div>
          <p className="muted sm" style={{ marginTop: 10 }}>
            Each time you receive stock it becomes its own batch with its own expiry date. The POS always sells the batch that expires first and never sells expired stock.
            The warning window is set per product (default 30 days) under <b>Products</b>.
          </p>
        </>
      )}

      {tab === 'stock' && sync.online && moves.length > 0 && (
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
      {receive && <ReceiveForm products={products} initial={receive.product} branchId={branchId} onClose={() => setReceive(null)} />}
      {adj && <AdjustForm product={adj} current={map.get(adj.id) ?? 0} branchId={branchId} onClose={() => setAdj(null)} />}
    </>
  )
}

function ReceiveForm({ products, initial, branchId, onClose }) {
  const [productId, setProductId] = useState(initial?.id || '')
  const [qty, setQty] = useState('')
  const [received, setReceived] = useState(slToday())
  const [expiry, setExpiry] = useState('')
  const [touched, setTouched] = useState(false)
  const [batchNo, setBatchNo] = useState('')
  const [supplier, setSupplier] = useState('')
  const [unitCost, setUnitCost] = useState('')
  const [err, setErr] = useState('')
  const product = products.find((p) => p.id === productId)
  const shelf = product?.shelf_life_days

  // Default expiry = received date + the product's usual shelf life (still editable).
  useEffect(() => {
    if (touched) return
    setExpiry(shelf && received ? addDays(received, shelf) : '')
  }, [productId, received, shelf, touched])

  async function save(e) {
    e.preventDefault()
    if (!product) return setErr('Choose a product')
    if (!(Number(qty) > 0)) return setErr('Enter a quantity greater than 0')
    if (expiry && expiry < received) return setErr('The expiry date is before the received date')
    await enqueue('stock.receive', {
      id: crypto.randomUUID(), productId, qty: Number(qty), receivedDate: received, expiryDate: expiry || null,
      unitCost: unitCost === '' ? null : Number(unitCost), supplier: supplier.trim() || null, batchNo: batchNo.trim() || null,
    }, branchId)
    onClose()
  }

  return (
    <Modal title="Receive stock" onClose={onClose}>
      <form onSubmit={save}>
        <Field label="Product">
          <select required value={productId} onChange={(e) => { setProductId(e.target.value); setTouched(false) }} autoFocus={!initial}>
            <option value="">— choose —</option>
            {products.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}
          </select>
        </Field>
        <div className="grid2">
          <Field label={`Quantity received (${product?.unit || 'kg'})`}><input required type="number" min="0" step="0.001" inputMode="decimal" autoFocus={!!initial} value={qty} onChange={(e) => setQty(e.target.value)} /></Field>
          <Field label="Received date"><input required type="date" value={received} max={slToday()} onChange={(e) => setReceived(e.target.value)} /></Field>
        </div>
        <Field label="Expiry date" hint={product ? (shelf ? `Filled in from the usual shelf life of ${shelf} days - change it if this lot is different.` : 'No shelf life set for this product, so no default. Set one under Products to fill this in automatically.') : undefined}>
          <input type="date" value={expiry} onChange={(e) => { setExpiry(e.target.value); setTouched(true) }} />
        </Field>
        <div className="grid2">
          <Field label="Batch / lot no. (optional)"><input value={batchNo} onChange={(e) => setBatchNo(e.target.value)} /></Field>
          <Field label="Cost per unit (Rs, optional)"><input type="number" min="0" step="0.01" inputMode="decimal" value={unitCost} onChange={(e) => setUnitCost(e.target.value)} /></Field>
        </div>
        <Field label="Supplier (optional)"><input value={supplier} onChange={(e) => setSupplier(e.target.value)} /></Field>
        {err && <Banner kind="bad">{err}</Banner>}
        <p className="muted sm" style={{ marginTop: 0 }}>Works offline - it is saved on this device and uploaded when you are back online.</p>
        <div className="row gap end"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn primary">Save batch</button></div>
      </form>
    </Modal>
  )
}

function AdjustForm({ product, current, branchId, onClose }) {
  const [mode, setMode] = useState('remove')
  const [qty, setQty] = useState('')
  const [reason, setReason] = useState('wastage')
  const [err, setErr] = useState('')
  async function save(e) {
    e.preventDefault()
    const n = Number(qty)
    if (!(n >= 0) || qty === '') return setErr('Enter a quantity')
    const delta = mode === 'remove' ? -n : n - current
    if (delta === 0) return setErr('No change')
    if (delta > 0) return setErr('To add stock use "Receive stock" so the batch gets an expiry date')
    await enqueue('stock.adjust', { productId: product.id, delta, reason: mode === 'set' ? 'count correction' : reason }, branchId)
    onClose()
  }
  return (
    <Modal title={`Adjust stock · ${product.name}`} onClose={onClose}>
      <p className="muted">Current: <b>{fmtQty(current, product.unit)}</b>. Works offline - the change syncs automatically. Stock is taken from the batches that expire first.</p>
      <form onSubmit={save}>
        <div className="pay-methods" style={{ gridTemplateColumns: 'repeat(2, 1fr)' }}>
          {[['remove', 'Remove'], ['set', 'Set count to']].map(([k, l]) => (
            <button type="button" key={k} className={`pm ${mode === k ? 'active' : ''}`} onClick={() => setMode(k)}>{l}</button>
          ))}
        </div>
        <Field label={`Quantity (${product.unit})`}><input autoFocus type="number" min="0" step="0.001" inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} /></Field>
        {mode === 'remove' && (
          <Field label="Reason">
            <select value={reason} onChange={(e) => setReason(e.target.value)}>
              <option value="wastage">Wastage / spoilage</option><option value="damaged">Damaged</option>
              <option value="expired">Expired</option><option value="transfer">Transfer to another branch</option><option value="other">Other</option>
            </select>
          </Field>
        )}
        {err && <div className="banner bad">{err}</div>}
        <div className="row gap end"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn primary">Save</button></div>
      </form>
    </Modal>
  )
}
