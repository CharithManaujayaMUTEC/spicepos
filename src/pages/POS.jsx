import { useEffect, useMemo, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { useLocation, useNavigate } from 'react-router-dom'
import { db, getDeviceId } from '../lib/db.js'
import { enqueue, useSyncState, logEvent } from '../lib/sync.js'
import { useExpiry } from '../lib/expiry.js'
import { localAmend } from '../lib/orderLocal.js'
import { useMyShift, activeShiftId } from '../lib/shift.js'
import { ShiftPanel, DrawerDialog } from '../components/ShiftPanel.jsx'
import { useAuth } from '../lib/auth.jsx'
import { money, fmtQty, round2, receiptNo } from '../lib/format.js'
import { Modal, Field, Banner } from '../components/ui.jsx'
import Receipt from '../components/Receipt.jsx'
import Icon from '../components/Icon.jsx'
import { productImg } from '../lib/img.js'

const QUICK_G = [50, 100, 250, 500, 1000]

function QtyPicker({ product, onAdd, onClose }) {
  const [grams, setGrams] = useState('')
  const isKg = product.unit === 'kg'
  const add = (g) => {
    const v = Number(g)
    if (!(v > 0)) return
    onAdd(isKg ? v / 1000 : v)
  }
  return (
    <Modal title={product.name} onClose={onClose}>
      <img className="picker-img" src={productImg(product)} alt="" />
      <p className="muted">{money(product.price)} per {product.unit}{product.name_si ? ` · ${product.name_si}` : ''}</p>
      {isKg && (
        <div className="quick">
          {QUICK_G.map((g) => <button key={g} className="btn" onClick={() => add(g)}>{g >= 1000 ? `${g / 1000} kg` : `${g} g`}</button>)}
        </div>
      )}
      <form onSubmit={(e) => { e.preventDefault(); add(grams) }}>
        <Field label={isKg ? 'Custom weight (grams)' : 'Quantity (pcs)'}>
          <input autoFocus type="number" min="0" step={isKg ? '1' : '1'} inputMode="decimal" value={grams} onChange={(e) => setGrams(e.target.value)} />
        </Field>
        {Number(grams) > 0 && <p>Line total: <b>{money(round2((isKg ? grams / 1000 : grams) * product.price))}</b></p>}
        <button className="btn primary block">Add to order</button>
      </form>
    </Modal>
  )
}

function HoldDialog({ count, onClose, onHold }) {
  const [label, setLabel] = useState('')
  return (
    <Modal title="Hold this order" onClose={onClose}>
      <p className="muted" style={{ marginTop: 0 }}>Park the {count} item{count > 1 ? 's' : ''} while you serve someone else. Resume it any time from <b>Held orders</b> (stored on this device).</p>
      <form onSubmit={(e) => { e.preventDefault(); onHold(label.trim()) }}>
        <Field label="Name for this order (optional)"><input autoFocus placeholder="e.g. Customer in blue shirt" value={label} onChange={(e) => setLabel(e.target.value)} /></Field>
        <div className="row gap end"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn primary"><Icon name="pause" size={15} /> Hold order</button></div>
      </form>
    </Modal>
  )
}

function HeldList({ held, onClose, onResume, onDelete }) {
  return (
    <Modal title="Held orders" onClose={onClose}>
      {!held.length && <div className="empty">No orders on hold.</div>}
      <ul className="list">
        {held.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).map((h) => {
          const t = round2(h.cart.reduce((x, l) => x + round2(l.qty * l.unitPrice), 0))
          return (
            <li key={h.id}>
              <div className="grow">
                <b>{h.label}</b>
                <small className="muted" style={{ display: 'block' }}>{h.cart.length} item{h.cart.length > 1 ? 's' : ''} · {money(t)} · {new Date(h.createdAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}</small>
              </div>
              <button className="btn sm primary" onClick={() => onResume(h)}>Resume</button>
              <button className="icon-btn" onClick={() => onDelete(h)} aria-label="Delete"><Icon name="trash" size={16} /></button>
            </li>
          )
        })}
      </ul>
    </Modal>
  )
}

export default function POS() {
  const { user, can, branch, branchId } = useAuth()
  const sync = useSyncState()
  const products = useLiveQuery(() => db.products.orderBy('code').toArray(), [], [])
  const categories = useLiveQuery(() => db.categories.toArray(), [], [])
  const stock = useLiveQuery(() => db.stock.toArray(), [], [])
  const stockMap = useMemo(() => new Map(stock.map((s) => [s.product_id, Number(s.qty)])), [stock])

  const [q, setQ] = useState('')
  const [cat, setCat] = useState('all')
  const [cart, setCart] = useState([])
  const [picker, setPicker] = useState(null)
  const [pay, setPay] = useState('cash')
  const [tendered, setTendered] = useState('')
  const [discount, setDiscount] = useState('')
  const [receipt, setReceipt] = useState(null)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [holdOpen, setHoldOpen] = useState(false)
  const [heldOpen, setHeldOpen] = useState(false)
  const { shift, required: shiftRequired, loading: shiftLoading } = useMyShift()
  const [shiftOpen, setShiftOpen] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false)
  // Users who run shifts can only sell while their shift is running (not before opening, not on a break).
  const locked = shiftRequired && !shiftLoading && (!shift || shift.status !== 'open')
  const [notice, setNotice] = useState('')
  const exp = useExpiry()
  // The phone cart is a history entry, so the phone's own Back button (or swipe) closes it too.
  const location = useLocation()
  const navigate = useNavigate()
  const cartOpen = !!location.state?.cart
  const openCart = () => navigate('.', { state: { cart: true } })
  const closeCart = () => {
    if (!cartOpen) return
    if ((window.history.state?.idx ?? 0) > 0) navigate(-1)
    else navigate('.', { replace: true, state: null })
  }
  // "Add items to a billed order": the Orders page opens the POS with the order to extend.
  const [amend, setAmend] = useState(() => location.state?.amend || null)
  const held = useLiveQuery(() => db.held.where('branchId').equals(branchId || '').toArray(), [branchId], [])
  const searchRef = useRef(null)
  const latest = useRef({})
  const imgMap = useMemo(() => new Map(products.map((p) => [p.id, productImg(p)])), [products])

  const catName = useMemo(() => new Map(categories.map((c) => [c.id, c.name])), [categories])
  const visible = useMemo(() => {
    const s = q.trim().toLowerCase()
    return products.filter((p) =>
      (cat === 'all' || p.category_id === cat) &&
      (!s || [p.name, p.name_si, p.code, p.barcode].some((x) => x && String(x).toLowerCase().includes(s))))
  }, [products, q, cat])

  function addQty(p, qty) {
    setCart((c) => {
      const i = c.findIndex((l) => l.productId === p.id)
      if (i >= 0) return c.map((l, k) => (k === i ? { ...l, qty: round2000(l.qty + qty) } : l))
      return [...c, { id: crypto.randomUUID(), productId: p.id, name: p.name, unit: p.unit, qty, unitPrice: Number(p.price) }]
    })
  }
  const round2000 = (n) => Math.round(n * 1000) / 1000

  function pick(p) {
    const ex = exp.byProduct.get(p.id)
    if (ex?.expiredQty > 0 && (stockMap.get(p.id) ?? 0) - ex.expiredQty <= 0) {
      setNotice(`${p.name}: all remaining stock has expired and cannot be sold. Write it off in Inventory.`)
      return
    }
    if (p.unit === 'pcs') addQty(p, 1)
    else setPicker(p)
  }

  // A barcode scanner types the code then presses Enter.
  function onSearchEnter(e) {
    if (e.key !== 'Enter') return
    const s = q.trim()
    if (!s) return
    const hit = products.find((p) => p.barcode === s || p.code === s)
    if (hit) { pick(hit); setQ('') }
  }

  latest.current = { products, pick, blocked: !!picker || !!receipt }

  // Barcode scanners type the code very fast and press Enter. Listen on the whole page so scanning
  // works even when the search box is not focused (the search box has its own handler).
  useEffect(() => {
    let buf = '', last = 0
    const onKey = (e) => {
      const { products: list, pick: add, blocked } = latest.current
      const t = e.target
      if (blocked || e.ctrlKey || e.metaKey || e.altKey) return
      if (t && ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName)) return
      const now = Date.now()
      if (now - last > 80) buf = ''
      last = now
      if (e.key === 'Enter') {
        const code = buf
        buf = ''
        const hit = code.length >= 2 && list.find((p) => p.barcode === code || p.code === code)
        if (hit) { e.preventDefault(); add(hit) }
      } else if (e.key.length === 1) buf += e.key
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const step = (l) => (l.unit === 'kg' ? 0.1 : 1)
  const bump = (idx, d) => setCart((c) => c.flatMap((l, k) => {
    if (k !== idx) return [l]
    const n = round2000(l.qty + d * step(l))
    return n > 0 ? [{ ...l, qty: n }] : []
  }))

  const autoLabel = () => `Hold ${new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`
  async function saveHold(label) {
    const rec = { id: crypto.randomUUID(), branchId, label: label || autoLabel(), createdAt: new Date().toISOString(), cart, discount, pay }
    await db.held.put(rec)
    const t = round2(cart.reduce((x, l) => x + round2(l.qty * l.unitPrice), 0))
    logEvent('order.hold', `Put an order on hold "${rec.label}" (${cart.length} item${cart.length > 1 ? 's' : ''}, ${money(t)})`, { items: cart.map((l) => `${l.name} x ${l.qty}${l.unit}`) })
    return rec
  }
  async function holdCurrent(label) {
    if (!cart.length) return
    const rec = await saveHold(label)
    setCart([]); setTendered(''); setDiscount(''); setPay('cash'); setHoldOpen(false); closeCart()
    setNotice(`Order held as "${rec.label}". Find it under Held orders.`)
    searchRef.current?.focus()
  }
  async function resume(h) {
    if (cart.length) {
      if (!confirm('Your current order has items. Put it on hold and open the held order?')) return
      await saveHold()
    }
    setCart(h.cart); setDiscount(h.discount || ''); setPay(h.pay || 'cash'); setTendered('')
    await db.held.delete(h.id)
    logEvent('order.resume', `Resumed held order "${h.label}"`, null)
    setHeldOpen(false)
    if (window.matchMedia('(max-width: 900px)').matches) openCart()
  }
  async function dropHeld(h) {
    if (!confirm(`Delete held order "${h.label}"? Its items are discarded.`)) return
    await db.held.delete(h.id)
    logEvent('order.hold_delete', `Deleted held order "${h.label}"`, null)
  }

  const subtotal = round2(cart.reduce((s, l) => s + round2(l.qty * l.unitPrice), 0))
  const disc = Math.min(Math.max(0, Number(discount) || 0), subtotal)
  const total = amend ? subtotal : round2(subtotal - disc)
  const paid = pay === 'cash' && tendered !== '' ? Number(tendered) : total
  const change = pay === 'cash' ? round2(Math.max(0, paid - total)) : 0
  const short = pay === 'cash' && tendered !== '' && paid < total

  async function placeOrder() {
    setErr('')
    if (!cart.length) return
    if (short) return setErr('Amount received is less than the total')
    if (!branch) return setErr('No branch selected')
    setBusy(true)
    try {
      if (amend) {
        const items = cart.map((l) => ({ ...l }))
        const added = round2(items.reduce((x, l) => x + round2(l.qty * l.unitPrice), 0))
        const aPaid = pay === 'cash' && tendered !== '' ? Number(tendered) : added
        if (pay === 'cash' && tendered !== '' && aPaid < added) { setBusy(false); return setErr('Amount received is less than the amount due') }
        const createdAt = new Date().toISOString()
        const payload = { orderId: amend.id, createdAt, shiftId: await activeShiftId(branchId), paymentMethod: pay, tendered: pay === 'cash' ? aPaid : null, items }
        await localAmend(amend.id, items, { method: pay, tendered: payload.tendered, userName: user.fullName })
        await enqueue('order.amend', payload, branchId)
        setReceipt({
          __amend: true, title: 'Added items', receipt_no: amend.receipt_no, created_at: createdAt, cashier: user.fullName, status: 'completed',
          subtotal: added, discount: 0, total: added, payment_method: pay, tendered: payload.tendered, change_due: pay === 'cash' ? round2(Math.max(0, aPaid - added)) : null,
          items: items.map((l) => ({ name: l.name, unit: l.unit, qty: l.qty, unit_price: l.unitPrice, line_total: round2(l.qty * l.unitPrice) })),
        })
        setCart([]); setTendered(''); setPay('cash'); setAmend(null); closeCart()
        return
      }
      const id = crypto.randomUUID()
      const createdAt = new Date().toISOString()
      const payload = {
        id, receiptNo: receiptNo(branch.code), createdAt, userId: user.id, shiftId: await activeShiftId(branchId), discount: disc,
        paymentMethod: pay, tendered: pay === 'cash' ? paid : null, note: null,
        items: cart.map((l) => ({ ...l })),
      }
      // Local copy of the order (so history & reprint work offline).
      const local = {
        id, receipt_no: payload.receiptNo, branch_id: branchId, branch_code: branch.code, status: 'completed',
        subtotal, discount: disc, total, payment_method: pay, tendered: payload.tendered,
        change_due: pay === 'cash' ? change : null, created_at: createdAt, cashier: user.fullName,
        item_count: cart.length, synced: false,
        returned_total: 0, events: [],
        items: cart.map((l) => ({ id: l.id, product_id: l.productId, name: l.name, unit: l.unit, qty: l.qty, returned_qty: 0, restocked_qty: 0, unit_price: l.unitPrice, line_total: round2(l.qty * l.unitPrice) })),
      }
      await db.orders.put(local)
      await enqueue('order.create', { ...payload, deviceId: await getDeviceId() }, branchId)
      setReceipt(local)
      setCart([]); setTendered(''); setDiscount(''); setPay('cash'); closeCart()
      searchRef.current?.focus()
    } catch (e) {
      setErr(e.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="pos">
      {locked && (
        <div className="shift-lock">
          <div className="card pad">
            <Icon name={shift ? 'pause' : 'clock'} size={30} />
            <h3>{shift ? 'Shift paused' : 'No shift open'}</h3>
            <p className="muted">{shift ? 'You are on a break. Resume your shift to keep selling.' : 'Open your shift and enter the opening cash float to start selling.'}</p>
            <button className="btn primary lg" onClick={() => setShiftOpen(true)}>{shift ? 'Resume shift' : 'Open shift'}</button>
          </div>
        </div>
      )}
      <section className="pos-left">
        {amend && (
          <div className="banner info" style={{ margin: 0 }}>
            <Icon name="receipt" size={18} />
            <span>Adding items to billed order <b>{amend.receipt_no}</b>. Only the new items are charged now.</span>
            <button className="btn sm ghost" onClick={() => { setAmend(null); setCart([]) }}>Cancel</button>
          </div>
        )}
        {notice && (
          <div className="banner warn" style={{ margin: 0 }}>
            <span>{notice}</span>
            <button className="btn sm ghost" onClick={() => setNotice('')}>OK</button>
          </div>
        )}
        <div className="searchbar">
          <Icon name="search" size={19} />
          <input ref={searchRef} autoFocus className="search" placeholder="Search name, code or scan a barcode…"
            value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onSearchEnter} />
          <span className="scan-hint"><Icon name="barcode" size={14} /> Scanner ready</span>
          {can('shifts.operate') && <button className="btn sm" onClick={() => setDrawerOpen(true)} title="Open the cash drawer (no sale)"><Icon name="cash" size={15} /> Drawer</button>}
        </div>
        <div className="cats">
          <button className={`cat ${cat === 'all' ? 'active' : ''}`} onClick={() => setCat('all')}>
            <b>All</b><small>{products.length} items</small>
          </button>
          {categories.map((c) => (
            <button key={c.id} className={`cat ${cat === c.id ? 'active' : ''}`} onClick={() => setCat(c.id)}>
              <b>{c.name}</b><small>{products.filter((p) => p.category_id === c.id).length} items</small>
            </button>
          ))}
        </div>
        {!products.length && (
          <Banner kind="info">
            No products on this device yet. {sync.online ? 'Add products in the Products page.' : 'Connect to the internet once to download the catalogue.'}
          </Banner>
        )}
        <div className="grid-products">
          {visible.map((p) => {
            const ex = exp.byProduct.get(p.id)
            const st = (stockMap.get(p.id) ?? 0) - (ex?.expiredQty || 0)
            const allExpired = ex?.expiredQty > 0 && st <= 0
            return (
              <button key={p.id} className="pcard" onClick={() => pick(p)}>
                <div className="pimg">
                  <img src={productImg(p)} alt="" loading="lazy" />
                  <span className="pcode">{p.code}</span>
                  <span className={`stock ${st <= (Number(p.reorder_level) || 0) ? 'low' : ''}`}>{fmtQty(st, p.unit)}</span>
                  {allExpired && <span className="exp-chip bad">Expired</span>}
                  {!allExpired && ex?.nextState === 'soon' && <span className="exp-chip">Exp in {ex.nextDays === 0 ? 'today' : `${ex.nextDays}d`}</span>}
                </div>
                <div className="pbody">
                  <b>{p.name}</b>
                  {p.name_si && <span className="si">{p.name_si}</span>}
                  <span className="price">{money(p.price)}<small> / {p.unit}</small></span>
                </div>
              </button>
            )
          })}
        </div>
      </section>

      <aside className={`pos-right card ${cartOpen ? 'open' : ''}`}>
        <div className="order-head">
          <button className="back-btn" onClick={closeCart} aria-label="Back to products"><Icon name="back" size={20} /> Products</button>
          <h3>Current order{cart.length > 0 && <span className="count-pill">{cart.length}</span>}</h3>
          <small className="muted only-desktop">{branch?.name}</small>
        </div>
        {!amend && (
          <div className="hold-row">
            <button className="btn sm" disabled={!cart.length} onClick={() => setHoldOpen(true)}><Icon name="pause" size={14} /> Hold order</button>
            <button className="btn sm" onClick={() => setHeldOpen(true)}>Held orders{held.length > 0 && <span className="count-pill">{held.length}</span>}</button>
          </div>
        )}
        {amend && <div className="amend-note">Adding to <b>{amend.receipt_no}</b></div>}
        <div className="cart">
          {!cart.length && (
            <div className="empty">
              Your order is empty
              <button className="btn primary sheet-close" style={{ marginTop: 14 }} onClick={closeCart}><Icon name="leaf" size={16} /> Browse products</button>
            </div>
          )}
          {cart.map((l, idx) => (
            <div key={l.id || l.productId} className="cart-line">
              <img className="thumb" src={imgMap.get(l.productId)} alt="" />
              <div className="grow">
                <b>{l.name}</b>
                <small className="muted">{money(l.unitPrice)} / {l.unit}</small>
              </div>
              <div className="stepper">
                <button onClick={() => bump(idx, -1)}>−</button>
                <span>{fmtQty(l.qty, l.unit)}</span>
                <button onClick={() => bump(idx, 1)}>+</button>
              </div>
              <b className="line-total">{money(round2(l.qty * l.unitPrice))}</b>
              <button className="icon-btn" onClick={() => setCart(cart.filter((_, k) => k !== idx))} aria-label="Remove"><Icon name="trash" size={17} /></button>
            </div>
          ))}
        </div>

        <div className="totals">
          <div className="row between"><span>Subtotal</span><span>{money(subtotal)}</span></div>
          {can('pos.discount') && !amend && (
            <div className="row between">
              <span>Discount (Rs)</span>
              <input className="mini" type="number" min="0" value={discount} onChange={(e) => setDiscount(e.target.value)} />
            </div>
          )}
          <div className="row between total"><b>Total</b><b>{money(total)}</b></div>
        </div>

        <div className="pay-methods">
          {[['cash', 'Cash', 'cash'], ['card', 'Card', 'card'], ['qr', 'QR', 'qr']].map(([k, label, icon]) => (
            <button key={k} className={`pm ${pay === k ? 'active' : ''}`} onClick={() => setPay(k)}><Icon name={icon} size={17} />{label}</button>
          ))}
        </div>
        {pay === 'cash' && (
          <div className="row between gap">
            <input className="grow" type="number" min="0" placeholder="Amount received" value={tendered} onChange={(e) => setTendered(e.target.value)} />
            <b className={short ? 'text-bad' : ''}>Change: {money(change)}</b>
          </div>
        )}
        {err && <Banner kind="bad">{err}</Banner>}
        <button className="btn primary block lg" disabled={!cart.length || busy} onClick={placeOrder}>
          {amend ? `Add to order · ${money(total)}` : `Place order · ${money(total)}`}
        </button>
        {!sync.online && <small className="muted center">Offline - order will be saved and synced later</small>}
      </aside>

      {cart.length > 0 && !cartOpen && (
        <button className="cart-bar" onClick={openCart}>
          <span className="badge">{cart.length}</span> View order <b>{money(total)}</b>
        </button>
      )}

      {picker && <QtyPicker product={picker} onClose={() => setPicker(null)} onAdd={(qty) => { addQty(picker, qty); setPicker(null); searchRef.current?.focus() }} />}
      {receipt && <Receipt order={receipt} branch={branch} onClose={() => { const wasAmend = receipt.__amend; setReceipt(null); if (wasAmend) navigate('/orders') }} />}
      {shiftOpen && <ShiftPanel onClose={() => setShiftOpen(false)} />}
      {drawerOpen && <DrawerDialog onClose={() => setDrawerOpen(false)} />}
      {holdOpen && <HoldDialog count={cart.length} onClose={() => setHoldOpen(false)} onHold={holdCurrent} />}
      {heldOpen && <HeldList held={held} onClose={() => setHeldOpen(false)} onResume={resume} onDelete={dropHeld} />}
    </div>
  )
}
