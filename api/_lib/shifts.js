import { query, uid } from './db.js'
import { HttpError, requirePerm } from './auth.js'
import { audit, rs } from './audit.js'

const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const METHODS = ['cash', 'card', 'qr']
const when = (v) => {
  const d = v ? new Date(v) : new Date()
  return Number.isNaN(d.getTime()) ? new Date() : d
}

// Money taken in a shift, split by payment method.
//  - the original bill (total minus later add-ons), each add-on, and each refund is counted in the shift it happened in
//  - voided orders are left out entirely (the sale is cancelled, so the cash is assumed to have been handed back)
// `run` is query or a transaction's c.query.
export async function shiftTotals(shift, run = query) {
  const id = shift.id
  const moves = (await run(
    `SELECT method, kind, SUM(amount) AS amount, COUNT(*) AS n FROM (
       SELECT o.payment_method AS method, 'sale' AS kind,
              o.total - COALESCE((SELECT SUM(e.amount) FROM order_events e WHERE e.order_id = o.id AND e.type = 'add'), 0) AS amount
         FROM orders o WHERE o.shift_id = $1 AND o.status = 'completed'
       UNION ALL
       SELECT e.method, 'addon', e.amount FROM order_events e JOIN orders o ON o.id = e.order_id
        WHERE e.shift_id = $1 AND e.type = 'add' AND o.status = 'completed'
       UNION ALL
       SELECT e.method, 'refund', e.amount FROM order_events e JOIN orders o ON o.id = e.order_id
        WHERE e.shift_id = $1 AND e.type = 'return' AND o.status = 'completed'
     ) t GROUP BY method, kind`, [id])).rows
  const other = (await run(
    `SELECT count(*) AS voided, COALESCE(SUM(total),0) AS voided_total, COALESCE(SUM(discount),0) AS discount
       FROM orders WHERE shift_id = $1 AND status = 'void'`, [id])).rows[0]
  const disc = (await run(`SELECT COALESCE(SUM(discount),0) AS discount FROM orders WHERE shift_id = $1 AND status = 'completed'`, [id])).rows[0]
  const ev = (await run(
    `SELECT type, COALESCE(SUM(amount),0) AS amount, COUNT(*) AS n FROM shift_events WHERE shift_id = $1 GROUP BY type`, [id])).rows
  const evOf = (t) => ev.find((e) => e.type === t) || { amount: 0, n: 0 }

  const by = Object.fromEntries(METHODS.map((m) => [m, { sales: 0, refunds: 0, net: 0 }]))
  let orders = 0
  for (const m of moves) {
    const b = by[m.method] || (by[m.method] = { sales: 0, refunds: 0, net: 0 })
    if (m.kind === 'refund') b.refunds += Number(m.amount)
    else b.sales += Number(m.amount)
    if (m.kind === 'sale') orders += Number(m.n)
  }
  let gross = 0, refunds = 0
  for (const b of Object.values(by)) {
    b.sales = r2(b.sales); b.refunds = r2(b.refunds); b.net = r2(b.sales - b.refunds)
    gross += b.sales; refunds += b.refunds
  }
  const cashIn = r2(evOf('cash_in').amount)
  const cashOut = r2(evOf('cash_out').amount)
  const opening = r2(shift.opening_float)
  return {
    orders, voided: Number(other.voided), voidedTotal: r2(other.voided_total), discount: r2(disc.discount),
    gross: r2(gross), refunds: r2(refunds), net: r2(gross - refunds), byMethod: by,
    openingFloat: opening, cashIn, cashOut, drawerOpens: Number(evOf('drawer_open').n),
    expectedCash: r2(opening + by.cash.net + cashIn - cashOut),
  }
}

// Seconds spent paused (lunch etc.), including a pause that is still running.
export const pausedSeconds = (s, now = new Date()) =>
  Number(s.paused_seconds || 0) + (s.paused_at && s.status === 'paused' ? Math.max(0, Math.round((now - new Date(s.paused_at)) / 1000)) : 0)

