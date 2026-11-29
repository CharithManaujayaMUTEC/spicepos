import { useSyncExternalStore } from 'react'
import { api, NetworkError, ApiError, tokenStore } from './api.js'
import { db, getDeviceId, setMeta } from './db.js'

// ---------------------------------------------------------------------------
// Connectivity + offline queue.
//
//  * Every sale / stock change is written to the local outbox FIRST and applied
//    to the local stock cache immediately, so the POS behaves identically
//    online and offline.
//  * When the server is reachable the outbox is flushed in order. Each op has a
//    client-generated id; the server stores applied ids, so replays are safe.
//  * Reachability is decided by a real request (/api/health), not just
//    navigator.onLine, and any failed request flips the app to offline mode.
// ---------------------------------------------------------------------------

let state = { online: navigator.onLine, syncing: false, pending: 0, failed: 0, lastSync: null, error: null }
const listeners = new Set()
const set = (patch) => {
  state = { ...state, ...patch }
  listeners.forEach((l) => l())
}
const subscribe = (l) => (listeners.add(l), () => listeners.delete(l))
export const getSyncState = () => state
export const useSyncState = () => useSyncExternalStore(subscribe, getSyncState)

const activeBranch = () => localStorage.getItem('spicepos.branch')

async function refreshCounts() {
  const [pending, failed] = await Promise.all([
    db.outbox.where('status').equals('pending').count(),
    db.outbox.where('status').equals('failed').count(),
  ])
  set({ pending, failed })
}

export async function checkConnection() {
  if (!navigator.onLine) return set({ online: false })
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), 4000)
  try {
    const res = await fetch('/api/health', { cache: 'no-store', signal: ctrl.signal })
    if (!res.ok) throw new Error('bad')
    markOnline()
  } catch {
    set({ online: false })
  } finally {
    clearTimeout(t)
  }
}

function markOnline() {
  const wasOffline = !state.online
  set({ online: true })
  if (wasOffline) syncNow()
}

// ---- local stock helpers ----
async function bumpLocalStock(productId, delta) {
  const row = await db.stock.get(productId)
  await db.stock.put({ product_id: productId, qty: (row ? Number(row.qty) : 0) + delta })
}

function opStockEffects(op) {
  if (op.type === 'order.create') return op.payload.items.map((i) => [i.productId, -i.qty])
  if (op.type === 'stock.adjust') return [[op.payload.productId, op.payload.delta]]
  return []
}

// ---- queue API used by the UI ----
export async function enqueue(type, payload, branchId) {
  const op = { opId: crypto.randomUUID(), type, payload, branchId, createdAt: new Date().toISOString(), status: 'pending', error: null }
  await db.transaction('rw', db.outbox, db.stock, async () => {
    await db.outbox.add(op)
    for (const [pid, delta] of opStockEffects(op)) await bumpLocalStock(pid, delta)
  })
  await refreshCounts()
  if (state.online) syncNow()
  return op
}

export async function retryFailed() {
  await db.outbox.where('status').equals('failed').modify({ status: 'pending', error: null })
  await refreshCounts()
  syncNow()
}

export async function discardFailed() {
  const bad = await db.outbox.where('status').equals('failed').toArray()
  await db.outbox.bulkDelete(bad.map((o) => o.seq))
  await refreshCounts()
  syncNow() // pull again so local stock matches the server
}

// ---- push ----
async function push() {
  const ops = await db.outbox.where('status').equals('pending').sortBy('seq')
  const deviceId = await getDeviceId()
  const byBranch = new Map()
  for (const op of ops) byBranch.set(op.branchId, [...(byBranch.get(op.branchId) || []), op])

  for (const [branchId, list] of byBranch) {
    for (let i = 0; i < list.length; i += 25) {
      const batch = list.slice(i, i + 25)
      const { results } = await api.post('sync/push', {
        branchId,
        deviceId,
        ops: batch.map(({ opId, type, payload }) => ({ opId, type, payload })),
      })
      for (const r of results) {
        const op = batch.find((o) => o.opId === r.opId)
        if (!op) continue
        if (r.ok) {
          await db.outbox.delete(op.seq)
          if (op.type === 'order.create') await db.orders.update(op.payload.id, { synced: true })
        } else {
          await db.outbox.update(op.seq, { status: 'failed', error: r.error })
          if (op.type === 'order.create') await db.orders.update(op.payload.id, { syncError: r.error })
        }
      }
    }
  }
}

// ---- pull (server -> local cache) ----
export async function pull(branchId) {
  // Branches are loaded first and on their own: a user with no branch chosen yet (e.g. a fresh
  // admin) needs the list so the app can select one, which then triggers the full pull below.
  if (!branchId) {
    const branches = await api.get('branches')
    await db.transaction('rw', db.branches, async () => {
      await db.branches.clear()
      await db.branches.bulkPut(branches)
    })
    return
  }
  const [snap, branches] = await Promise.all([api.get(`sync/pull?branch=${branchId}`), api.get('branches')])
  const pending = await db.outbox.where('status').equals('pending').toArray()
  await db.transaction('rw', [db.products, db.categories, db.stock, db.branches, db.outbox], async () => {
    await db.products.clear()
    await db.products.bulkPut(snap.products)
    await db.categories.clear()
    await db.categories.bulkPut(snap.categories)
    await db.branches.clear()
    await db.branches.bulkPut(branches)
    await db.stock.clear()
    await db.stock.bulkPut(snap.stock.map((s) => ({ product_id: s.product_id, qty: Number(s.qty) })))
    // Server stock does not yet include queued ops - layer them back on top.
    for (const op of pending.filter((o) => o.branchId === branchId))
      for (const [pid, delta] of opStockEffects(op)) await bumpLocalStock(pid, delta)
  })
  await setMeta('lastPull', snap.serverTime)
}

let running = false
export async function syncNow() {
  if (running || !tokenStore.get() || !navigator.onLine) return
  running = true
  set({ syncing: true, error: null })
  try {
    await push()
    let branch = activeBranch()
    if (!branch) {
      // First run for this user: learn the branches, pick the first, then continue to the full pull.
      await pull(null)
      branch = (await db.branches.toArray()).sort((a, b) => a.code.localeCompare(b.code))[0]?.id || null
      if (branch) localStorage.setItem('spicepos.branch', branch)
    }
    await pull(branch)
    set({ online: true, lastSync: new Date().toISOString() })
  } catch (e) {
    if (e instanceof NetworkError) set({ online: false })
    else if (e instanceof ApiError && e.status === 401) set({ error: 'Session expired - sign in again to sync' })
    else set({ error: e.message })
  } finally {
    running = false
    set({ syncing: false })
    await refreshCounts()
  }
}

let started = false
export function startSync() {
  if (started) return
  started = true
  refreshCounts()
  window.addEventListener('offline', () => set({ online: false }))
  window.addEventListener('online', checkConnection)
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && checkConnection())
  let tick = 0
  setInterval(async () => {
    tick++
    await checkConnection()
    if (!state.online) return
    if (state.pending > 0) syncNow()
    else if (tick % 6 === 0) syncNow() // periodic refresh of prices / stock (~every minute)
  }, 10000)
  checkConnection().then(() => state.online && syncNow())
}
