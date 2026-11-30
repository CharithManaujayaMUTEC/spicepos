import Dexie from 'dexie'

// Local (IndexedDB) copy of everything the POS needs to keep selling with no network.
// - products / categories / stock / branches : read-through cache refreshed from the server
// - outbox : operations waiting to be sent to the server (the offline queue)
// - orders : orders rung up on or fetched by this device (so history works offline)
export const db = new Dexie('spicepos')

db.version(1).stores({
  products: 'id, code, barcode, category_id',
  categories: 'id',
  branches: 'id',
  stock: 'product_id',
  outbox: '++seq, opId, status',
  orders: 'id, created_at, synced',
  meta: 'key',
})

// v2: stock batches (expiry) and orders parked on hold at this device.
db.version(2).stores({
  batches: 'id, product_id',
  held: 'id, branchId',
})

// v3: active cashier shifts of the current branch (own + other devices) so selling can be gated offline.
db.version(3).stores({
  shifts: 'id, branch_id',
})

export async function getMeta(key, fallback = null) {
  const row = await db.meta.get(key)
  return row ? row.value : fallback
}
export const setMeta = (key, value) => db.meta.put({ key, value })

export async function getDeviceId() {
  let id = await getMeta('deviceId')
  if (!id) {
    id = crypto.randomUUID()
    await setMeta('deviceId', id)
  }
  return id
}
