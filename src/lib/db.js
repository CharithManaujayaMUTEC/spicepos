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
