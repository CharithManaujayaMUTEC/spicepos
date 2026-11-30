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

// ---- cash drawer hardware (no printing) ----
// A drawer plugged into the receipt printer's RJ11 port opens when the printer receives the ESC/POS "pulse" command.
// The browser sends it straight to the printer over Web Serial (COM / Bluetooth serial) or WebUSB - after a one-time
// "Connect" (the browser remembers the permission). Needs Chrome / Edge; without a connection the opening is only logged.
const PULSE = new Uint8Array([0x1b, 0x70, 0x00, 0x19, 0xfa]) // ESC p 0 25 250

export const drawerSupported = () => typeof navigator !== 'undefined' && ('serial' in navigator || 'usb' in navigator)

export async function drawerConnected() {
  try {
    if ('serial' in navigator && (await navigator.serial.getPorts()).length) return 'serial'
    if ('usb' in navigator && (await navigator.usb.getDevices()).length) return 'usb'
  } catch { /* ignore */ }
  return null
}

// Must be called from a click. Pairs the printer / drawer controller once.
export async function connectDrawer(kind) {
  if (kind === 'serial') await navigator.serial.requestPort()
  else await navigator.usb.requestDevice({ filters: [] })
}
export async function forgetDrawer() {
  try {
    for (const p of await navigator.serial?.getPorts?.() || []) await p.forget?.()
    for (const d of await navigator.usb?.getDevices?.() || []) await d.forget?.()
  } catch { /* ignore */ }
}

// Sends the pulse. Returns { ok, error }. Never prints.
export async function kickDrawer() {
  try {
    if ('serial' in navigator) {
      const [port] = await navigator.serial.getPorts()
      if (port) {
        await port.open({ baudRate: 9600 })
        const w = port.writable.getWriter()
        await w.write(PULSE)
        w.releaseLock()
        await port.close()
        return { ok: true }
      }
    }
    if ('usb' in navigator) {
      const [dev] = await navigator.usb.getDevices()
      if (dev) {
        await dev.open()
        if (!dev.configuration) await dev.selectConfiguration(1)
        let out = null
        for (const i of dev.configuration.interfaces) {
          const alt = i.alternates[0]
          const ep = alt.endpoints.find((e) => e.direction === 'out' && e.type === 'bulk')
          if (ep) { out = { n: i.interfaceNumber, ep: ep.endpointNumber }; break }
        }
        if (!out) throw new Error('No printer endpoint found')
        await dev.claimInterface(out.n)
        await dev.transferOut(out.ep, PULSE)
        await dev.releaseInterface(out.n)
        await dev.close()
        return { ok: true }
      }
    }
    return { ok: false, error: 'not-connected' }
  } catch (e) {
    return { ok: false, error: e.message || 'failed' }
  }
}

// Id of the signed-in user's running or paused shift in a branch (attached to sales and refunds), or null.
export async function activeShiftId(branchId) {
  let user = null
  try { user = JSON.parse(localStorage.getItem('spicepos.user')) } catch { /* ignore */ }
  if (!user || !branchId) return null
  const s = (await db.shifts.where('branch_id').equals(branchId).toArray()).find((x) => x.user_id === user.id)
  return s ? s.id : null
}
