export const money = (n) =>
  'Rs ' + Number(n || 0).toLocaleString('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

export function fmtQty(qty, unit) {
  qty = Number(qty)
  if (unit === 'kg') return qty > 0 && qty < 1 ? `${Math.round(qty * 1000)} g` : `${+qty.toFixed(3)} kg`
  return `${+qty.toFixed(3)} ${unit}`
}

export const fmtDateTime = (d) =>
  new Date(d).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })

export const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100

// Local-day boundaries as ISO instants (the API compares timestamptz).
export const dayStart = (date = new Date()) => {
  const d = new Date(date)
  d.setHours(0, 0, 0, 0)
  return d
}
export const addDays = (date, n) => {
  const d = new Date(date)
  d.setDate(d.getDate() + n)
  return d
}
export const toInputDate = (d) => {
  const x = new Date(d)
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`
}

export function receiptNo(branchCode) {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase()
  return `${branchCode}-${String(d.getFullYear()).slice(2)}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${rand}`
}
