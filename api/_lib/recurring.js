import { query, uid } from './db.js'
import { slToday } from './batches.js'

const pad = (n) => String(n).padStart(2, '0')
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100

// The rate (amount) in force on a date: the latest one that took effect on or before it.
export function rateFor(rates, date) {
  let best = null
  for (const r of rates) if (r.effective_from <= date && (!best || r.effective_from > best.effective_from)) best = r
  return best
}

// Every due date of a monthly item up to `today` (day of month is capped at 28 so every month has it).
export function dueDates(item, today) {
  const out = []
  let [y, m] = item.start_date.split('-').map(Number)
  for (let i = 0; i < 600; i++) {
    const date = `${y}-${pad(m)}-${pad(Math.min(item.day_of_month, 28))}`
    if (date > today || (item.end_date && date > item.end_date)) break
    if (date >= item.start_date) out.push({ date, period: `${y}-${pad(m)}` })
    m++; if (m > 12) { m = 1; y++ }
  }
  return out
}

export async function loadRecurring(where = 'r.active = 1', params = []) {
  const items = (await query(
    `SELECT r.id, r.branch_id, b.code AS branch_code, r.category_id, c.name AS category, r.description, r.day_of_month, r.active,
            DATE_FORMAT(r.start_date, '%Y-%m-%d') AS start_date, DATE_FORMAT(r.end_date, '%Y-%m-%d') AS end_date
       FROM recurring_expenses r JOIN expense_categories c ON c.id = r.category_id LEFT JOIN branches b ON b.id = r.branch_id
      WHERE ${where} ORDER BY r.description`, params)).rows
  if (!items.length) return items
  const rates = (await query(
    `SELECT id, recurring_id, amount, DATE_FORMAT(effective_from, '%Y-%m-%d') AS effective_from FROM recurring_rates
      ORDER BY effective_from`)).rows
  const today = slToday()
  for (const it of items) {
    it.rates = rates.filter((r) => r.recurring_id === it.id).map(({ recurring_id, ...r }) => ({ ...r, amount: Number(r.amount) }))
    it.current_amount = rateFor(it.rates, today)?.amount ?? it.rates[0]?.amount ?? 0
    // next charge: this month's date if it is still ahead, else next month's
    let [y, m] = today.split('-').map(Number)
    let next = `${y}-${pad(m)}-${pad(Math.min(it.day_of_month, 28))}`
    if (next <= today) { m++; if (m > 12) { m = 1; y++ } next = `${y}-${pad(m)}-${pad(Math.min(it.day_of_month, 28))}` }
    it.next_due = it.active && (!it.end_date || next <= it.end_date) ? next : null
  }
  return items
}

let lastRun = 0
// Turns recurring items into ordinary expense rows, one per month, using the rate in force for that month.
// Safe to run any time (a unique key on recurring_id + period prevents duplicates).
export async function materializeRecurring(force = false) {
  if (!force && Date.now() - lastRun < 30000) return
  lastRun = Date.now()
  const today = slToday()
  const items = await loadRecurring(`r.active = 1 AND r.start_date <= '${today}'`)
  for (const it of items) {
    for (const d of dueDates(it, today)) {
      const rate = rateFor(it.rates, d.date)
      if (!rate) continue
      await query(
        `INSERT INTO expenses (id, branch_id, category_id, description, amount, expense_date, recurring_id, rec_period)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON DUPLICATE KEY UPDATE id = id`,
        [uid(), it.branch_id, it.category_id, it.description, rate.amount, d.date, it.id, d.period])
    }
  }
}

// After a rate change: re-price the months already generated from `fromDate` on, and keep labels in step.
export async function reapplyRates(recurringId, fromDate) {
  const [it] = await loadRecurring('r.id = $1', [recurringId])
  if (!it) return
  const rows = (await query(
    `SELECT id, DATE_FORMAT(expense_date, '%Y-%m-%d') AS d FROM expenses WHERE recurring_id = $1 AND expense_date >= $2`, [recurringId, fromDate])).rows
  for (const r of rows) {
    const rate = rateFor(it.rates, r.d)
    if (rate) await query('UPDATE expenses SET amount = $2, description = $3, category_id = $4, branch_id = $5 WHERE id = $1',
      [r.id, r2(rate.amount), it.description, it.category_id, it.branch_id])
  }
  lastRun = 0
}
