import { useEffect, useMemo, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { useLocation, useNavigate } from 'react-router-dom'
import { db, getDeviceId } from '../lib/db.js'
import { enqueue, useSyncState } from '../lib/sync.js'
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
      return [...c, { productId: p.id, name: p.name, unit: p.unit, qty, unitPrice: Number(p.price) }]
    })
  }
  const round2000 = (n) => Math.round(n * 1000) / 1000

  function pick(p) {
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

  const subtotal = round2(cart.reduce((s, l) => s + round2(l.qty * l.unitPrice), 0))
  const disc = Math.min(Math.max(0, Number(discount) || 0), subtotal)
  const total = round2(subtotal - disc)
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
      const id = crypto.randomUUID()
      const createdAt = new Date().toISOString()
      const payload = {
        id, receiptNo: receiptNo(branch.code), createdAt, userId: user.id, discount: disc,
        paymentMethod: pay, tendered: pay === 'cash' ? paid : null, note: null,
        items: cart.map((l) => ({ ...l })),
      }
      // Local copy of the order (so history & reprint work offline).
      const local = {
        id, receipt_no: payload.receiptNo, branch_id: branchId, branch_code: branch.code, status: 'completed',
        subtotal, discount: disc, total, payment_method: pay, tendered: payload.tendered,
        change_due: pay === 'cash' ? change : null, created_at: createdAt, cashier: user.fullName,
        item_count: cart.length, synced: false,
        items: cart.map((l) => ({ product_id: l.productId, name: l.name, unit: l.unit, qty: l.qty, unit_price: l.unitPrice, line_total: round2(l.qty * l.unitPrice) })),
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
      <section className="pos-left">
        <div className="searchbar">
          <Icon name="search" size={19} />
          <input ref={searchRef} autoFocus className="search" placeholder="Search name, code or scan a barcode…"
            value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onSearchEnter} />
          <span className="scan-hint"><Icon name="barcode" size={14} /> Scanner ready</span>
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
            const st = stockMap.get(p.id) ?? 0
            return (
              <button key={p.id} className="pcard" onClick={() => pick(p)}>
                <div className="pimg">
                  <img src={productImg(p)} alt="" loading="lazy" />
                  <span className="pcode">{p.code}</span>
                  <span className={`stock ${st <= (Number(p.reorder_level) || 0) ? 'low' : ''}`}>{fmtQty(st, p.unit)}</span>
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
        <div className="cart">
          {!cart.length && (
            <div className="empty">
              Your order is empty
              <button className="btn primary sheet-close" style={{ marginTop: 14 }} onClick={closeCart}><Icon name="leaf" size={16} /> Browse products</button>
            </div>
          )}
          {cart.map((l, idx) => (
            <div key={l.productId} className="cart-line">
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
          {can('pos.discount') && (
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
          Place order · {money(total)}
        </button>
        {!sync.online && <small className="muted center">Offline - order will be saved and synced later</small>}
      </aside>

      {cart.length > 0 && !cartOpen && (
        <button className="cart-bar" onClick={openCart}>
          <span className="badge">{cart.length}</span> View order <b>{money(total)}</b>
        </button>
      )}

      {picker && <QtyPicker product={picker} onClose={() => setPicker(null)} onAdd={(qty) => { addQty(picker, qty); setPicker(null); searchRef.current?.focus() }} />}
      {receipt && <Receipt order={receipt} branch={branch} onClose={() => setReceipt(null)} />}
    </div>
  )
}
