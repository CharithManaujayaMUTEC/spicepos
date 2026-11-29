import bcrypt from 'bcryptjs'
import { query, tx, ensureSchema, uid, isDup, withLock } from './_lib/db.js'
import {
  HttpError, authenticate, signToken, loadUser, can, requirePerm, requireBranchAccess, parsePerms,
} from './_lib/auth.js'
import { applyOp } from './_lib/ops.js'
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
  return { token: signToken(userId), user: await loadUser(userId) }
})

route('POST', 'auth/login', { public: true }, async ({ body }) => {
  await ensureSchema()
  const username = need(body.username, 'Username is required').toLowerCase()
  const password = need(body.password, 'Password is required')
  const { rows } = await query('SELECT id, password_hash, active FROM users WHERE username = $1', [username])
  const u = rows[0]
  if (!u || !(await bcrypt.compare(password, u.password_hash))) throw new HttpError(401, 'Wrong username or password')
  if (!u.active) throw new HttpError(403, 'This account is disabled')
  await query('UPDATE users SET last_login = now() WHERE id = $1', [u.id])
  return { token: signToken(u.id), user: await loadUser(u.id) }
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
route('POST', 'branches', { perm: 'branches.manage' }, async ({ body }) => {
  try {
    const id = uid()
    await query(
      'INSERT INTO branches (id, code, name, address, phone) VALUES ($1,$2,$3,$4,$5)',
      [id, need(body.code, 'Code is required').toUpperCase(), need(body.name, 'Name is required'), nullable(body.address), nullable(body.phone)],
    )
    return { id }
  } catch (e) { dup(e, 'Branch code already exists') }
})
route('PUT', 'branches/:id', { perm: 'branches.manage' }, async ({ params, body }) => {
  try {
    await updateOne('branches', params.id,
      `UPDATE branches SET code=$2, name=$3, address=$4, phone=$5, active=$6 WHERE id=$1`,
      [params.id, need(body.code, 'Code is required').toUpperCase(), need(body.name, 'Name is required'),
       nullable(body.address), nullable(body.phone), body.active !== false])
    return { id: params.id }
  } catch (e) { dup(e, 'Branch code already exists') }
})

// ---------- categories ----------
route('GET', 'categories', async () => (await query('SELECT id, name, sort_order FROM categories ORDER BY sort_order, name')).rows)
route('POST', 'categories', { perm: 'products.manage' }, async ({ body }) => {
  try {
    const id = uid()
    await query('INSERT INTO categories (id, name, sort_order) VALUES ($1,$2,$3)',
      [id, need(body.name, 'Name is required'), Number(body.sortOrder) || 0])
    return { id }
  } catch (e) { dup(e, 'Category already exists') }
})
route('PUT', 'categories/:id', { perm: 'products.manage' }, async ({ params, body }) => {
  try {
    await updateOne('categories', params.id, 'UPDATE categories SET name=$2, sort_order=$3 WHERE id=$1',
      [params.id, need(body.name, 'Name is required'), Number(body.sortOrder) || 0])
    return { id: params.id }
  } catch (e) { dup(e, 'Category already exists') }
})
route('DELETE', 'categories/:id', { perm: 'products.manage' }, async ({ params }) => {
  await query('DELETE FROM categories WHERE id=$1', [params.id])
  return { ok: true }
})

// ---------- products ----------
const PRODUCT_COLS = `p.id, p.code, p.barcode, p.name, p.name_si, p.category_id, p.unit, p.price, p.cost,
                      p.reorder_level, p.image, p.active, p.updated_at`
route('GET', 'products', { perm: ['products.view', 'pos.sell'] }, async () =>
  (await query(`SELECT ${PRODUCT_COLS} FROM products p ORDER BY p.code`)).rows)

function cleanImage(v) {
  const s = nullable(v)
  if (!s) return null
  if (s.length > 400000) throw new HttpError(400, 'Image is too large (max about 300 KB)')
  if (!/^(\/[\w./-]+|data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+)$/.test(s)) throw new HttpError(400, 'Invalid image')
  return s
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
  ]
}
route('POST', 'products', { perm: 'products.manage' }, async ({ body }) => {
  try {
    const id = uid()
    await query(
      `INSERT INTO products (id, code, barcode, name, name_si, category_id, unit, price, cost, reorder_level, image)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, [id, ...productFields(body)])
    return { id }
  } catch (e) { dup(e, 'A product with that code or barcode already exists') }
})
route('PUT', 'products/:id', { perm: 'products.manage' }, async ({ params, body }) => {
  try {
    await updateOne('products', params.id,
      `UPDATE products SET code=$2, barcode=$3, name=$4, name_si=$5, category_id=$6, unit=$7,
              price=$8, cost=$9, reorder_level=$10, image=$11, active=$12, updated_at=NOW(3)
        WHERE id=$1`,
      [params.id, ...productFields(body), body.active !== false])
    return { id: params.id }
  } catch (e) { dup(e, 'A product with that code or barcode already exists') }
})
route('DELETE', 'products/:id', { perm: 'products.manage' }, async ({ params }) => {
  // Soft delete: keeps order history intact.
  await query('UPDATE products SET active=0, updated_at=NOW(3) WHERE id=$1', [params.id])
  return { ok: true }
})

// Bulk upsert by product code (used by the CSV import screen). Categories are created on the fly.
route('POST', 'products/import', { perm: 'products.manage' }, async ({ body }) => {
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
          `INSERT INTO products (id, code, barcode, name, name_si, category_id, unit, price, cost, reorder_level, image)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
           ON DUPLICATE KEY UPDATE image=COALESCE(VALUES(image), image), barcode=VALUES(barcode), name=VALUES(name), name_si=VALUES(name_si),
             category_id=VALUES(category_id), unit=VALUES(unit), price=VALUES(price), cost=VALUES(cost),
             reorder_level=VALUES(reorder_level), active=1, updated_at=NOW(3)`, [uid(), ...f])
        res.affectedRows === 1 ? created++ : updated++ // MySQL: 1 = inserted, 2 = updated
      } catch (e) {
        throw new HttpError(400, `Row ${idx + 1}: ${e.status ? e.message : isDup(e) ? 'duplicate barcode' : e.message}`)
      }
    }
  })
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

// ---------- offline sync ----------
route('GET', 'sync/pull', async ({ user, query: q }) => {
  const branchId = need(q.branch, 'branch is required')
  requireBranchAccess(user, branchId)
  const [products, categories, stock] = await Promise.all([
    query(`SELECT ${PRODUCT_COLS} FROM products p WHERE p.active ORDER BY p.code`),
    query('SELECT id, name, sort_order FROM categories ORDER BY sort_order, name'),
    query('SELECT product_id, qty FROM stock WHERE branch_id = $1', [branchId]),
  ])
  return { products: products.rows, categories: categories.rows, stock: stock.rows, serverTime: new Date().toISOString() }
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
    `SELECT o.id, o.receipt_no, o.branch_id, b.code AS branch_code, o.status, o.subtotal, o.discount, o.total,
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
  o.items = (await query('SELECT product_id, name, unit, qty, unit_price, line_total FROM order_items WHERE order_id=$1', [params.id])).rows
  return o
})
route('POST', 'orders/:id/void', { perm: 'orders.void' }, async ({ user, params }) => {
  await tx(async (c) => {
    const o = (await c.query('SELECT id, branch_id, status FROM orders WHERE id=$1 FOR UPDATE', [params.id])).rows[0]
    if (!o) throw new HttpError(404, 'Order not found')
    requireBranchAccess(user, o.branch_id)
    if (o.status === 'void') throw new HttpError(409, 'Order is already void')
    await c.query(`UPDATE orders SET status='void', voided_at=NOW(3), voided_by=$2 WHERE id=$1`, [o.id, user.id])
    const items = (await c.query('SELECT product_id, qty FROM order_items WHERE order_id=$1', [o.id])).rows
    for (const i of items) {
      await c.query('UPDATE stock SET qty = qty + $3 WHERE branch_id=$1 AND product_id=$2', [o.branch_id, i.product_id, i.qty])
      await c.query(`INSERT INTO stock_movements (branch_id, product_id, delta, reason, order_id, user_id)
                     VALUES ($1,$2,$3,'void',$4,$5)`, [o.branch_id, i.product_id, i.qty, o.id, user.id])
    }
  })
  return { ok: true }
})

// ---------- users ----------
const USER_SELECT = `SELECT u.id, u.username, u.full_name, u.active, u.branch_id, u.role_id, u.last_login,
                            r.name AS role_name, b.name AS branch_name
                       FROM users u JOIN roles r ON r.id=u.role_id LEFT JOIN branches b ON b.id=u.branch_id`
route('GET', 'users', { perm: ['users.view', 'users.manage'] }, async () =>
  (await query(`${USER_SELECT} ORDER BY u.full_name`)).rows)
route('POST', 'users', { perm: 'users.manage' }, async ({ body }) => {
  const password = need(body.password, 'Password is required')
  if (password.length < 8) throw new HttpError(400, 'Password must be at least 8 characters')
  try {
    const id = uid()
    await query(
      `INSERT INTO users (id, username, full_name, password_hash, role_id, branch_id)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [id, need(body.username, 'Username is required').toLowerCase(), need(body.fullName, 'Full name is required'),
       await bcrypt.hash(password, 10), need(body.roleId, 'Role is required'), nullable(body.branchId)])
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
route('POST', 'roles', { perm: 'roles.manage' }, async ({ body }) => {
  try {
    const id = uid()
    await query(
      'INSERT INTO roles (id, name, description, permissions) VALUES ($1,$2,$3,$4)',
      [id, need(body.name, 'Name is required'), nullable(body.description), JSON.stringify(cleanPerms(body.permissions))])
    return { id }
  } catch (e) { dup(e, 'Role name already exists') }
})
route('PUT', 'roles/:id', { perm: 'roles.manage' }, async ({ params, body }) => {
  const r = (await query('SELECT is_system FROM roles WHERE id=$1', [params.id])).rows[0]
  if (!r) throw new HttpError(404, 'Role not found')
  if (r.is_system) throw new HttpError(400, 'The Administrator role cannot be edited')
  try {
    await query('UPDATE roles SET name=$2, description=$3, permissions=$4 WHERE id=$1',
      [params.id, need(body.name, 'Name is required'), nullable(body.description), JSON.stringify(cleanPerms(body.permissions))])
    return { ok: true }
  } catch (e) { dup(e, 'Role name already exists') }
})
route('DELETE', 'roles/:id', { perm: 'roles.manage' }, async ({ params }) => {
  const r = (await query('SELECT is_system, (SELECT count(*)::int FROM users WHERE role_id=$1) AS n FROM roles WHERE id=$1', [params.id])).rows[0]
  if (!r) throw new HttpError(404, 'Role not found')
  if (r.is_system) throw new HttpError(400, 'The Administrator role cannot be deleted')
  if (r.n > 0) throw new HttpError(409, 'Role is still assigned to users')
  await query('DELETE FROM roles WHERE id=$1', [params.id])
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
    query(`SELECT count(*)::int AS orders, COALESCE(sum(total),0) AS revenue, COALESCE(sum(discount),0) AS discount
             FROM orders o WHERE ${W}`, base),
    // Sri Lanka is a fixed UTC+5:30 (no DST), so a plain offset is exact.
    query(`SELECT DATE_FORMAT(DATE_ADD(o.created_at, INTERVAL 330 MINUTE), '%Y-%m-%d') AS day, count(*) AS orders, sum(total) AS revenue
             FROM orders o WHERE ${W} GROUP BY day ORDER BY day`, base),
    query(`SELECT payment_method, count(*)::int AS orders, sum(total) AS revenue FROM orders o WHERE ${W} GROUP BY 1`, base),
    query(`SELECT i.name, i.unit, sum(i.qty) AS qty, sum(i.line_total) AS revenue
             FROM order_items i JOIN orders o ON o.id=i.order_id WHERE ${W}
            GROUP BY i.name, i.unit ORDER BY revenue DESC LIMIT 8`, base),
    query(`SELECT b.name, count(*)::int AS orders, sum(o.total) AS revenue
             FROM orders o JOIN branches b ON b.id=o.branch_id WHERE ${W} GROUP BY b.name ORDER BY revenue DESC`, base),
    branchId
      ? query(`SELECT p.code, p.name, p.unit, p.reorder_level, COALESCE(s.qty,0) AS qty
                 FROM products p LEFT JOIN stock s ON s.product_id=p.id AND s.branch_id=$1
                WHERE p.active AND p.reorder_level > 0 AND COALESCE(s.qty,0) <= p.reorder_level ORDER BY p.code LIMIT 20`, [branchId])
      : Promise.resolve({ rows: [] }),
  ])
  return { totals: tot.rows[0], byDay: byDay.rows, byPayment: byPay.rows, topProducts: top.rows, byBranch: byBranch.rows, lowStock: low.rows }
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
route('POST', 'expense-categories', { perm: 'finance.manage' }, async ({ body }) => {
  try {
    const id = uid()
    await query('INSERT INTO expense_categories (id, name) VALUES ($1,$2)', [id, need(body.name, 'Name is required')])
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
  const { rows } = await query(
    `SELECT e.id, e.branch_id, b.code AS branch_code, e.category_id, c.name AS category, e.description, e.amount,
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
    return { id: params.id }
  } catch (e) { dup(e, 'Conflict') }
})
route('DELETE', 'expenses/:id', { perm: 'finance.manage' }, async ({ user, params }) => {
  await ownExpense(user, params.id)
  await query('DELETE FROM expenses WHERE id=$1', [params.id])
  return { ok: true }
})

route('GET', 'finance/summary', { perm: 'finance.view' }, async ({ user, query: q }) => {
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

  const [rev, revSeries, cogsSeries, expSeries, expCat, saleBranch, cogsBranch, expBranch, prod, noCost] = await Promise.all([
    query(`SELECT count(*) AS orders, COALESCE(sum(o.total),0) AS revenue, COALESCE(sum(o.discount),0) AS discount FROM orders o WHERE ${OW}`, op),
    query(`SELECT ${salePeriod} AS period, sum(o.total) AS v FROM orders o WHERE ${OW} GROUP BY period`, op),
    query(`SELECT ${salePeriod} AS period, sum(i.qty * i.unit_cost) AS v FROM order_items i JOIN orders o ON o.id=i.order_id WHERE ${OW} GROUP BY period`, op),
    query(`SELECT ${expPeriod} AS period, sum(e.amount) AS v FROM expenses e WHERE ${EW} GROUP BY period`, ep),
    query(`SELECT c.name, sum(e.amount) AS amount, count(*) AS entries FROM expenses e JOIN expense_categories c ON c.id=e.category_id WHERE ${EW} GROUP BY c.name ORDER BY amount DESC`, ep),
    query(`SELECT o.branch_id AS id, b.name, sum(o.total) AS v FROM orders o JOIN branches b ON b.id=o.branch_id WHERE ${OW} GROUP BY o.branch_id, b.name`, op),
    query(`SELECT o.branch_id AS id, sum(i.qty * i.unit_cost) AS v FROM order_items i JOIN orders o ON o.id=i.order_id WHERE ${OW} GROUP BY o.branch_id`, op),
    query(`SELECT e.branch_id AS id, COALESCE(b.name, 'Shared costs') AS name, sum(e.amount) AS v FROM expenses e LEFT JOIN branches b ON b.id=e.branch_id WHERE ${EW} GROUP BY e.branch_id, b.name`, ep),
    query(`SELECT i.name, i.unit, sum(i.qty) AS qty, sum(i.line_total) AS revenue, sum(i.qty * i.unit_cost) AS cost
             FROM order_items i JOIN orders o ON o.id=i.order_id WHERE ${OW}
            GROUP BY i.product_id, i.name, i.unit ORDER BY (sum(i.line_total) - sum(i.qty * i.unit_cost)) DESC LIMIT 10`, op),
    query(`SELECT count(DISTINCT i.product_id) AS n FROM order_items i JOIN orders o ON o.id=i.order_id WHERE ${OW} AND i.unit_cost = 0`, op),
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
      orders: rev.rows[0].orders, revenue, discount: r2(rev.rows[0].discount), cogs,
      grossProfit: r2(revenue - cogs), expenses, netProfit: r2(revenue - cogs - expenses),
    },
    series,
    expensesByCategory: expCat.rows.map((c) => ({ name: c.name, amount: r2(c.amount), entries: c.entries })),
    byBranch,
    topProducts: prod.rows.map((p) => ({
      name: p.name, unit: p.unit, qty: p.qty, revenue: r2(p.revenue), cost: r2(p.cost), profit: r2(p.revenue - p.cost),
    })),
    productsWithoutCost: noCost.rows[0].n,
  }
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
