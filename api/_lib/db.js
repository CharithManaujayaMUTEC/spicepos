import mysql from 'mysql2/promise'
import { randomUUID } from 'node:crypto'
import { SCHEMA_STATEMENTS, COLUMN_MIGRATIONS } from './schema.js'

export const uid = () => randomUUID()

let pool
export function getPool() {
  if (!pool) {
    const raw = process.env.DATABASE_URL
    if (!raw) throw new Error('DATABASE_URL is not set')
    const u = new URL(raw)
    const local = /^(localhost|127\.0\.0\.1)$/.test(u.hostname)
    pool = mysql.createPool({
      host: u.hostname,
      port: Number(u.port) || 3306,
      user: decodeURIComponent(u.username),
      password: decodeURIComponent(u.password),
      database: u.pathname.slice(1),
      // Hosted databases use TLS. Provide the provider's CA certificate in DB_SSL_CA (PEM text) to verify it;
      // DB_SSL_INSECURE=true skips certificate verification (encrypted, but not authenticated).
      ssl: local ? undefined
        : process.env.DB_SSL_CA ? { ca: process.env.DB_SSL_CA.replace(/\\n/g, '\n') }
        : { rejectUnauthorized: process.env.DB_SSL_INSECURE !== 'true' },
      connectionLimit: 3, // serverless: keep small
      decimalNumbers: true, // DECIMAL -> number
      timezone: 'Z', // all timestamps are UTC
      charset: 'utf8mb4',
    })
    pool.pool.on('connection', (c) => c.query("SET time_zone = '+00:00'"))
  }
  return pool
}

// Accepts $1-style placeholders (reused/out-of-order allowed) and strips Postgres-style ::casts,
// so queries read the same as the SQL we reason about. Always returns { rows, affectedRows }.
function prep(sql, params = []) {
  const values = []
  const text = sql
    .replace(/::\w+(\[\])?/g, '')
    .replace(/\$(\d+)/g, (_, n) => (values.push(params[n - 1]), '?'))
  return [text, values]
}
async function run(conn, sql, params) {
  const [text, values] = prep(sql, params)
  const [res] = await conn.query(text, values)
  return Array.isArray(res) ? { rows: res, affectedRows: res.length } : { rows: [], affectedRows: res.affectedRows }
}

export const query = (sql, params) => run(getPool(), sql, params)

export async function tx(fn) {
  const conn = await getPool().getConnection()
  const c = { query: (sql, params) => run(conn, sql, params) }
  try {
    await conn.beginTransaction()
    const out = await fn(c)
    await conn.commit()
    return out
  } catch (e) {
    await conn.rollback().catch(() => {})
    throw e
  } finally {
    conn.release()
  }
}

// Same-connection advisory lock (used to make first-run setup race-free).
export async function withLock(name, fn) {
  const conn = await getPool().getConnection()
  try {
    await conn.query('SELECT GET_LOCK(?, 10)', [name])
    return await fn()
  } finally {
    await conn.query('SELECT RELEASE_LOCK(?)', [name]).catch(() => {})
    conn.release()
  }
}

export const isDup = (e) => e?.code === 'ER_DUP_ENTRY'
// Errors caused by bad data (constraints) rather than a broken connection.
const PERMANENT = new Set([
  'ER_DUP_ENTRY', 'ER_NO_REFERENCED_ROW_2', 'ER_ROW_IS_REFERENCED_2', 'ER_BAD_NULL_ERROR',
  'ER_CHECK_CONSTRAINT_VIOLATED', 'ER_DATA_TOO_LONG', 'ER_TRUNCATED_WRONG_VALUE', 'ER_WARN_DATA_OUT_OF_RANGE',
])
export const isConstraintError = (e) => PERMANENT.has(e?.code)

let schemaReady
export function ensureSchema() {
  if (!schemaReady) {
    schemaReady = (async () => {
      for (const stmt of SCHEMA_STATEMENTS) await query(stmt)
      for (const [table, column, ddl] of COLUMN_MIGRATIONS) {
        const r = await query(
          `SELECT 1 FROM information_schema.columns
            WHERE table_schema = DATABASE() AND table_name = $1 AND column_name = $2`, [table, column])
        if (!r.rows.length) for (const s of ddl.split(';;')) await query(s) // ';;' separates steps (TiDB cannot add a column and an index on it in one ALTER)
      }
    })().catch((e) => {
      schemaReady = null
      throw e
    })
  }
  return schemaReady
}
