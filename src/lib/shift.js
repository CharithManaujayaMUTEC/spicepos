import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from './db.js'
import { enqueue } from './sync.js'
import { useAuth } from './auth.jsx'

// The signed-in user's active shift in the current branch (open or paused), read from the local cache so it works offline.
export function useMyShift() {
  const { user, branchId, can } = useAuth()
  const shift = useLiveQuery(
    async () => (branchId && user ? (await db.shifts.where('branch_id').equals(branchId).toArray()).find((s) => s.user_id === user.id) || null : null),
    [branchId, user?.id], undefined)
  // Re-render every 30 s so "open for 3h 12m" stays fresh.
  const [, tick] = useState(0)
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 30000); return () => clearInterval(t) }, [])
  return { shift: shift || null, loading: shift === undefined, required: can('shifts.operate') }
}

const now = () => new Date().toISOString()
export const openShiftOp = (branchId, openingFloat, note) =>
  enqueue('shift.open', { id: crypto.randomUUID(), openingFloat: Number(openingFloat) || 0, note: note || null, at: now() }, branchId)
export const pauseShiftOp = (branchId, shiftId, reason) => enqueue('shift.pause', { shiftId, reason: reason || null, at: now() }, branchId)
export const resumeShiftOp = (branchId, shiftId) => enqueue('shift.resume', { shiftId, at: now() }, branchId)
export const cashOp = (branchId, shiftId, kind, amount, reason) => enqueue('shift.cash', { shiftId: shiftId || null, kind, amount, reason, at: now() }, branchId)
export const closeShiftOp = (branchId, shiftId, counted, note) => enqueue('shift.close', { shiftId, counted: Number(counted), note: note || null, at: now() }, branchId)

export function duration(secs) {
  secs = Math.max(0, Math.round(secs))
  const h = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60)
  return h ? `${h}h ${String(m).padStart(2, '0')}m` : `${m} min`
}
// Working time of a shift (excluding paused time), from a server or local shift row.
export function workedSeconds(s, end = new Date()) {
  const stop = s.closed_at ? new Date(s.closed_at) : end
  const total = (stop - new Date(s.opened_at)) / 1000
  const paused = Number(s.paused_seconds || 0) + (s.status === 'paused' && s.paused_at ? (end - new Date(s.paused_at)) / 1000 : 0)
  return Math.max(0, total - paused)
}
export const pausedFor = (s) => Number(s.paused_seconds || 0) + (s.status === 'paused' && s.paused_at ? (Date.now() - new Date(s.paused_at)) / 1000 : 0)

// Opening the drawer. A cash drawer that is wired to the receipt printer (RJ11) opens when the printer prints,
// so a small "NO SALE" slip is printed. The browser's print dialog appears unless the printer is set up for silent printing.
export function kickDrawer({ branchName, who, reason }) {
  const f = document.createElement('iframe')
  f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0'
  document.body.appendChild(f)
  const d = f.contentDocument
  d.open()
  d.write(`<html><head><title>No sale</title><style>
    @page{size:80mm auto;margin:3mm}body{font:12px/1.4 monospace;width:72mm;margin:0;text-align:center}
  </style></head><body><b>SpicePOS</b><br>${esc(branchName || '')}<br>*** NO SALE ***<br>${new Date().toLocaleString('en-GB')}<br>${esc(who || '')}<br>${esc(reason || '')}</body></html>`)
  d.close()
  setTimeout(() => {
    try { f.contentWindow.focus(); f.contentWindow.print() } catch { /* ignore */ }
    setTimeout(() => f.remove(), 2000)
  }, 150)
}
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))

// Id of the signed-in user's running or paused shift in a branch (attached to sales and refunds), or null.
export async function activeShiftId(branchId) {
  let user = null
  try { user = JSON.parse(localStorage.getItem('spicepos.user')) } catch { /* ignore */ }
  if (!user || !branchId) return null
  const s = (await db.shifts.where('branch_id').equals(branchId).toArray()).find((x) => x.user_id === user.id)
  return s ? s.id : null
}