async function loadShift(c, id, branchId, { lock = true } = {}) {
  const s = (await c.query(`SELECT * FROM shifts WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id])).rows[0]
  if (!s) throw new HttpError(404, 'Shift not found on the server (it may not have synced yet)')
  if (branchId && s.branch_id !== branchId) throw new HttpError(403, 'Shift belongs to another branch')
  return s
}
const event = (c, { shiftId, branchId, type, amount = null, reason = null, userId, at }) =>
  c.query(
    `INSERT INTO shift_events (id, shift_id, branch_id, type, amount, reason, user_id, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [uid(), shiftId || null, branchId, type, amount, reason ? String(reason).slice(0, 250) : null, userId, at])

// ---- offline-queue handlers (same signature as ops.js handlers) ----
export async function openShift(c, user, branchId, p) {
  requirePerm(user, 'shifts.operate')
  if (!UUID.test(p.id || '')) throw new HttpError(400, 'Invalid shift id')
  const float = r2(p.openingFloat ?? 0)
  if (!(float >= 0)) throw new HttpError(400, 'Opening float cannot be negative')
  const active = (await c.query(`SELECT id FROM shifts WHERE branch_id = $1 AND user_id = $2 AND status IN ('open','paused') LIMIT 1`, [branchId, user.id])).rows[0]
  if (active) throw new HttpError(409, 'You already have an open shift in this branch')
  const at = when(p.at)
  await c.query(
    `INSERT INTO shifts (id, branch_id, user_id, user_name, status, opened_at, opening_float, note) VALUES ($1,$2,$3,$4,'open',$5,$6,$7)`,
    [p.id, branchId, user.id, user.fullName, at, float, String(p.note || '').slice(0, 480) || null])
  await event(c, { shiftId: p.id, branchId, type: 'open', amount: float, userId: user.id, at })
  await audit(c, user, { branchId, action: 'shift.open', entity: 'shift', entityId: p.id, summary: `Opened shift with a float of ${rs(float)}`, details: { float } })
}

export async function pauseShift(c, user, branchId, p) {
  requirePerm(user, 'shifts.operate')
  const s = await loadShift(c, p.shiftId, branchId)
  if (s.status !== 'open') throw new HttpError(409, 'Only a running shift can be paused')
  const at = when(p.at)
  await c.query(`UPDATE shifts SET status = 'paused', paused_at = $2 WHERE id = $1`, [s.id, at])
  await event(c, { shiftId: s.id, branchId, type: 'pause', reason: p.reason, userId: user.id, at })
  await audit(c, user, { branchId, action: 'shift.pause', entity: 'shift', entityId: s.id, summary: `Paused shift${p.reason ? ` (${p.reason})` : ''}`, details: { reason: p.reason || null } })
}

export async function resumeShift(c, user, branchId, p) {
  requirePerm(user, 'shifts.operate')
  const s = await loadShift(c, p.shiftId, branchId)
  if (s.status !== 'paused') throw new HttpError(409, 'This shift is not paused')
  const at = when(p.at)
  const secs = Math.max(0, Math.round((at - new Date(s.paused_at)) / 1000))
  await c.query(`UPDATE shifts SET status = 'open', paused_at = NULL, paused_seconds = paused_seconds + $2 WHERE id = $1`, [s.id, secs])
  await event(c, { shiftId: s.id, branchId, type: 'resume', amount: secs, userId: user.id, at })
  await audit(c, user, { branchId, action: 'shift.resume', entity: 'shift', entityId: s.id, summary: `Resumed shift after ${Math.round(secs / 60)} min`, details: { seconds: secs } })
}

// Cash put into / taken out of the drawer (bank run, petty cash) and "no sale" drawer openings.
export async function shiftCash(c, user, branchId, p) {
  requirePerm(user, 'shifts.operate')
  const kind = p.kind
  if (!['in', 'out', 'drawer'].includes(kind)) throw new HttpError(400, 'Unknown cash movement')
  const reason = String(p.reason || '').trim()
  if (!reason) throw new HttpError(400, 'A reason is required')
  let amount = null
  if (kind !== 'drawer') {
    amount = r2(p.amount)
    if (!(amount > 0)) throw new HttpError(400, 'Enter an amount greater than zero')
  }
  let shiftId = null
  if (p.shiftId) {
    const s = await loadShift(c, p.shiftId, branchId)
    if (s.status === 'closed') throw new HttpError(409, 'This shift is already closed')
    shiftId = s.id
  } else if (kind !== 'drawer') throw new HttpError(400, 'Cash in/out needs an open shift')
  const at = when(p.at)
  const type = kind === 'in' ? 'cash_in' : kind === 'out' ? 'cash_out' : 'drawer_open'
  await event(c, { shiftId, branchId, type, amount, reason, userId: user.id, at })
  const summary = kind === 'drawer' ? `Opened the cash drawer (no sale): ${reason}`
    : `Cash ${kind === 'in' ? 'put in' : 'taken out'}: ${rs(amount)} - ${reason}`
  await audit(c, user, { branchId, action: kind === 'drawer' ? 'shift.drawer' : `shift.cash_${kind}`, entity: 'shift', entityId: shiftId, summary, details: { amount, reason } })
}

// Close the shift: count the drawer, compare with what the system expects and keep a snapshot of the totals.
export async function closeShift(c, user, branchId, p, { asManager = false } = {}) {
  requirePerm(user, asManager ? 'shifts.manage' : 'shifts.operate')
  const s = await loadShift(c, p.shiftId, branchId)
  if (!asManager && s.user_id !== user.id && !user.permissions.includes('shifts.manage')) throw new HttpError(403, 'This is another cashier\'s shift')
  if (s.status === 'closed') throw new HttpError(409, 'This shift is already closed')
  const counted = r2(p.counted)
  if (p.counted === '' || p.counted == null || !(counted >= 0)) throw new HttpError(400, 'Enter the cash you counted in the drawer')
  const at = when(p.at)
  let paused = Number(s.paused_seconds)
  if (s.status === 'paused' && s.paused_at) paused += Math.max(0, Math.round((at - new Date(s.paused_at)) / 1000))
  const t = await shiftTotals(s, c.query.bind(c))
  const variance = r2(counted - t.expectedCash)
  await c.query(
    `UPDATE shifts SET status = 'closed', closed_at = $2, paused_at = NULL, paused_seconds = $3, counted_cash = $4,
            expected_cash = $5, variance = $6, summary = $7, note = $8 WHERE id = $1`,
    [s.id, at, paused, counted, t.expectedCash, variance, JSON.stringify(t), String(p.note || '').slice(0, 480) || s.note || null])
  await event(c, { shiftId: s.id, branchId, type: 'close', amount: counted, reason: p.note, userId: user.id, at })
  await audit(c, user, {
    branchId, action: 'shift.close', entity: 'shift', entityId: s.id,
    summary: `Closed ${s.user_name || 'a'} shift - sales ${rs(t.net)}, counted ${rs(counted)}, ${variance === 0 ? 'drawer balanced' : variance > 0 ? `over by ${rs(variance)}` : `short by ${rs(-variance)}`}`,
    details: { expected: t.expectedCash, counted, variance, net: t.net, orders: t.orders, closedBy: asManager ? user.fullName : undefined },
  })
}
