// Idempotent first-deploy seeder. Runs automatically in the Vercel build (see "vercel-build").
// Nothing is hard-coded: every value comes from environment variables / the CSV file you name.
//
//   ADMIN_USERNAME, ADMIN_PASSWORD, ADMIN_NAME   the administrator account
//   BRANCHES                                      "Branch One:B1,Branch Two:B2"
//   SEED_PRODUCTS_FILE                            optional CSV (e.g. data/products-notebook.csv)
//
// Safe to run on every deploy: it only seeds an EMPTY database and never overwrites passwords.
import fs from 'node:fs'
import bcrypt from 'bcryptjs'
import { ensureSchema, query, tx, uid, getPool } from '../api/_lib/db.js'
import { ALL_PERMISSIONS } from '../shared/permissions.js'

if (!process.env.DATABASE_URL) {
  console.log('[seed] DATABASE_URL not set - skipping.')
  process.exit(0)
}

function parseCSV(text) {
  const rows = []
  let row = [], cur = '', q = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++ } else if (ch === '"') q = false; else cur += ch
    } else if (ch === '"') q = true
    else if (ch === ',') { row.push(cur); cur = '' }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      row.push(cur); cur = ''
      if (row.some((c) => c.trim() !== '')) rows.push(row)
      row = []
    } else cur += ch
  }
  row.push(cur)
  if (row.some((c) => c.trim() !== '')) rows.push(row)
  const head = rows[0].map((h) => h.trim().toLowerCase().replace(/\s+/g, '_'))
  return rows.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])))
}

try {
  await ensureSchema()
  const env = process.env

  const users = (await query('SELECT count(*) AS n FROM users')).rows[0].n
  if (users > 0) {
    console.log('[seed] Users already exist - admin/branch seeding skipped.')
  } else if (!env.ADMIN_USERNAME || !env.ADMIN_PASSWORD || !env.BRANCHES) {
    console.log('[seed] ADMIN_USERNAME / ADMIN_PASSWORD / BRANCHES not all set - skipping (the first-run setup page will be used instead).')
  } else {
    if (env.ADMIN_PASSWORD.length < 8) throw new Error('ADMIN_PASSWORD must be at least 8 characters')
    const branches = env.BRANCHES.split(',').map((s) => s.trim()).filter(Boolean).map((s) => {
      const [name, code] = s.split(':').map((x) => x.trim())
      if (!name || !code) throw new Error(`BRANCHES entry "${s}" must look like "Name:CODE"`)
      return { name, code: code.toUpperCase() }
    })
    const hash = await bcrypt.hash(env.ADMIN_PASSWORD, 10)
    await tx(async (c) => {
      for (const b of branches) await c.query('INSERT INTO branches (id, code, name) VALUES ($1,$2,$3)', [uid(), b.code, b.name])
      const roleId = uid()
      await c.query(
        `INSERT INTO roles (id, name, description, permissions, is_system) VALUES ($1,'Administrator','Full access to everything',$2,1)`,
        [roleId, JSON.stringify(ALL_PERMISSIONS)])
      await c.query('INSERT INTO users (id, username, full_name, password_hash, role_id) VALUES ($1,$2,$3,$4,$5)',
        [uid(), env.ADMIN_USERNAME.trim().toLowerCase(), (env.ADMIN_NAME || env.ADMIN_USERNAME).trim(), hash, roleId])
    })
    console.log(`[seed] Created ${branches.length} branch(es) and administrator "${env.ADMIN_USERNAME}".`)
  }

  if (env.SEED_PRODUCTS_FILE) {
    const n = (await query('SELECT count(*) AS n FROM products')).rows[0].n
    if (n > 0) {
      // Products already exist: only fill gaps, never overwrite what the shop has changed.
      //  - picture: set when empty or when it still points at a bundled /products/* file (uploaded photos are kept)
      //  - price:   set only while the price is still 0 (i.e. nobody has priced the product yet)
      let pics = 0, prices = 0, shelf = 0
      for (const r of parseCSV(fs.readFileSync(env.SEED_PRODUCTS_FILE, 'utf8'))) {
        if (r.image) {
          const res = await query(
            `UPDATE products SET image = $1 WHERE code = $2 AND (image IS NULL OR (image LIKE '/products/%' AND image <> $1))`,
            [r.image, r.code])
          pics += res.affectedRows
        }
        // shelf life / alert window: only where nobody has set them yet
        if (Number(r.shelf_life_days) > 0) {
          const res = await query('UPDATE products SET shelf_life_days = $1 WHERE code = $2 AND shelf_life_days IS NULL', [Number(r.shelf_life_days), r.code])
          shelf += res.affectedRows
        }
        if (r.expiry_alert_days !== '' && r.expiry_alert_days != null) {
          await query('UPDATE products SET expiry_alert_days = $1 WHERE code = $2 AND expiry_alert_days IS NULL', [Number(r.expiry_alert_days), r.code])
        }
        if (Number(r.price) > 0) {
          const res = await query('UPDATE products SET price = $1 WHERE code = $2 AND price = 0', [Number(r.price), r.code])
          prices += res.affectedRows
        }
      }
      console.log(`[seed] Products already exist - kept as is (${pics} picture(s), ${prices} unset price(s), ${shelf} shelf life(s) filled).`)
    } else {
      const rows = parseCSV(fs.readFileSync(env.SEED_PRODUCTS_FILE, 'utf8'))
      await tx(async (c) => {
        const cats = new Map()
        for (const r of rows) {
          let categoryId = null
          if (r.category) {
            if (!cats.has(r.category)) {
              const id = uid()
              await c.query('INSERT INTO categories (id, name) VALUES ($1,$2)', [id, r.category])
              cats.set(r.category, id)
            }
            categoryId = cats.get(r.category)
          }
          await c.query(
            `INSERT INTO products (id, code, barcode, name, name_si, category_id, unit, price, cost, reorder_level, image, shelf_life_days, expiry_alert_days)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
            [uid(), r.code, r.barcode || null, r.name, r.name_si || null, categoryId, r.unit === 'pcs' ? 'pcs' : 'kg',
             Number(r.price) || 0, Number(r.cost) || 0, Number(r.reorder_level) || 0, r.image || null,
             Number(r.shelf_life_days) || null, r.expiry_alert_days === '' || r.expiry_alert_days == null ? null : Number(r.expiry_alert_days)])
        }
      })
      console.log(`[seed] Imported ${rows.length} products from ${env.SEED_PRODUCTS_FILE}.`)
    }
  }
} catch (e) {
  console.error('[seed] FAILED:', e.message)
  process.exitCode = 1
} finally {
  await getPool().end()
}
