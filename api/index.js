import bcrypt from 'bcryptjs'
import { query, tx, ensureSchema, uid, isDup, withLock } from './_lib/db.js'
import {
  HttpError, authenticate, signToken, loadUser, can, requirePerm, requireBranchAccess, parsePerms,
} from './_lib/auth.js'
import { applyOp, changeStock } from './_lib/ops.js'
import { audit, rs, clientIp } from './_lib/audit.js'
import { restoreToBatches, slToday } from './_lib/batches.js'
import { materializeRecurring, loadRecurring, reapplyRates } from './_lib/recurring.js'
import { shiftTotals, pausedSeconds, closeShift } from './_lib/shifts.js'
import { ALL_PERMISSIONS } from '../shared/permissions.js'

const routes = []
const route = (method, pattern, opts, fn) => {
  if (typeof opts === 'function') [fn, opts] = [opts, {}]
  const keys = []
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)')) + '$')
  routes.push({ method, re, keys, opts, fn })
}

const need = (v, msg) => {
  if (v === undefined || v === null || String(v).trim() === '') throw new HttpError(400, msg)
  return typeof v === 'string' ? v.trim() : v
}
const num = (v, msg, { min = 0 } = {}) => {
  const n = Number(v)
  if (!Number.isFinite(n) || n < min) throw new HttpError(400, msg)
  return n
}
const nullable = (v) => (v === undefined || v === null || String(v).trim() === '' ? null : String(v).trim())
const dup = (e, msg) => {
  if (isDup(e)) throw new HttpError(409, msg)
  if (e?.code === 'ER_NO_REFERENCED_ROW_2') throw new HttpError(400, 'Invalid role, branch or category selected')
  throw e
}
// Activity-log entry for an action that already succeeded. Logging problems must never undo or fail the action.
const log = (user, e) => audit(null, user, e).catch((err) => console.error('audit failed', err.message))

// UPDATE then verify the row exists (MySQL has no RETURNING).
async function updateOne(table, id, sql, params) {
  await query(sql, params)
  const r = await query(`SELECT id FROM ${table} WHERE id = $1`, [id])
  if (!r.rows[0]) throw new HttpError(404, 'Not found')
}

// ---------- public ----------
route('GET', 'health', { public: true }, async () => ({ ok: true, time: new Date().toISOString() }))

route('GET', 'setup/status', { public: true }, async () => {
  await ensureSchema()
  const { rows } = await query('SELECT count(*) AS n FROM users')
  return { needsSetup: rows[0].n === 0 }
})

route('POST', 'setup', { public: true }, async ({ body }) => {
  await ensureSchema()
  const fullName = need(body.fullName, 'Full name is required')
  const username = need(body.username, 'Username is required').toLowerCase()
  const password = need(body.password, 'Password is required')
  if (password.length < 8) throw new HttpError(400, 'Password must be at least 8 characters')
  const branchName = need(body.branchName, 'Branch name is required')
  const branchCode = need(body.branchCode, 'Branch code is required').toUpperCase()
  const hash = await bcrypt.hash(password, 10)
  const userId = await withLock('spicepos_setup', () => tx(async (c) => {
    const n = await c.query('SELECT count(*) AS n FROM users')
    if (n.rows[0].n > 0) throw new HttpError(409, 'Setup has already been completed')
    const roleId = uid(), id = uid()
    await c.query('INSERT INTO branches (id, code, name) VALUES ($1,$2,$3)', [uid(), branchCode, branchName])
    await c.query(
      `INSERT INTO roles (id, name, description, permissions, is_system)
       VALUES ($1,'Administrator','Full access to everything',$2,1)`,
      [roleId, JSON.stringify(ALL_PERMISSIONS)],
    )
    await c.query(
      'INSERT INTO users (id, username, full_name, password_hash, role_id) VALUES ($1,$2,$3,$4,$5)',
      [id, username, fullName, hash, roleId],
    )
    return id
  }))
  const created = await loadUser(userId)
  await log({ ...created, ip: null }, { action: 'system.setup', summary: `First-time setup completed (administrator ${created.username}, branch ${branchCode})` })
  return { token: signToken(userId), user: created }
})

route('POST', 'auth/login', { public: true }, async ({ body, req }) => {
  await ensureSchema()
  const username = need(body.username, 'Username is required').toLowerCase()
  const password = need(body.password, 'Password is required')
  const { rows } = await query('SELECT id, password_hash, active FROM users WHERE username = $1', [username])
  const u = rows[0]
  const ip = clientIp(req)
  if (!u || !(await bcrypt.compare(password, u.password_hash))) {
    await log({ ip }, { action: 'auth.login_failed', summary: `Failed sign-in attempt for "${username}"`, details: { username } })
    throw new HttpError(401, 'Wrong username or password')
  }
  if (!u.active) {
    await log({ ip }, { action: 'auth.login_failed', summary: `Sign-in blocked: account "${username}" is disabled`, details: { username } })
    throw new HttpError(403, 'This account is disabled')
  }
  await query('UPDATE users SET last_login = now() WHERE id = $1', [u.id])
  const me = await loadUser(u.id)
  await log({ ...me, ip }, { action: 'auth.login', entity: 'user', entityId: u.id, branchId: me.branchId, summary: `${me.fullName} signed in` })
  return { token: signToken(u.id), user: me }
})

route('POST', 'auth/logout', async ({ user }) => {
  await log(user, { action: 'auth.logout', entity: 'user', entityId: user.id, branchId: user.branchId, summary: `${user.fullName} signed out` })
  return { ok: true }
})

route('GET', 'auth/me', async ({ user }) => ({ user }))

// ---------- branches ----------
route('GET', 'branches', async ({ user }) => {
  const { rows } = await query(
    `SELECT id, code, name, address, phone, active FROM branches
      WHERE ($1::uuid IS NULL OR id = $1) ORDER BY name`,
    [user.branchId],
  )
  return rows
})
route('POST', 'branches', { perm: 'branches.manage' }, async ({ user, body }) => {
  try {
    const id = uid()
    await query(
      'INSERT INTO branches (id, code, name, address, phone) VALUES ($1,$2,$3,$4,$5)',
      [id, need(body.code, 'Code is required').toUpperCase(), need(body.name, 'Name is required'), nullable(body.address), nullable(body.phone)],
    )
    await log(user, { action: 'branch.create', entity: 'branch', entityId: id, summary: `Created branch ${body.name} (${String(body.code).toUpperCase()})` })
    return { id }
  } catch (e) { dup(e, 'Branch code already exists') }
})
route('PUT', 'branches/:id', { perm: 'branches.manage' }, async ({ user, params, body }) => {
  try {
    await updateOne('branches', params.id,
      `UPDATE branches SET code=$2, name=$3, address=$4, phone=$5, active=$6 WHERE id=$1`,
      [params.id, need(body.code, 'Code is required').toUpperCase(), need(body.name, 'Name is required'),
       nullable(body.address), nullable(body.phone), body.active !== false])
    await log(user, { action: 'branch.update', entity: 'branch', entityId: params.id, summary: `Updated branch ${body.name}${body.active === false ? ' (closed)' : ''}` })
    return { id: params.id }
  } catch (e) { dup(e, 'Branch code already exists') }
})

