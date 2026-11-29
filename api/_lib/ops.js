import { tx, isDup, isConstraintError } from './db.js'
import { HttpError, can, requirePerm, requireBranchAccess } from './auth.js'

const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function changeStock(c, { branchId, productId, delta, reason, orderId, userId }) {
  await c.query(
    `INSERT INTO stock (branch_id, product_id, qty) VALUES ($1,$2,$3)
     ON DUPLICATE KEY UPDATE qty = qty + VALUES(qty)`,
    [branchId, productId, delta],
  )
  await c.query(
    `INSERT INTO stock_movements (branch_id, product_id, delta, reason, order_id, user_id)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [branchId, productId, delta, reason, orderId || null, userId || null],
  )
}

async function createOrder(c, user, branchId, p) {
  requirePerm(user, 'pos.sell')
  if (!UUID.test(p.id || '')) throw new HttpError(400, 'Invalid order id')
  if (!p.receiptNo) throw new HttpError(400, 'Missing receipt number')
  if (!Array.isArray(p.items) || !p.items.length) throw new HttpError(400, 'Order has no items')

  const items = p.items.map((i) => {
    const qty = Number(i.qty)
    const unitPrice = Number(i.unitPrice)
    if (!(qty > 0) || !(unitPrice >= 0)) throw new HttpError(400, 'Invalid line item')
    return { productId: i.productId, name: String(i.name), unit: String(i.unit), qty, unitPrice, lineTotal: r2(qty * unitPrice) }
  })
  const subtotal = r2(items.reduce((s, i) => s + i.lineTotal, 0))
  const discount = r2(Math.max(0, Number(p.discount) || 0))
  if (discount > 0 && !can(user, 'pos.discount')) throw new HttpError(403, 'Discount not permitted')
  if (discount > subtotal) throw new HttpError(400, 'Discount exceeds subtotal')
  const total = r2(subtotal - discount)
  const method = ['cash', 'card', 'qr'].includes(p.paymentMethod) ? p.paymentMethod : 'cash'
  const tendered = method === 'cash' && p.tendered != null ? r2(p.tendered) : null
  const change = tendered != null ? r2(Math.max(0, tendered - total)) : null

  // Attribute the sale to the cashier who rang it up, even if someone else syncs later.
  let sellerId = user.id
  if (p.userId && UUID.test(p.userId)) {
    const s = await c.query('SELECT id FROM users WHERE id = $1', [p.userId])
    if (s.rows[0]) sellerId = s.rows[0].id
  }

  const existing = await c.query('SELECT id FROM orders WHERE id = $1', [p.id])
  if (existing.rows[0]) return // already stored
  await c.query(
    `INSERT INTO orders (id, receipt_no, branch_id, user_id, subtotal, discount, total,
                         payment_method, tendered, change_due, note, device_id, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [p.id, p.receiptNo, branchId, sellerId, subtotal, discount, total, method, tendered, change,
     p.note || null, p.deviceId || null, p.createdAt ? new Date(p.createdAt) : new Date()],
  )

  for (const i of items) {
    // Snapshot the current cost price (server-side, so it cannot be tampered with offline).
    const cost = (await c.query('SELECT cost FROM products WHERE id = $1', [i.productId])).rows[0]?.cost ?? 0
    await c.query(
      `INSERT INTO order_items (order_id, product_id, name, unit, qty, unit_price, unit_cost, line_total)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [p.id, i.productId, i.name, i.unit, i.qty, i.unitPrice, cost, i.lineTotal],
    )
    await changeStock(c, { branchId, productId: i.productId, delta: -i.qty, reason: 'sale', orderId: p.id, userId: sellerId })
  }
}

async function adjustStock(c, user, branchId, p) {
  requirePerm(user, 'inventory.adjust')
  const delta = Number(p.delta)
  if (!p.productId || !Number.isFinite(delta) || delta === 0) throw new HttpError(400, 'Invalid adjustment')
  await changeStock(c, {
    branchId, productId: p.productId, delta,
    reason: String(p.reason || 'adjustment').slice(0, 80), userId: user.id,
  })
}

const HANDLERS = { 'order.create': createOrder, 'stock.adjust': adjustStock }

// Applies one queued offline operation atomically and idempotently.
export async function applyOp(user, branchId, op) {
  const handler = HANDLERS[op.type]
  try {
    if (!UUID.test(op.opId || '')) throw new HttpError(400, 'Invalid operation id')
    if (!handler) throw new HttpError(400, `Unknown operation type: ${op.type}`)
    requireBranchAccess(user, branchId)
    await tx(async (c) => {
      try {
        await c.query('INSERT INTO sync_ops (op_id, type, user_id) VALUES ($1,$2,$3)', [op.opId, op.type, user.id])
      } catch (e) {
        if (isDup(e)) return // replayed batch: already applied
        throw e
      }
      await handler(c, user, branchId, op.payload || {})
    })
    return { opId: op.opId, ok: true }
  } catch (e) {
    const permanent = e instanceof HttpError || isConstraintError(e)
    if (!permanent) throw e // transient (DB down etc.): let the client retry later
    return { opId: op.opId, ok: false, error: e.message }
  }
}
