import { uid } from './db.js'

export const r3 = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000

// Today's calendar date in Sri Lanka (fixed UTC+5:30, no DST) as YYYY-MM-DD.
export const slToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10)
export const isDateStr = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !isNaN(new Date(s))

export const addDaysStr = (dateStr, days) => {
  const d = new Date(`${dateStr}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + Number(days))
  return d.toISOString().slice(0, 10)
}

// Sell from the batch that expires first. Expired batches are never sold from.
// Returns the quantity that could not be matched to a batch (stock that was never batched).
export async function allocateSale(c, { branchId, productId, qty, orderItemId }) {
  let left = r3(qty)
  const batches = (await c.query(
    `SELECT id, qty_remaining FROM stock_batches
      WHERE branch_id = $1 AND product_id = $2 AND qty_remaining > 0 AND (expiry_date IS NULL OR expiry_date >= $3)
      ORDER BY expiry_date IS NULL, expiry_date, received_date, created_at FOR UPDATE`,
    [branchId, productId, slToday()])).rows
  for (const b of batches) {
    if (left <= 0) break
    const take = Math.min(left, Number(b.qty_remaining))
    await c.query('UPDATE stock_batches SET qty_remaining = qty_remaining - $2 WHERE id = $1', [b.id, take])
    await c.query('INSERT INTO sale_allocations (id, order_item_id, batch_id, qty) VALUES ($1,$2,$3,$4)', [uid(), orderItemId, b.id, take])
    left = r3(left - take)
  }
  return left
}

// Manual removal (wastage, expiry write-off, count correction). A specific batch can be named;
// otherwise the earliest-expiring batches go first (including expired ones).
export async function consumeBatches(c, { branchId, productId, qty, batchId }) {
  let left = r3(qty)
  const batches = batchId
    ? (await c.query('SELECT id, qty_remaining FROM stock_batches WHERE id=$1 AND branch_id=$2 AND product_id=$3 FOR UPDATE', [batchId, branchId, productId])).rows
    : (await c.query(
      `SELECT id, qty_remaining FROM stock_batches WHERE branch_id=$1 AND product_id=$2 AND qty_remaining > 0
        ORDER BY expiry_date IS NULL, expiry_date, received_date FOR UPDATE`, [branchId, productId])).rows
  for (const b of batches) {
    if (left <= 0) break
    const take = Math.min(left, Number(b.qty_remaining))
    if (take <= 0) continue
    await c.query('UPDATE stock_batches SET qty_remaining = qty_remaining - $2 WHERE id = $1', [b.id, take])
    left = r3(left - take)
  }
  return left
}

// Put returned / voided goods back into the batches they were sold from.
export async function restoreToBatches(c, { orderItemId, qty }) {
  let left = r3(qty)
  const allocs = (await c.query(
    `SELECT id, batch_id, qty, restored_qty FROM sale_allocations
      WHERE order_item_id = $1 AND qty > restored_qty ORDER BY qty DESC FOR UPDATE`, [orderItemId])).rows
  for (const a of allocs) {
    if (left <= 0) break
    const give = Math.min(left, r3(Number(a.qty) - Number(a.restored_qty)))
    await c.query('UPDATE stock_batches SET qty_remaining = qty_remaining + $2 WHERE id = $1', [a.batch_id, give])
    await c.query('UPDATE sale_allocations SET restored_qty = restored_qty + $2 WHERE id = $1', [a.id, give])
    left = r3(left - give)
  }
}