// ---------- categories ----------
route('GET', 'categories', async () => (await query('SELECT id, name, sort_order FROM categories ORDER BY sort_order, name')).rows)
route('POST', 'categories', { perm: 'products.manage' }, async ({ user, body }) => {
  try {
    const id = uid()
    await query('INSERT INTO categories (id, name, sort_order) VALUES ($1,$2,$3)',
      [id, need(body.name, 'Name is required'), Number(body.sortOrder) || 0])
    await log(user, { action: 'category.create', entity: 'category', entityId: id, summary: `Created category ${body.name}` })
    return { id }
  } catch (e) { dup(e, 'Category already exists') }
})
route('PUT', 'categories/:id', { perm: 'products.manage' }, async ({ user, params, body }) => {
  try {
    await updateOne('categories', params.id, 'UPDATE categories SET name=$2, sort_order=$3 WHERE id=$1',
      [params.id, need(body.name, 'Name is required'), Number(body.sortOrder) || 0])
    await log(user, { action: 'category.update', entity: 'category', entityId: params.id, summary: `Renamed category to ${body.name}` })
    return { id: params.id }
  } catch (e) { dup(e, 'Category already exists') }
})
route('DELETE', 'categories/:id', { perm: 'products.manage' }, async ({ user, params }) => {
  const old = (await query('SELECT name FROM categories WHERE id=$1', [params.id])).rows[0]
  await query('DELETE FROM categories WHERE id=$1', [params.id])
  await log(user, { action: 'category.delete', entity: 'category', entityId: params.id, summary: `Deleted category ${old?.name || ''}` })
  return { ok: true }
})

// ---------- products ----------
const PRODUCT_COLS = `p.id, p.code, p.barcode, p.name, p.name_si, p.category_id, p.unit, p.price, p.cost,
                      p.reorder_level, p.shelf_life_days, p.expiry_alert_days, p.image, p.active, p.updated_at`
route('GET', 'products', { perm: ['products.view', 'pos.sell'] }, async () =>
  (await query(`SELECT ${PRODUCT_COLS} FROM products p ORDER BY p.code`)).rows)

function cleanImage(v) {
  const s = nullable(v)
  if (!s) return null
  if (s.length > 400000) throw new HttpError(400, 'Image is too large (max about 300 KB)')
  if (!/^(\/[\w./-]+|data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+)$/.test(s)) throw new HttpError(400, 'Invalid image')
  return s
}

function optInt(v, msg, min) {
  if (v === undefined || v === null || String(v).trim() === '') return null
  const n = Number(v)
  if (!Number.isInteger(n) || n < min || n > 20000) throw new HttpError(400, msg)
  return n
}

function productFields(b) {
  return [
    need(b.code, 'Code is required'),
    nullable(b.barcode),
    need(b.name, 'Name is required'),
    nullable(b.nameSi ?? b.name_si),
    nullable(b.categoryId ?? b.category_id),
    ['kg', 'pcs'].includes(b.unit) ? b.unit : 'kg',
    num(b.price ?? 0, 'Price must be 0 or more'),
    num(b.cost ?? 0, 'Cost must be 0 or more'),
    num(b.reorderLevel ?? b.reorder_level ?? 0, 'Reorder level must be 0 or more'),
    cleanImage(b.image),
    optInt(b.shelfLifeDays ?? b.shelf_life_days, 'Shelf life must be a whole number of days (1 or more)', 1),
    optInt(b.expiryAlertDays ?? b.expiry_alert_days, 'Alert days must be a whole number (0 or more)', 0),
  ]
}
route('POST', 'products', { perm: 'products.manage' }, async ({ user, body }) => {
  try {
    const id = uid()
    await query(
      `INSERT INTO products (id, code, barcode, name, name_si, category_id, unit, price, cost, reorder_level, image, shelf_life_days, expiry_alert_days)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`, [id, ...productFields(body)])
    await log(user, { action: 'product.create', entity: 'product', entityId: id, summary: `Created product ${body.code} ${body.name} at ${rs(body.price)}/${body.unit || 'kg'}` })
    return { id }
  } catch (e) { dup(e, 'A product with that code or barcode already exists') }
})
route('PUT', 'products/:id', { perm: 'products.manage' }, async ({ user, params, body }) => {
  try {
    const old = (await query('SELECT code, name, price, cost, unit, shelf_life_days, expiry_alert_days FROM products WHERE id=$1', [params.id])).rows[0]
    const f = productFields(body)
    await updateOne('products', params.id,
      `UPDATE products SET code=$2, barcode=$3, name=$4, name_si=$5, category_id=$6, unit=$7,
              price=$8, cost=$9, reorder_level=$10, image=$11, shelf_life_days=$12, expiry_alert_days=$13, active=$14, updated_at=NOW(3)
        WHERE id=$1`,
      [params.id, ...f, body.active !== false])
    const changes = {}
    if (old) {
      if (Number(old.price) !== f[6]) changes.price = [old.price, f[6]]
      if (Number(old.cost) !== f[7]) changes.cost = [old.cost, f[7]]
      if (old.name !== f[2]) changes.name = [old.name, f[2]]
      if (old.shelf_life_days !== f[10]) changes.shelfLifeDays = [old.shelf_life_days, f[10]]
      if (old.expiry_alert_days !== f[11]) changes.expiryAlertDays = [old.expiry_alert_days, f[11]]
    }
    const what = Object.keys(changes).length ? Object.entries(changes).map(([k, v]) => `${k} ${v[0] ?? '-'} -> ${v[1] ?? '-'}`).join(', ') : 'details'
    await log(user, { action: 'product.update', entity: 'product', entityId: params.id, summary: `Edited product ${f[0]} ${f[2]}: ${what}`, details: { changes } })
    return { id: params.id }
  } catch (e) { dup(e, 'A product with that code or barcode already exists') }
})
route('DELETE', 'products/:id', { perm: 'products.manage' }, async ({ user, params }) => {
  // Soft delete: keeps order history intact.
  const old = (await query('SELECT code, name FROM products WHERE id=$1', [params.id])).rows[0]
  await query('UPDATE products SET active=0, updated_at=NOW(3) WHERE id=$1', [params.id])
  await log(user, { action: 'product.delete', entity: 'product', entityId: params.id, summary: `Removed product ${old?.code || ''} ${old?.name || ''}` })
  return { ok: true }
})

// Bulk upsert by product code (used by the CSV import screen). Categories are created on the fly.
route('POST', 'products/import', { perm: 'products.manage' }, async ({ user, body }) => {
  if (!Array.isArray(body.rows) || !body.rows.length) throw new HttpError(400, 'Nothing to import')
  if (body.rows.length > 2000) throw new HttpError(400, 'Too many rows (max 2000)')
  let created = 0, updated = 0
  await tx(async (c) => {
    const cats = new Map((await c.query('SELECT id, lower(name) AS n FROM categories')).rows.map((r) => [r.n, r.id]))
    for (const [idx, r] of body.rows.entries()) {
      try {
        let categoryId = null
        const cn = nullable(r.category)
        if (cn) {
          if (!cats.has(cn.toLowerCase())) {
            const cid = uid()
            await c.query('INSERT INTO categories (id, name) VALUES ($1,$2)', [cid, cn])
            cats.set(cn.toLowerCase(), cid)
          }
          categoryId = cats.get(cn.toLowerCase())
        }
        const f = productFields({ ...r, categoryId })
        const res = await c.query(
          `INSERT INTO products (id, code, barcode, name, name_si, category_id, unit, price, cost, reorder_level, image, shelf_life_days, expiry_alert_days)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
           ON DUPLICATE KEY UPDATE image=COALESCE(VALUES(image), image), shelf_life_days=COALESCE(VALUES(shelf_life_days), shelf_life_days), expiry_alert_days=COALESCE(VALUES(expiry_alert_days), expiry_alert_days), barcode=VALUES(barcode), name=VALUES(name), name_si=VALUES(name_si),
             category_id=VALUES(category_id), unit=VALUES(unit), price=VALUES(price), cost=VALUES(cost),
             reorder_level=VALUES(reorder_level), active=1, updated_at=NOW(3)`, [uid(), ...f])
        res.affectedRows === 1 ? created++ : updated++ // MySQL: 1 = inserted, 2 = updated
      } catch (e) {
        throw new HttpError(400, `Row ${idx + 1}: ${e.status ? e.message : isDup(e) ? 'duplicate barcode' : e.message}`)
      }
    }
  })
  await log(user, { action: 'product.import', entity: 'product', summary: `Imported products: ${created} new, ${updated} updated` })
  return { created, updated }
})

