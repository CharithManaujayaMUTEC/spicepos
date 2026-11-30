import { db } from './db.js'
import { round2 } from './format.js'

// Optimistic updates of the local copy of an order, so the Orders screen reflects an add-on or a return
// immediately - even offline. The server applies the same rules; the next refresh replaces this copy.

export async function localAmend(orderId, items, { method, tendered, userName }) {
  const o = await db.orders.get(orderId)
  if (!o) return
  const now = new Date().toISOString()
  const added = round2(items.reduce((s, i) => s + round2(i.qty * i.unitPrice), 0))
  const lines = items.map((i) => ({
    id: i.id, product_id: i.productId, name: i.name, unit: i.unit, qty: i.qty, returned_qty: 0, restocked_qty: 0,
    unit_price: i.unitPrice, line_total: round2(i.qty * i.unitPrice), added_at: now,
  }))
  await db.orders.put({
    ...o,
    items: [...(o.items || []), ...lines],
    subtotal: round2(Number(o.subtotal) + added),
    total: round2(Number(o.total) + added),
    item_count: (o.item_count || 0) + lines.length,
    events: [...(o.events || []), {
      id: crypto.randomUUID(), type: 'add', amount: added, method, tendered, user_name: userName, created_at: now,
      details: { items: items.map((i) => ({ name: i.name, qty: i.qty, unit: i.unit, total: round2(i.qty * i.unitPrice) })) },
    }],
  })
  return added
}

// Refund for a set of lines: pro-rated for any order-level discount (same rule as the server).
export function refundFor(order, picks) {
  const ratio = Number(order.subtotal) > 0 ? Number(order.total) / Number(order.subtotal) : 1
  let refund = 0
  for (const p of picks) {
    const it = order.items.find((x) => x.id === p.itemId)
    if (it) refund += round2(p.qty * Number(it.unit_price) * ratio)
  }
  return round2(Math.min(refund, Number(order.total) - Number(order.returned_total || 0)))
}

export async function localReturn(orderId, picks, { method, reason, restock, userName }) {
  const o = await db.orders.get(orderId)
  if (!o || !o.items) return 0
  const refund = refundFor(o, picks)
  const now = new Date().toISOString()
  const names = []
  const items = o.items.map((it) => {
    const p = picks.find((x) => x.itemId === it.id)
    if (!p) return it
    names.push(`${it.name} x ${p.qty}${it.unit}`)
    return {
      ...it,
      returned_qty: Math.round((Number(it.returned_qty || 0) + p.qty) * 1000) / 1000,
      restocked_qty: Math.round((Number(it.restocked_qty || 0) + (restock ? p.qty : 0)) * 1000) / 1000,
    }
  })
  await db.orders.put({
    ...o, items, returned_total: round2(Number(o.returned_total || 0) + refund),
    events: [...(o.events || []), { id: crypto.randomUUID(), type: 'return', amount: refund, method, reason, user_name: userName, created_at: now, details: { items: names, restock } }],
  })
  return refund
}
