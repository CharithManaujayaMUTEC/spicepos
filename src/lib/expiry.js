import { useMemo } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from './db.js'

export const DEFAULT_ALERT_DAYS = 30

// Today's date in Sri Lanka (fixed UTC+5:30) as YYYY-MM-DD, so "expires today" is right regardless of the device time zone.
export const slToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10)
export const addDays = (dateStr, n) => {
  const d = new Date(`${dateStr}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + Number(n))
  return d.toISOString().slice(0, 10)
}

export function daysLeft(expiry) {
  if (!expiry) return null
  return Math.round((Date.parse(`${expiry}T00:00:00Z`) - Date.parse(`${slToday()}T00:00:00Z`)) / 864e5)
}

export function expiryLabel(expiry) {
  const d = daysLeft(expiry)
  if (d === null) return 'No expiry'
  if (d < 0) return `Expired ${-d} day${d === -1 ? '' : 's'} ago`
  if (d === 0) return 'Expires today'
  return `${d} day${d === 1 ? '' : 's'} left`
}

// expired | soon | ok | none
export function expiryState(expiry, alertDays) {
  const d = daysLeft(expiry)
  if (d === null) return 'none'
  if (d < 0) return 'expired'
  return d <= alertDays ? 'soon' : 'ok'
}

// Everything the alert system needs, computed from the local cache so it works offline.
export function useExpiry() {
  const products = useLiveQuery(() => db.products.toArray(), [], [])
  const batches = useLiveQuery(() => db.batches.toArray(), [], [])
  return useMemo(() => {
    const pm = new Map(products.map((p) => [p.id, p]))
    const rows = batches
      .filter((b) => Number(b.qty_remaining) > 0 && pm.has(b.product_id))
      .map((b) => {
        const p = pm.get(b.product_id)
        const alertDays = p.expiry_alert_days ?? DEFAULT_ALERT_DAYS
        return { ...b, code: p.code, name: p.name, unit: p.unit, alertDays, days: daysLeft(b.expiry_date), state: expiryState(b.expiry_date, alertDays) }
      })
      .sort((a, b) => (a.expiry_date || '9999').localeCompare(b.expiry_date || '9999'))
    const expired = rows.filter((r) => r.state === 'expired')
    const soon = rows.filter((r) => r.state === 'soon')
    const byProduct = new Map()
    for (const r of rows) {
      const e = byProduct.get(r.product_id) || { expiredQty: 0, nextDays: null, nextState: 'none' }
      if (r.state === 'expired') e.expiredQty += Number(r.qty_remaining)
      else if (r.days !== null && (e.nextDays === null || r.days < e.nextDays)) { e.nextDays = r.days; e.nextState = r.state }
      byProduct.set(r.product_id, e)
    }
    return { rows, expired, soon, byProduct, total: expired.length + soon.length }
  }, [products, batches])
}