// ---------- stock ----------
route('GET', 'stock', { perm: 'inventory.view' }, async ({ user, query: q }) => {
  const branchId = need(q.branch, 'branch is required')
  requireBranchAccess(user, branchId)
  const { rows } = await query(
    `SELECT p.id AS product_id, p.code, p.name, p.unit, p.reorder_level, COALESCE(s.qty,0) AS qty
       FROM products p LEFT JOIN stock s ON s.product_id = p.id AND s.branch_id = $1
      WHERE p.active ORDER BY p.code`, [branchId])
  return rows
})
route('GET', 'stock/movements', { perm: 'inventory.view' }, async ({ user, query: q }) => {
  const branchId = need(q.branch, 'branch is required')
  requireBranchAccess(user, branchId)
  const { rows } = await query(
    `SELECT m.id, m.created_at, m.delta, m.reason, p.code, p.name, u.full_name AS user_name
       FROM stock_movements m JOIN products p ON p.id = m.product_id LEFT JOIN users u ON u.id = m.user_id
      WHERE m.branch_id = $1 ORDER BY m.created_at DESC LIMIT 100`, [branchId])
  return rows
})

const BATCH_SELECT = `SELECT b.id, b.product_id, p.code, p.name, p.unit, b.batch_no, b.supplier, b.qty_received, b.qty_remaining, b.unit_cost,
       DATE_FORMAT(b.received_date, '%Y-%m-%d') AS received_date, DATE_FORMAT(b.expiry_date, '%Y-%m-%d') AS expiry_date
  FROM stock_batches b JOIN products p ON p.id = b.product_id`
route('GET', 'stock/batches', { perm: 'inventory.view' }, async ({ user, query: q }) => {
  const branchId = need(q.branch, 'branch is required')
  requireBranchAccess(user, branchId)
  return (await query(`${BATCH_SELECT} WHERE b.branch_id = $1 AND b.qty_remaining > 0 ORDER BY b.expiry_date IS NULL, b.expiry_date, p.code`, [branchId])).rows
})

// ---------- offline sync ----------
route('GET', 'sync/pull', async ({ user, query: q }) => {
  const branchId = need(q.branch, 'branch is required')
  requireBranchAccess(user, branchId)
  const [products, categories, stock, batches, shifts] = await Promise.all([
    query(`SELECT ${PRODUCT_COLS} FROM products p WHERE p.active ORDER BY p.code`),
    query('SELECT id, name, sort_order FROM categories ORDER BY sort_order, name'),
    query('SELECT product_id, qty FROM stock WHERE branch_id = $1', [branchId]),
    query(`${BATCH_SELECT} WHERE b.branch_id = $1 AND b.qty_remaining > 0 AND p.active`, [branchId]),
    query(`SELECT id, branch_id, user_id, user_name, status, opened_at, opening_float, paused_at, paused_seconds FROM shifts WHERE branch_id = $1 AND status IN ('open','paused')`, [branchId]),
  ])
  return { products: products.rows, categories: categories.rows, stock: stock.rows, batches: batches.rows, shifts: shifts.rows, serverTime: new Date().toISOString() }
})

route('POST', 'sync/push', async ({ user, body }) => {
  const branchId = need(body.branchId, 'branchId is required')
  if (!Array.isArray(body.ops) || body.ops.length > 50) throw new HttpError(400, 'ops must be an array (max 50)')
  const results = []
  for (const op of body.ops) {
    results.push(await applyOp(user, branchId, { ...op, payload: { ...op.payload, deviceId: body.deviceId } }))
  }
  return { results }
})

// ---------- orders ----------
route('GET', 'orders', { perm: ['orders.view', 'orders.view_all'] }, async ({ user, query: q }) => {
  let branchId = q.branch || null
  if (user.branchId) branchId = user.branchId
  else if (!can(user, 'orders.view_all') && !branchId) throw new HttpError(400, 'branch is required')
  const params = [branchId, q.status || null, q.from ? new Date(q.from) : null, q.to ? new Date(q.to) : null,
    q.q ? `%${q.q}%` : null]
  const { rows } = await query(
    `SELECT o.id, o.receipt_no, o.branch_id, b.code AS branch_code, o.status, o.subtotal, o.discount, o.total, o.returned_total,
            o.payment_method, o.tendered, o.change_due, o.created_at, u.full_name AS cashier,
            (SELECT count(*)::int FROM order_items i WHERE i.order_id = o.id) AS item_count
       FROM orders o JOIN branches b ON b.id = o.branch_id JOIN users u ON u.id = o.user_id
      WHERE ($1::uuid IS NULL OR o.branch_id = $1) AND ($2::text IS NULL OR o.status = $2)
        AND ($3::timestamptz IS NULL OR o.created_at >= $3) AND ($4::timestamptz IS NULL OR o.created_at < $4)
        AND ($5::text IS NULL OR o.receipt_no LIKE $5)
      ORDER BY o.created_at DESC LIMIT 300`, params)
  return rows
})
route('GET', 'orders/:id', { perm: ['orders.view', 'orders.view_all'] }, async ({ user, params }) => {
  const o = (await query(
    `SELECT o.*, b.code AS branch_code, b.name AS branch_name, u.full_name AS cashier
       FROM orders o JOIN branches b ON b.id=o.branch_id JOIN users u ON u.id=o.user_id WHERE o.id=$1`, [params.id])).rows[0]
  if (!o) throw new HttpError(404, 'Order not found')
  requireBranchAccess(user, o.branch_id)
  o.items = (await query(
    'SELECT id, product_id, name, unit, qty, returned_qty, restocked_qty, unit_price, line_total, added_at FROM order_items WHERE order_id=$1 ORDER BY added_at IS NULL DESC, added_at, name', [params.id])).rows
  o.events = (await query(
    `SELECT e.id, e.type, e.amount, e.method, e.tendered, e.change_due, e.reason, e.details, e.created_at, u.full_name AS user_name
       FROM order_events e LEFT JOIN users u ON u.id = e.user_id WHERE e.order_id = $1 ORDER BY e.created_at`, [params.id])).rows
  return o
})
route('POST', 'orders/:id/void', { perm: 'orders.void' }, async ({ user, params }) => {
  await tx(async (c) => {
    const o = (await c.query('SELECT id, receipt_no, total, branch_id, status FROM orders WHERE id=$1 FOR UPDATE', [params.id])).rows[0]
    if (!o) throw new HttpError(404, 'Order not found')
    requireBranchAccess(user, o.branch_id)
    if (o.status === 'void') throw new HttpError(409, 'Order is already void')
    await c.query(`UPDATE orders SET status='void', voided_at=NOW(3), voided_by=$2 WHERE id=$1`, [o.id, user.id])
    // Put back whatever has not already been returned, into the batches it came from.
    const items = (await c.query('SELECT id, product_id, qty, returned_qty FROM order_items WHERE order_id=$1', [o.id])).rows
    for (const i of items) {
      const remaining = Math.round((Number(i.qty) - Number(i.returned_qty)) * 1000) / 1000
      if (remaining <= 0) continue
      await restoreToBatches(c, { orderItemId: i.id, qty: remaining })
      await changeStock(c, { branchId: o.branch_id, productId: i.product_id, delta: remaining, reason: 'void', orderId: o.id, userId: user.id })
    }
    await audit(c, user, { branchId: o.branch_id, action: 'order.void', entity: 'order', entityId: o.id, summary: `Voided order ${o.receipt_no} (${rs(o.total)})`, details: { receiptNo: o.receipt_no, total: o.total } })
  })
  return { ok: true }
})

