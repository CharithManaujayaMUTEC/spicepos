import { tx, isDup, isConstraintError, uid } from './db.js'
import { HttpError, can, requirePerm, requireBranchAccess } from './auth.js'
import { audit, rs } from './audit.js'
import { openShift, pauseShift, resumeShift, shiftCash, closeShift } from './shifts.js'
import { allocateSale, consumeBatches, restoreToBatches, slToday, isDateStr, r3 } from './batches.js'

const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function changeStock(c, { branchId, productId, delta, reason, orderId, userId }) {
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

function buildItems(raw) {
  if (!Array.isArray(raw) || !raw.length) throw new HttpError(400, 'No items')
  return raw.map((i) => {
    const qty = Number(i.qty)
    const unitPrice = Number(i.unitPrice)
    if (!(qty > 0) || !(unitPrice >= 0)) throw new HttpError(400, 'Invalid line item')
    return {
      id: UUID.test(i.id || '') ? i.id : uid(), productId: i.productId, name: String(i.name), unit: String(i.unit),
      qty, unitPrice, lineTotal: r2(qty * unitPrice),
    }
  })
}

// Insert sold lines, take the stock from the earliest-expiring batches and keep a cost snapshot.
async function sellItems(c, { orderId, branchId, items, userId, addedAt }) {
  for (const i of items) {
    const cost = (await c.query('SELECT cost FROM products WHERE id = $1', [i.productId])).rows[0]?.cost ?? 0
    await c.query(
      `INSERT INTO order_items (id, order_id, product_id, name, unit, qty, unit_price, unit_cost, line_total, added_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [i.id, orderId, i.productId, i.name, i.unit, i.qty, i.unitPrice, cost, i.lineTotal, addedAt || null],
    )
    await allocateSale(c, { branchId, productId: i.productId, qty: i.qty, orderItemId: i.id })
    await changeStock(c, { branchId, productId: i.productId, delta: -i.qty, reason: 'sale', orderId, userId })
  }
}

// A sale is tied to the cashier shift it was rung up in (when that shift exists on the server).
async function validShift(c, id) {
  if (!id || !UUID.test(id)) return null
  return (await c.query('SELECT id FROM shifts WHERE id = $1', [id])).rows[0]?.id || null
}

async function createOrder(c, user, branchId, p) {
  requirePerm(user, 'pos.sell')
  if (!UUID.test(p.id || '')) throw new HttpError(400, 'Invalid order id')
  if (!p.receiptNo) throw new HttpError(400, 'Missing receipt number')
  const items = buildItems(p.items)
  const subtotal = r2(items.reduce((s, i) => s + i.lineTotal, 0))
  const discount = r2(Math.max(0, Number(p.discount) || 0))
  if (discount > 0 && !can(user, 'pos.discount')) throw new HttpError(403, 'Discount not permitted')
  if (discount > subtotal) throw new HttpError(400, 'Discount exceeds subtotal')
  const total = r2(subtotal - discount)
  const method = ['cash', 'card', 'qr'].includes(p.paymentMethod) ? p.paymentMethod : 'cash'
  const tendered = method === 'cash' && p.tendered != null ? r2(p.tendered) : null
  const change = tendered != null ? r2(Math.max(0, tendered - total)) : null

  // Attribute the sale to the cashier who rang it up, even if someone else syncs later.
  let seller = { id: user.id, fullName: user.fullName }
  if (p.userId && UUID.test(p.userId)) {
    const s = await c.query('SELECT id, full_name FROM users WHERE id = $1', [p.userId])
    if (s.rows[0]) seller = { id: s.rows[0].id, fullName: s.rows[0].full_name }
  }

  const existing = await c.query('SELECT id FROM orders WHERE id = $1', [p.id])
  if (existing.rows[0]) return // already stored
  await c.query(
    `INSERT INTO orders (id, receipt_no, branch_id, user_id, subtotal, discount, total,
                         payment_method, tendered, change_due, note, device_id, created_at, shift_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
    [p.id, p.receiptNo, branchId, seller.id, subtotal, discount, total, method, tendered, change,
     p.note || null, p.deviceId || null, p.createdAt ? new Date(p.createdAt) : new Date(), await validShift(c, p.shiftId)],
  )
  await sellItems(c, { orderId: p.id, branchId, items, userId: seller.id })
  await audit(c, user, {
    asUser: seller, branchId, action: 'order.create', entity: 'order', entityId: p.id,
    summary: `Billed ${p.receiptNo} - ${rs(total)} (${items.length} item${items.length > 1 ? 's' : ''}, ${method})`,
    details: { receiptNo: p.receiptNo, total, discount, method, device: p.deviceId, items: items.map((i) => `${i.name} x ${i.qty}${i.unit}`) },
  })
}

// Add more items to an order that was already billed (customer remembered something else).
async function amendOrder(c, user, branchId, p) {
  requirePerm(user, 'orders.amend')
  const o = (await c.query('SELECT id, receipt_no, branch_id, status FROM orders WHERE id = $1 FOR UPDATE', [p.orderId])).rows[0]
  if (!o) throw new HttpError(404, 'Order not found on the server (it may not have synced yet)')
  if (o.branch_id !== branchId) throw new HttpError(403, 'Order belongs to another branch')
  if (o.status !== 'completed') throw new HttpError(409, 'Only completed orders can be changed')
  const items = buildItems(p.items)
  const added = r2(items.reduce((s, i) => s + i.lineTotal, 0))
  const method = ['cash', 'card', 'qr'].includes(p.paymentMethod) ? p.paymentMethod : 'cash'
  const tendered = method === 'cash' && p.tendered != null ? r2(p.tendered) : null
  const change = tendered != null ? r2(Math.max(0, tendered - added)) : null
  const when = p.createdAt ? new Date(p.createdAt) : new Date()

  await sellItems(c, { orderId: o.id, branchId, items, userId: user.id, addedAt: when })
  await c.query('UPDATE orders SET subtotal = subtotal + $2, total = total + $2 WHERE id = $1', [o.id, added])
  await c.query(
    `INSERT INTO order_events (id, order_id, type, amount, method, tendered, change_due, user_id, details, created_at, shift_id)
     VALUES ($1,$2,'add',$3,$4,$5,$6,$7,$8,$9,$10)`,
    [uid(), o.id, added, method, tendered, change, user.id,
     JSON.stringify({ items: items.map((i) => ({ name: i.name, qty: i.qty, unit: i.unit, total: i.lineTotal })) }), when, await validShift(c, p.shiftId)])
  await audit(c, user, {
    branchId, action: 'order.amend', entity: 'order', entityId: o.id,
    summary: `Added ${items.length} item${items.length > 1 ? 's' : ''} to ${o.receipt_no} - ${rs(added)} (${method})`,
    details: { receiptNo: o.receipt_no, added, method, items: items.map((i) => `${i.name} x ${i.qty}${i.unit}`) },
  })
}

// Return items from a billed order. The refund is pro-rated for any order-level discount.
async function returnItems(c, user, branchId, p) {
  requirePerm(user, 'orders.return')
  const o = (await c.query(
    'SELECT id, receipt_no, branch_id, status, subtotal, total, returned_total FROM orders WHERE id = $1 FOR UPDATE', [p.orderId])).rows[0]
  if (!o) throw new HttpError(404, 'Order not found on the server (it may not have synced yet)')
  if (o.branch_id !== branchId) throw new HttpError(403, 'Order belongs to another branch')
  if (o.status !== 'completed') throw new HttpError(409, 'Only completed orders can have returns')
  if (!Array.isArray(p.items) || !p.items.length) throw new HttpError(400, 'Nothing selected to return')
  const restock = p.restock !== false
  const method = ['cash', 'card', 'qr'].includes(p.method) ? p.method : 'cash'
  const ratio = Number(o.subtotal) > 0 ? Number(o.total) / Number(o.subtotal) : 1
  const when = p.createdAt ? new Date(p.createdAt) : new Date()

  let refund = 0
  const lines = []
  for (const r of p.items) {
    const it = (await c.query(
      'SELECT id, product_id, name, unit, qty, returned_qty, unit_price FROM order_items WHERE id = $1 AND order_id = $2 FOR UPDATE',
      [r.itemId, o.id])).rows[0]
    if (!it) throw new HttpError(404, 'An item to return was not found on this order')
    const q = r3(r.qty)
    if (!(q > 0) || q > r3(Number(it.qty) - Number(it.returned_qty)) + 0.0005) throw new HttpError(400, `Cannot return that much of ${it.name}`)
    refund += r2(q * Number(it.unit_price) * ratio)
    await c.query('UPDATE order_items SET returned_qty = returned_qty + $2, restocked_qty = restocked_qty + $3 WHERE id = $1', [it.id, q, restock ? q : 0])
    if (restock) {
      await restoreToBatches(c, { orderItemId: it.id, qty: q })
      await changeStock(c, { branchId, productId: it.product_id, delta: q, reason: 'return', orderId: o.id, userId: user.id })
    }
    lines.push(`${it.name} x ${q}${it.unit}`)
  }
  refund = r2(Math.min(refund, Number(o.total) - Number(o.returned_total)))
  await c.query('UPDATE orders SET returned_total = returned_total + $2 WHERE id = $1', [o.id, refund])
  await c.query(
    `INSERT INTO order_events (id, order_id, type, amount, method, reason, user_id, details, created_at, shift_id)
     VALUES ($1,$2,'return',$3,$4,$5,$6,$7,$8,$9)`,
    [uid(), o.id, refund, method, String(p.reason || '').slice(0, 250) || null, user.id, JSON.stringify({ items: lines, restock }), when, await validShift(c, p.shiftId)])
  await audit(c, user, {
    branchId, action: 'order.return', entity: 'order', entityId: o.id,
    summary: `Return on ${o.receipt_no} - refunded ${rs(refund)} (${method})${restock ? '' : ', not restocked'}`,
    details: { receiptNo: o.receipt_no, refund, method, restock, reason: p.reason || null, items: lines },
  })
}

// Receiving stock creates a batch with its own expiry date.
async function receiveStock(c, user, branchId, p) {
  requirePerm(user, 'inventory.adjust')
  const qty = r3(p.qty)
  if (!UUID.test(p.id || '') || !p.productId || !(qty > 0)) throw new HttpError(400, 'Invalid stock receipt')
  const received = isDateStr(p.receivedDate) ? p.receivedDate : slToday()
  let expiry = null
  if (p.expiryDate) {
    if (!isDateStr(p.expiryDate)) throw new HttpError(400, 'Invalid expiry date')
    if (p.expiryDate < received) throw new HttpError(400, 'Expiry date is before the received date')
    expiry = p.expiryDate
  }
  const cost = p.unitCost === '' || p.unitCost == null ? null : r2(p.unitCost)
  await c.query(
    `INSERT INTO stock_batches (id, branch_id, product_id, batch_no, supplier, qty_received, qty_remaining, unit_cost, received_date, expiry_date, note, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$6,$7,$8,$9,$10,$11)`,
    [p.id, branchId, p.productId, String(p.batchNo || '').slice(0, 60) || null, String(p.supplier || '').slice(0, 120) || null,
     qty, cost, received, expiry, String(p.note || '').slice(0, 250) || null, user.id])
  await changeStock(c, { branchId, productId: p.productId, delta: qty, reason: 'received', userId: user.id })
  const prod = (await c.query('SELECT code, name, unit FROM products WHERE id = $1', [p.productId])).rows[0]
  await audit(c, user, {
    branchId, action: 'stock.receive', entity: 'batch', entityId: p.id,
    summary: `Received ${qty} ${prod?.unit || ''} of ${prod?.name || 'product'}${expiry ? `, expires ${expiry}` : ''}`,
    details: { code: prod?.code, qty, expiry, received, unitCost: cost, supplier: p.supplier || null, batchNo: p.batchNo || null },
  })
}

async function adjustStock(c, user, branchId, p) {
  requirePerm(user, 'inventory.adjust')
  const delta = Number(p.delta)
  if (!p.productId || !Number.isFinite(delta) || delta === 0) throw new HttpError(400, 'Invalid adjustment')
  if (delta < 0) await consumeBatches(c, { branchId, productId: p.productId, qty: -delta, batchId: p.batchId })
  const reason = String(p.reason || 'adjustment').slice(0, 80)
  await changeStock(c, { branchId, productId: p.productId, delta, reason, userId: user.id })
  const prod = (await c.query('SELECT code, name, unit FROM products WHERE id = $1', [p.productId])).rows[0]
  await audit(c, user, {
    branchId, action: p.writeOff ? 'stock.writeoff' : 'stock.adjust', entity: 'product', entityId: p.productId,
    summary: `${p.writeOff ? 'Wrote off' : 'Adjusted'} ${prod?.name || 'product'} by ${delta > 0 ? '+' : ''}${delta} ${prod?.unit || ''} (${reason})`,
    details: { code: prod?.code, delta, reason, batchId: p.batchId || null },
  })
}

// Client-side activity (hold / resume / print) that the server cannot see otherwise.
const CLIENT_EVENTS = new Set(['order.hold', 'order.resume', 'order.hold_delete', 'barcode.print', 'receipt.print'])
async function logEvent(c, user, branchId, p) {
  if (!CLIENT_EVENTS.has(p.action)) throw new HttpError(400, 'Unknown event')
  await audit(c, user, {
    branchId, action: p.action, entity: p.entity || null, entityId: p.entityId || null,
    summary: String(p.summary || p.action).slice(0, 300), details: p.details || null,
  })
}

const HANDLERS = {
  'order.create': createOrder,
  'order.amend': amendOrder,
  'order.return': returnItems,
  'stock.receive': receiveStock,
  'stock.adjust': adjustStock,
  'log.event': logEvent,
  'shift.open': openShift,
  'shift.pause': pauseShift,
  'shift.resume': resumeShift,
  'shift.cash': shiftCash,
  'shift.close': closeShift,
}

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
