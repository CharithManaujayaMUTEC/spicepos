import { ensureSchema, getPool } from '../api/_lib/db.js'

if (!process.env.DATABASE_URL) {
  console.log('[migrate] DATABASE_URL not set - skipping.')
  process.exit(0)
}
try {
  await ensureSchema()
  console.log('[migrate] Database schema is up to date.')
} catch (e) {
  console.error('[migrate] FAILED:', e.message)
  process.exitCode = 1
} finally {
  await getPool().end()
}