// ---------- users ----------
const USER_SELECT = `SELECT u.id, u.username, u.full_name, u.active, u.branch_id, u.role_id, u.last_login,
                            r.name AS role_name, b.name AS branch_name
                       FROM users u JOIN roles r ON r.id=u.role_id LEFT JOIN branches b ON b.id=u.branch_id`
route('GET', 'users', { perm: ['users.view', 'users.manage'] }, async () =>
  (await query(`${USER_SELECT} ORDER BY u.full_name`)).rows)
route('POST', 'users', { perm: 'users.manage' }, async ({ user, body }) => {
  const password = need(body.password, 'Password is required')
  if (password.length < 8) throw new HttpError(400, 'Password must be at least 8 characters')
  try {
    const id = uid()
    await query(
      `INSERT INTO users (id, username, full_name, password_hash, role_id, branch_id)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [id, need(body.username, 'Username is required').toLowerCase(), need(body.fullName, 'Full name is required'),
       await bcrypt.hash(password, 10), need(body.roleId, 'Role is required'), nullable(body.branchId)])
    await log(user, { action: 'user.create', entity: 'user', entityId: id, summary: `Created user ${String(body.username).toLowerCase()} (${body.fullName})` })
    return { id }
  } catch (e) { dup(e, 'Username already taken') }
})
route('PUT', 'users/:id', { perm: 'users.manage' }, async ({ user, params, body }) => {
  if (params.id === user.id && body.active === false) throw new HttpError(400, 'You cannot disable your own account')
  const fields = [params.id, need(body.fullName, 'Full name is required'), need(body.roleId, 'Role is required'),
    nullable(body.branchId), body.active !== false]
  try {
    let sql = 'UPDATE users SET full_name=$2, role_id=$3, branch_id=$4, active=$5'
    if (body.password) {
      if (String(body.password).length < 8) throw new HttpError(400, 'Password must be at least 8 characters')
      fields.push(await bcrypt.hash(String(body.password), 10))
      sql += ', password_hash=$6'
    }
    await updateOne('users', params.id, `${sql} WHERE id=$1`, fields)
    await log(user, { action: 'user.update', entity: 'user', entityId: params.id, summary: `Updated user ${body.fullName}${body.password ? ' (password changed)' : ''}${body.active === false ? ' (disabled)' : ''}` })
    return { id: params.id }
  } catch (e) { dup(e, 'Conflict') }
})

// ---------- roles / access management ----------
route('GET', 'roles', { perm: ['users.view', 'users.manage', 'roles.manage'] }, async () =>
  (await query(`SELECT r.id, r.name, r.description, r.is_system, r.permissions,
                       (SELECT count(*) FROM users u WHERE u.role_id = r.id) AS user_count
                  FROM roles r ORDER BY r.is_system DESC, r.name`)).rows
    .map((r) => ({ ...r, is_system: !!r.is_system, permissions: r.is_system ? ALL_PERMISSIONS : parsePerms(r.permissions) })))
function cleanPerms(p) {
  if (!Array.isArray(p)) throw new HttpError(400, 'permissions must be a list')
  return [...new Set(p.filter((x) => ALL_PERMISSIONS.includes(x)))]
}
route('POST', 'roles', { perm: 'roles.manage' }, async ({ user, body }) => {
  try {
    const id = uid()
    await query(
      'INSERT INTO roles (id, name, description, permissions) VALUES ($1,$2,$3,$4)',
      [id, need(body.name, 'Name is required'), nullable(body.description), JSON.stringify(cleanPerms(body.permissions))])
    await log(user, { action: 'role.create', entity: 'role', entityId: id, summary: `Created role ${body.name}`, details: { permissions: cleanPerms(body.permissions) } })
    return { id }
  } catch (e) { dup(e, 'Role name already exists') }
})
route('PUT', 'roles/:id', { perm: 'roles.manage' }, async ({ user, params, body }) => {
  const r = (await query('SELECT is_system FROM roles WHERE id=$1', [params.id])).rows[0]
  if (!r) throw new HttpError(404, 'Role not found')
  if (r.is_system) throw new HttpError(400, 'The Administrator role cannot be edited')
  try {
    await query('UPDATE roles SET name=$2, description=$3, permissions=$4 WHERE id=$1',
      [params.id, need(body.name, 'Name is required'), nullable(body.description), JSON.stringify(cleanPerms(body.permissions))])
    await log(user, { action: 'role.update', entity: 'role', entityId: params.id, summary: `Changed permissions of role ${body.name}`, details: { permissions: cleanPerms(body.permissions) } })
    return { ok: true }
  } catch (e) { dup(e, 'Role name already exists') }
})
route('DELETE', 'roles/:id', { perm: 'roles.manage' }, async ({ user, params }) => {
  const r = (await query('SELECT is_system, (SELECT count(*)::int FROM users WHERE role_id=$1) AS n FROM roles WHERE id=$1', [params.id])).rows[0]
  if (!r) throw new HttpError(404, 'Role not found')
  if (r.is_system) throw new HttpError(400, 'The Administrator role cannot be deleted')
  if (r.n > 0) throw new HttpError(409, 'Role is still assigned to users')
  await query('DELETE FROM roles WHERE id=$1', [params.id])
  await log(user, { action: 'role.delete', entity: 'role', entityId: params.id, summary: 'Deleted a role' })
  return { ok: true }
})

// ---------- reports ----------
route('GET', 'reports/summary', { perm: 'reports.view' }, async ({ user, query: q }) => {
  let branchId = q.branch || null
  if (user.branchId) branchId = user.branchId
  const from = q.from ? new Date(q.from) : new Date(Date.now() - 30 * 864e5)
  const to = q.to ? new Date(q.to) : new Date(Date.now() + 864e5)
  const base = [branchId, from, to]
  const W = `o.status='completed' AND ($1::uuid IS NULL OR o.branch_id=$1) AND o.created_at >= $2 AND o.created_at < $3`
  const [tot, byDay, byPay, top, byBranch, low] = await Promise.all([
    query(`SELECT count(*)::int AS orders, COALESCE(sum(total - returned_total),0) AS revenue, COALESCE(sum(discount),0) AS discount, COALESCE(sum(returned_total),0) AS refunds
             FROM orders o WHERE ${W}`, base),
    // Sri Lanka is a fixed UTC+5:30 (no DST), so a plain offset is exact.
    query(`SELECT DATE_FORMAT(DATE_ADD(o.created_at, INTERVAL 330 MINUTE), '%Y-%m-%d') AS day, count(*) AS orders, sum(total - returned_total) AS revenue
             FROM orders o WHERE ${W} GROUP BY day ORDER BY day`, base),
    query(`SELECT payment_method, count(*)::int AS orders, sum(total - returned_total) AS revenue FROM orders o WHERE ${W} GROUP BY 1`, base),
    query(`SELECT i.name, i.unit, sum(i.qty - i.returned_qty) AS qty, sum((i.qty - i.returned_qty) * i.unit_price) AS revenue
             FROM order_items i JOIN orders o ON o.id=i.order_id WHERE ${W}
            GROUP BY i.name, i.unit ORDER BY revenue DESC LIMIT 8`, base),
    query(`SELECT b.name, count(*)::int AS orders, sum(o.total - o.returned_total) AS revenue
             FROM orders o JOIN branches b ON b.id=o.branch_id WHERE ${W} GROUP BY b.name ORDER BY revenue DESC`, base),
    branchId
      ? query(`SELECT p.code, p.name, p.unit, p.reorder_level, COALESCE(s.qty,0) AS qty
                 FROM products p LEFT JOIN stock s ON s.product_id=p.id AND s.branch_id=$1
                WHERE p.active AND p.reorder_level > 0 AND COALESCE(s.qty,0) <= p.reorder_level ORDER BY p.code LIMIT 20`, [branchId])
      : Promise.resolve({ rows: [] }),
  ])
  return { totals: tot.rows[0], byDay: byDay.rows, byPayment: byPay.rows, topProducts: top.rows, byBranch: byBranch.rows, lowStock: low.rows }
})

// ---------- shifts ----------
const SHIFT_SELECT = `SELECT s.id, s.branch_id, b.code AS branch_code, b.name AS branch_name, s.user_id, s.user_name, s.status, s.opened_at,
       s.opening_float, s.paused_at, s.paused_seconds, s.closed_at, s.counted_cash, s.expected_cash, s.variance, s.note, s.summary
  FROM shifts s JOIN branches b ON b.id = s.branch_id`
const withTotals = async (s) => {
  // A closed shift keeps the figures it was closed with (its report must not change afterwards).
  const t = s.status === 'closed' && s.summary ? (typeof s.summary === 'string' ? JSON.parse(s.summary) : s.summary) : await shiftTotals(s)
  const { summary, ...rest } = s
  return { ...rest, paused_total: pausedSeconds(s), totals: t }
}

route('GET', 'shifts', { perm: ['shifts.view', 'shifts.operate'] }, async ({ user, query: q }) => {
  const branchId = user.branchId || q.branch || null
  const userId = can(user, 'shifts.view') ? q.user || null : user.id
  const rows = (await query(
    `${SHIFT_SELECT}
      WHERE ($1::uuid IS NULL OR s.branch_id = $1) AND ($2::timestamptz IS NULL OR s.opened_at >= $2) AND ($3::timestamptz IS NULL OR s.opened_at < $3)
        AND ($4::uuid IS NULL OR s.user_id = $4) AND ($5::text IS NULL OR s.status = $5) AND ($6::text IS NULL OR s.user_name LIKE $6)
      ORDER BY s.opened_at DESC LIMIT 100`,
    [branchId, q.from ? new Date(q.from) : null, q.to ? new Date(q.to) : null, userId, q.status || null, q.q ? `%${q.q}%` : null])).rows
  return Promise.all(rows.map(withTotals))
})

route('GET', 'shifts/:id', { perm: ['shifts.view', 'shifts.operate'] }, async ({ user, params }) => {
  const s = (await query(`${SHIFT_SELECT} WHERE s.id = $1`, [params.id])).rows[0]
  if (!s) throw new HttpError(404, 'Shift not found')
  requireBranchAccess(user, s.branch_id)
  if (!can(user, 'shifts.view') && s.user_id !== user.id) throw new HttpError(403, 'Not allowed')
  const out = await withTotals(s)
  out.events = (await query(
    `SELECT e.id, e.type, e.amount, e.reason, e.created_at, u.full_name AS user_name
       FROM shift_events e LEFT JOIN users u ON u.id = e.user_id WHERE e.shift_id = $1 ORDER BY e.created_at`, [s.id])).rows
  out.orders = (await query(
    `SELECT id, receipt_no, status, total, returned_total, payment_method, created_at FROM orders WHERE shift_id = $1 ORDER BY created_at DESC LIMIT 300`, [s.id])).rows
  return out
})

// A manager closes a shift that the cashier forgot to close.
route('POST', 'shifts/:id/close', { perm: 'shifts.manage' }, async ({ user, params, body }) => {
  const s = (await query('SELECT id, branch_id FROM shifts WHERE id = $1', [params.id])).rows[0]
  if (!s) throw new HttpError(404, 'Shift not found')
  requireBranchAccess(user, s.branch_id)
  await tx((c) => closeShift(c, user, s.branch_id, { shiftId: s.id, counted: body.counted, note: body.note, at: new Date() }, { asManager: true }))
  return { ok: true }
})

// ---------- sales analytics ----------
route('GET', 'sales/analytics', { perm: 'sales.view' }, async ({ user, query: q }) => {
  const branchId = user.branchId || q.branch || null
  const from = q.from ? new Date(q.from) : new Date(Date.now() - 30 * 864e5)
  const to = q.to ? new Date(q.to) : new Date(Date.now() + 864e5)
  const method = ['cash', 'card', 'qr'].includes(q.method) ? q.method : null
  const like = q.q ? `%${String(q.q).trim()}%` : null
  const base = [branchId, from, to, q.user || null, method, like]
  const W = `o.status = 'completed' AND ($1::uuid IS NULL OR o.branch_id = $1) AND o.created_at >= $2 AND o.created_at < $3
    AND ($4::uuid IS NULL OR o.user_id = $4) AND ($5::text IS NULL OR o.payment_method = $5)
    AND ($6::text IS NULL OR o.receipt_no LIKE $6 OR EXISTS (SELECT 1 FROM order_items qi WHERE qi.order_id = o.id AND qi.name LIKE $6))`
  const SL = 'DATE_ADD(o.created_at, INTERVAL 330 MINUTE)' // Sri Lanka is a fixed UTC+5:30
  const group = q.group === 'month' ? '%Y-%m' : '%Y-%m-%d'
  const NET = 'o.total - o.returned_total'
  const [tot, series, hours, weekdays, methods, cashiers, products, branches, orders, shifts, people] = await Promise.all([
    query(`SELECT count(*) AS orders, COALESCE(sum(o.total),0) AS gross, COALESCE(sum(o.discount),0) AS discount, COALESCE(sum(o.returned_total),0) AS refunds,
                  COALESCE(sum(${NET}),0) AS net, COALESCE(sum(o.subtotal),0) AS subtotal
             FROM orders o WHERE ${W}`, base),
    query(`SELECT DATE_FORMAT(${SL}, '${group}') AS period, count(*) AS orders, sum(o.total) AS gross, sum(o.discount) AS discount, sum(o.returned_total) AS refunds, sum(${NET}) AS net,
                  sum(CASE WHEN o.payment_method = 'cash' THEN ${NET} ELSE 0 END) AS cash, sum(CASE WHEN o.payment_method = 'card' THEN ${NET} ELSE 0 END) AS card,
                  sum(CASE WHEN o.payment_method = 'qr' THEN ${NET} ELSE 0 END) AS qr
             FROM orders o WHERE ${W} GROUP BY period ORDER BY period`, base),
    query(`SELECT HOUR(${SL}) AS hour, count(*) AS orders, sum(${NET}) AS net FROM orders o WHERE ${W} GROUP BY hour ORDER BY hour`, base),
    query(`SELECT DAYOFWEEK(${SL}) AS dow, count(*) AS orders, sum(${NET}) AS net FROM orders o WHERE ${W} GROUP BY dow ORDER BY dow`, base),
    query(`SELECT o.payment_method AS method, count(*) AS orders, sum(${NET}) AS net FROM orders o WHERE ${W} GROUP BY o.payment_method`, base),
    query(`SELECT u.id, u.full_name AS name, count(*) AS orders, sum(${NET}) AS net FROM orders o JOIN users u ON u.id = o.user_id WHERE ${W} GROUP BY u.id, u.full_name ORDER BY net DESC`, base),
    query(`SELECT i.name, i.unit, sum(i.qty - i.returned_qty) AS qty, sum((i.qty - i.returned_qty) * i.unit_price) AS revenue
             FROM order_items i JOIN orders o ON o.id = i.order_id WHERE ${W} GROUP BY i.name, i.unit ORDER BY revenue DESC LIMIT 15`, base),
    query(`SELECT b.name, count(*) AS orders, sum(${NET}) AS net FROM orders o JOIN branches b ON b.id = o.branch_id WHERE ${W} GROUP BY b.name ORDER BY net DESC`, base),
    query(`SELECT o.id, o.receipt_no, o.created_at, o.total, o.returned_total, o.payment_method, o.shift_id, u.full_name AS cashier, b.code AS branch_code,
                  (SELECT count(*) FROM order_items i WHERE i.order_id = o.id) AS item_count
             FROM orders o JOIN users u ON u.id = o.user_id JOIN branches b ON b.id = o.branch_id WHERE ${W} ORDER BY o.created_at DESC LIMIT 200`, base),
    query(`${SHIFT_SELECT}
            WHERE ($1::uuid IS NULL OR s.branch_id = $1) AND s.opened_at >= $2 AND s.opened_at < $3 AND ($4::uuid IS NULL OR s.user_id = $4)
            ORDER BY s.opened_at DESC LIMIT 100`, [branchId, from, to, q.user || null]),
    query('SELECT id, full_name AS name FROM users WHERE active ORDER BY full_name'),
  ])
  // With a search or method filter, shift totals would not match the filtered orders, so shifts are listed unfiltered.
  const shiftRows = await Promise.all(shifts.rows.map(withTotals))
  return {
    totals: tot.rows[0], series: series.rows, byHour: hours.rows, byWeekday: weekdays.rows, byMethod: methods.rows,
    byCashier: cashiers.rows, topProducts: products.rows, byBranch: branches.rows, orders: orders.rows,
    shifts: shiftRows, cashiers: people.rows, group: q.group === 'month' ? 'month' : 'day',
  }
})

// ---------- finance & costs ----------
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''))
const needDate = (s, msg = 'A valid date is required') => {
  if (!isDate(s)) throw new HttpError(400, msg)
  return s
}
const scopeBranch = (user, requested) => (user.branchId ? user.branchId : requested || null)

route('GET', 'expense-categories', { perm: ['finance.view', 'finance.manage'] }, async () =>
  (await query('SELECT id, name FROM expense_categories ORDER BY name')).rows)
route('POST', 'expense-categories', { perm: 'finance.manage' }, async ({ user, body }) => {
  try {
    const id = uid()
    await query('INSERT INTO expense_categories (id, name) VALUES ($1,$2)', [id, need(body.name, 'Name is required')])
    await log(user, { action: 'finance.category', entity: 'expense_category', entityId: id, summary: `Created expense category ${body.name}` })
    return { id }
  } catch (e) { dup(e, 'Category already exists') }
})
route('PUT', 'expense-categories/:id', { perm: 'finance.manage' }, async ({ params, body }) => {
  try {
    await updateOne('expense_categories', params.id, 'UPDATE expense_categories SET name=$2 WHERE id=$1',
      [params.id, need(body.name, 'Name is required')])
    return { id: params.id }
  } catch (e) { dup(e, 'Category already exists') }
})
route('DELETE', 'expense-categories/:id', { perm: 'finance.manage' }, async ({ params }) => {
  try {
    await query('DELETE FROM expense_categories WHERE id=$1', [params.id])
    return { ok: true }
  } catch (e) {
    if (e.code === 'ER_ROW_IS_REFERENCED_2') throw new HttpError(409, 'This category has expenses recorded - they must be removed first')
    throw e
  }
})

route('GET', 'expenses', { perm: ['finance.view', 'finance.manage'] }, async ({ user, query: q }) => {
  await materializeRecurring()
  const { rows } = await query(
    `SELECT e.id, e.branch_id, b.code AS branch_code, e.category_id, c.name AS category, e.description, e.amount, e.recurring_id,
            DATE_FORMAT(e.expense_date, '%Y-%m-%d') AS expense_date, u.full_name AS recorded_by
       FROM expenses e JOIN expense_categories c ON c.id = e.category_id
       LEFT JOIN branches b ON b.id = e.branch_id LEFT JOIN users u ON u.id = e.user_id
      WHERE ($1::uuid IS NULL OR e.branch_id = $1) AND e.expense_date >= $2 AND e.expense_date <= $3
      ORDER BY e.expense_date DESC, e.created_at DESC LIMIT 500`,
    [scopeBranch(user, q.branch), needDate(q.fromDate), needDate(q.toDate)])
  return rows
})

function expenseFields(user, b) {
  const branchId = user.branchId || nullable(b.branchId)
  if (branchId) requireBranchAccess(user, branchId)
  return [
    branchId,
    need(b.categoryId, 'Category is required'),
    need(b.description, 'Description is required'),
    (() => { const n = Number(b.amount); if (!(n > 0)) throw new HttpError(400, 'Amount must be greater than 0'); return Math.round(n * 100) / 100 })(),
    needDate(b.expenseDate),
  ]
}
route('POST', 'expenses', { perm: 'finance.manage' }, async ({ user, body }) => {
  try {
    const id = uid()
    await query(
      `INSERT INTO expenses (id, branch_id, category_id, description, amount, expense_date, user_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`, [id, ...expenseFields(user, body), user.id])
    await log(user, { action: 'finance.expense_create', entity: 'expense', entityId: id, branchId: body.branchId || user.branchId, summary: `Recorded expense ${rs(body.amount)} - ${body.description}` })
    return { id }
  } catch (e) { dup(e, 'Conflict') }
})
async function ownExpense(user, id) {
  const e = (await query('SELECT id, branch_id FROM expenses WHERE id=$1', [id])).rows[0]
  if (!e) throw new HttpError(404, 'Expense not found')
  if (user.branchId && e.branch_id !== user.branchId) throw new HttpError(403, 'Not allowed for this branch')
}
route('PUT', 'expenses/:id', { perm: 'finance.manage' }, async ({ user, params, body }) => {
  await ownExpense(user, params.id)
  try {
    await query(
      `UPDATE expenses SET branch_id=$2, category_id=$3, description=$4, amount=$5, expense_date=$6 WHERE id=$1`,
      [params.id, ...expenseFields(user, body)])
    await log(user, { action: 'finance.expense_update', entity: 'expense', entityId: params.id, summary: `Edited expense ${rs(body.amount)} - ${body.description}` })
    return { id: params.id }
  } catch (e) { dup(e, 'Conflict') }
})
route('DELETE', 'expenses/:id', { perm: 'finance.manage' }, async ({ user, params }) => {
  await ownExpense(user, params.id)
  const old = (await query('SELECT description, amount, recurring_id FROM expenses WHERE id=$1', [params.id])).rows[0]
  if (old?.recurring_id) throw new HttpError(400, 'This entry comes from a recurring cost. Change or stop the recurring cost instead of deleting a month.')
  await query('DELETE FROM expenses WHERE id=$1', [params.id])
  await log(user, { action: 'finance.expense_delete', entity: 'expense', entityId: params.id, summary: `Deleted expense ${rs(old?.amount)} - ${old?.description || ''}` })
  return { ok: true }
})

// ---------- recurring costs (monthly rent etc.) ----------
const recurringFields = (user, b) => {
  const branchId = user.branchId || nullable(b.branchId)
  if (branchId) requireBranchAccess(user, branchId)
  const day = Number(b.dayOfMonth)
  if (!Number.isInteger(day) || day < 1 || day > 28) throw new HttpError(400, 'Day of the month must be between 1 and 28')
  return { branchId, categoryId: need(b.categoryId, 'Category is required'), description: need(b.description, 'Description is required'), day }
}
const rateAmount = (v) => { const n = Number(v); if (!(n > 0)) throw new HttpError(400, 'Amount must be greater than 0'); return Math.round(n * 100) / 100 }
async function ownRecurring(user, id) {
  const r = (await query('SELECT id, branch_id, description FROM recurring_expenses WHERE id = $1', [id])).rows[0]
  if (!r) throw new HttpError(404, 'Recurring cost not found')
  if (user.branchId && r.branch_id !== user.branchId) throw new HttpError(403, 'Not allowed for this branch')
  return r
}
route('GET', 'recurring', { perm: ['finance.view', 'finance.manage'] }, async ({ user }) => {
  await materializeRecurring()
  const where = user.branchId ? 'r.branch_id = $1' : '1 = 1'
  return loadRecurring(where, user.branchId ? [user.branchId] : [])
})
route('POST', 'recurring', { perm: 'finance.manage' }, async ({ user, body }) => {
  const f = recurringFields(user, body)
  const start = needDate(body.startDate, 'Start date is required')
  const amount = rateAmount(body.amount)
  const id = uid()
  try {
    await query(`INSERT INTO recurring_expenses (id, branch_id, category_id, description, day_of_month, start_date, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [id, f.branchId, f.categoryId, f.description, f.day, start, user.id])
    await query('INSERT INTO recurring_rates (id, recurring_id, amount, effective_from) VALUES ($1,$2,$3,$4)', [uid(), id, amount, start])
  } catch (e) { dup(e, 'Conflict') }
  await materializeRecurring(true)
  await log(user, { action: 'finance.recurring_create', entity: 'recurring', entityId: id, branchId: f.branchId, summary: `Added monthly cost "${f.description}" ${rs(amount)} from ${start}`, details: { day: f.day, amount, start } })
  return { id }
})
route('PUT', 'recurring/:id', { perm: 'finance.manage' }, async ({ user, params, body }) => {
  const old = await ownRecurring(user, params.id)
  const f = recurringFields(user, body)
  const end = body.endDate ? needDate(body.endDate) : null
  try {
    await query('UPDATE recurring_expenses SET branch_id=$2, category_id=$3, description=$4, day_of_month=$5, end_date=$6, active=$7 WHERE id=$1',
      [params.id, f.branchId, f.categoryId, f.description, f.day, end, body.active === false ? 0 : 1])
  } catch (e) { dup(e, 'Conflict') }
  await reapplyRates(params.id, `${slToday().slice(0, 7)}-01`)
  await materializeRecurring(true)
  await log(user, { action: 'finance.recurring_update', entity: 'recurring', entityId: params.id, branchId: f.branchId, summary: `${body.active === false ? 'Stopped' : 'Edited'} monthly cost "${f.description}"`, details: { was: old.description, endDate: end } })
  return { id: params.id }
})
// A new amount (e.g. the landlord raises the rent) that applies from a month onward; earlier months keep the old amount.
route('POST', 'recurring/:id/rates', { perm: 'finance.manage' }, async ({ user, params, body }) => {
  const r = await ownRecurring(user, params.id)
  const amount = rateAmount(body.amount)
  const from = needDate(body.effectiveFrom, 'Effective date is required')
  await query('INSERT INTO recurring_rates (id, recurring_id, amount, effective_from) VALUES ($1,$2,$3,$4) ON DUPLICATE KEY UPDATE amount = VALUES(amount)', [uid(), params.id, amount, from])
  await reapplyRates(params.id, from)
  await materializeRecurring(true)
  await log(user, { action: 'finance.recurring_rate', entity: 'recurring', entityId: params.id, branchId: r.branch_id, summary: `"${r.description}" is now ${rs(amount)} per month from ${from}`, details: { amount, from } })
  return { ok: true }
})
route('DELETE', 'recurring/:id/rates/:rateId', { perm: 'finance.manage' }, async ({ user, params }) => {
  const r = await ownRecurring(user, params.id)
  const count = (await query('SELECT count(*) AS n FROM recurring_rates WHERE recurring_id = $1', [params.id])).rows[0].n
  if (count <= 1) throw new HttpError(400, 'A recurring cost needs at least one amount')
  const rate = (await query("SELECT DATE_FORMAT(effective_from, '%Y-%m-%d') AS d FROM recurring_rates WHERE id = $1 AND recurring_id = $2", [params.rateId, params.id])).rows[0]
  if (!rate) throw new HttpError(404, 'Amount not found')
  await query('DELETE FROM recurring_rates WHERE id = $1', [params.rateId])
  await reapplyRates(params.id, rate.d)
  await log(user, { action: 'finance.recurring_rate', entity: 'recurring', entityId: params.id, branchId: r.branch_id, summary: `Removed an amount change (from ${rate.d}) of "${r.description}"` })
  return { ok: true }
})

route('GET', 'finance/summary', { perm: 'finance.view' }, async ({ user, query: q }) => {
  await materializeRecurring()
  const branchId = scopeBranch(user, q.branch)
  const from = new Date(q.from), to = new Date(q.to)
  if (isNaN(from) || isNaN(to)) throw new HttpError(400, 'from and to are required')
  const fromDate = needDate(q.fromDate), toDate = needDate(q.toDate)
  const month = q.group === 'month'
  const SALE_FMT = month ? '%Y-%m' : '%Y-%m-%d'
  // Sri Lanka is a fixed UTC+5:30, so a plain offset gives the local calendar day.
  const salePeriod = `DATE_FORMAT(DATE_ADD(o.created_at, INTERVAL 330 MINUTE), '${SALE_FMT}')`
  const expPeriod = `DATE_FORMAT(e.expense_date, '${SALE_FMT}')`
  const OW = `o.status='completed' AND ($1::uuid IS NULL OR o.branch_id=$1) AND o.created_at >= $2 AND o.created_at < $3`
  const EW = `($1::uuid IS NULL OR e.branch_id=$1) AND e.expense_date >= $2 AND e.expense_date <= $3`
  const op = [branchId, from, to]
  const ep = [branchId, fromDate, toDate]

  const [rev, revSeries, cogsSeries, expSeries, expCat, saleBranch, cogsBranch, expBranch, prod, noCost, recPaid, recItems] = await Promise.all([
    query(`SELECT count(*) AS orders, COALESCE(sum(o.total - o.returned_total),0) AS revenue, COALESCE(sum(o.discount),0) AS discount, COALESCE(sum(o.returned_total),0) AS refunds FROM orders o WHERE ${OW}`, op),
    query(`SELECT ${salePeriod} AS period, sum(o.total - o.returned_total) AS v FROM orders o WHERE ${OW} GROUP BY period`, op),
    query(`SELECT ${salePeriod} AS period, sum((i.qty - i.restocked_qty) * i.unit_cost) AS v FROM order_items i JOIN orders o ON o.id=i.order_id WHERE ${OW} GROUP BY period`, op),
    query(`SELECT ${expPeriod} AS period, sum(e.amount) AS v FROM expenses e WHERE ${EW} GROUP BY period`, ep),
    query(`SELECT c.name, sum(e.amount) AS amount, count(*) AS entries FROM expenses e JOIN expense_categories c ON c.id=e.category_id WHERE ${EW} GROUP BY c.name ORDER BY amount DESC`, ep),
    query(`SELECT o.branch_id AS id, b.name, sum(o.total - o.returned_total) AS v FROM orders o JOIN branches b ON b.id=o.branch_id WHERE ${OW} GROUP BY o.branch_id, b.name`, op),
    query(`SELECT o.branch_id AS id, sum((i.qty - i.restocked_qty) * i.unit_cost) AS v FROM order_items i JOIN orders o ON o.id=i.order_id WHERE ${OW} GROUP BY o.branch_id`, op),
    query(`SELECT e.branch_id AS id, COALESCE(b.name, 'Shared costs') AS name, sum(e.amount) AS v FROM expenses e LEFT JOIN branches b ON b.id=e.branch_id WHERE ${EW} GROUP BY e.branch_id, b.name`, ep),
    query(`SELECT i.name, i.unit, sum(i.qty - i.returned_qty) AS qty, sum((i.qty - i.returned_qty) * i.unit_price) AS revenue, sum((i.qty - i.restocked_qty) * i.unit_cost) AS cost
             FROM order_items i JOIN orders o ON o.id=i.order_id WHERE ${OW}
            GROUP BY i.product_id, i.name, i.unit ORDER BY (sum((i.qty - i.returned_qty) * i.unit_price) - sum((i.qty - i.restocked_qty) * i.unit_cost)) DESC LIMIT 10`, op),
    query(`SELECT count(DISTINCT i.product_id) AS n FROM order_items i JOIN orders o ON o.id=i.order_id WHERE ${OW} AND i.unit_cost = 0`, op),
    query(`SELECT COALESCE(sum(e.amount),0) AS v FROM expenses e WHERE ${EW} AND e.recurring_id IS NOT NULL`, ep),
    loadRecurring('r.active = 1 AND ($1::uuid IS NULL OR r.branch_id = $1)', [branchId]),
  ])

  const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100
  const periods = new Map()
  const put = (rows, key) => rows.forEach((r) => {
    const p = periods.get(r.period) || { period: r.period, revenue: 0, cogs: 0, expenses: 0 }
    p[key] = r2(r.v)
    periods.set(r.period, p)
  })
  put(revSeries.rows, 'revenue'); put(cogsSeries.rows, 'cogs'); put(expSeries.rows, 'expenses')
  const series = [...periods.values()].sort((a, b) => (a.period < b.period ? -1 : 1))
    .map((p) => ({ ...p, profit: r2(p.revenue - p.cogs - p.expenses) }))

  const branches = new Map()
  const bput = (rows, key) => rows.forEach((r) => {
    const k = r.id || 'shared'
    const b = branches.get(k) || { name: r.name, revenue: 0, cogs: 0, expenses: 0 }
    if (r.name) b.name = r.name
    b[key] = r2(r.v)
    branches.set(k, b)
  })
  bput(saleBranch.rows, 'revenue'); bput(cogsBranch.rows, 'cogs'); bput(expBranch.rows, 'expenses')
  const byBranch = [...branches.values()].map((b) => ({ ...b, profit: r2(b.revenue - b.cogs - b.expenses) }))

  const revenue = r2(rev.rows[0].revenue)
  const cogs = r2(series.reduce((s, p) => s + p.cogs, 0))
  const expenses = r2(series.reduce((s, p) => s + p.expenses, 0))
  return {
    totals: {
      orders: rev.rows[0].orders, revenue, discount: r2(rev.rows[0].discount), refunds: r2(rev.rows[0].refunds), cogs,
      grossProfit: r2(revenue - cogs), expenses, recurringExpenses: r2(recPaid.rows[0].v), netProfit: r2(revenue - cogs - expenses),
    },
    series,
    recurring: {
      monthlyTotal: r2(recItems.reduce((s, i) => s + i.current_amount, 0)),
      items: recItems.map((i) => ({ id: i.id, description: i.description, category: i.category, branch_code: i.branch_code, amount: i.current_amount, day: i.day_of_month, next_due: i.next_due })),
    },
    expensesByCategory: expCat.rows.map((c) => ({ name: c.name, amount: r2(c.amount), entries: c.entries })),
    byBranch,
    topProducts: prod.rows.map((p) => ({
      name: p.name, unit: p.unit, qty: p.qty, revenue: r2(p.revenue), cost: r2(p.cost), profit: r2(p.revenue - p.cost),
    })),
    productsWithoutCost: noCost.rows[0].n,
  }
})

// ---------- activity log ----------
route('GET', 'logs/users', { perm: 'logs.view' }, async () =>
  (await query('SELECT id, full_name FROM users ORDER BY full_name')).rows)
route('GET', 'logs', { perm: 'logs.view' }, async ({ user, query: q }) => {
  const branchId = user.branchId || q.branch || null
  const limit = Math.min(Math.max(Number(q.limit) || 100, 1), 200)
  const [curTime, curId] = q.before ? String(q.before).split('|') : [null, null]
  const params = [
    branchId, q.from ? new Date(q.from) : null, q.to ? new Date(q.to) : null, q.user || null,
    q.group ? `${String(q.group).replace(/[^a-z_]/g, '')}.%` : null, q.q ? `%${q.q}%` : null,
    curTime ? new Date(curTime) : null, curId || null,
  ]
  const { rows } = await query(
    `SELECT l.id, l.created_at, l.user_id, l.user_name, l.branch_id, b.code AS branch_code, l.action, l.entity, l.entity_id, l.summary, l.details, l.ip
       FROM audit_logs l LEFT JOIN branches b ON b.id = l.branch_id
      WHERE ($1::uuid IS NULL OR l.branch_id = $1) AND ($2::timestamptz IS NULL OR l.created_at >= $2) AND ($3::timestamptz IS NULL OR l.created_at < $3)
        AND ($4::text IS NULL OR l.user_id = $4) AND ($5::text IS NULL OR l.action LIKE $5) AND ($6::text IS NULL OR l.summary LIKE $6)
        AND ($7::timestamptz IS NULL OR (l.created_at, l.id) < ($7, $8))
      ORDER BY l.created_at DESC, l.id DESC LIMIT ${limit}`, params)
  return { rows, next: rows.length === limit ? `${rows[rows.length - 1].created_at.toISOString()}|${rows[rows.length - 1].id}` : null }
})

// ---------- dispatcher ----------
export default async function handler(req, res) {
  try {
    const url = new URL(req.url, 'http://localhost')
    const path = url.pathname.replace(/^\/api\/?/, '').replace(/\/+$/, '')
    const method = req.method
    const q = Object.fromEntries(url.searchParams)

    let match, params = {}
    let pathMatched = false
    for (const r of routes) {
      const m = r.re.exec(path)
      if (!m) continue
      pathMatched = true
      if (r.method !== method) continue
      match = r
      r.keys.forEach((k, i) => (params[k] = decodeURIComponent(m[i + 1])))
      break
    }
    if (!match) throw new HttpError(pathMatched ? 405 : 404, pathMatched ? 'Method not allowed' : 'Not found')

    let user = null
    if (!match.opts.public) {
      await ensureSchema()
      user = await authenticate(req)
      user.ip = clientIp(req)
      if (match.opts.perm) requirePerm(user, ...[].concat(match.opts.perm))
    }
    const body = req.body && typeof req.body === 'object' ? req.body : {}
    const out = await match.fn({ req, user, params, query: q, body })
    res.setHeader('Cache-Control', 'no-store')
    res.status(200).json(out)
  } catch (e) {
    if (e instanceof HttpError) return res.status(e.status).json({ error: e.message })
    console.error(e)
    res.status(500).json({ error: 'Server error' })
  }
}
