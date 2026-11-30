import { query, uid } from './db.js'

// Append-only activity log. Pass a transaction connection `c` so the log entry commits (or rolls back)
// together with the change it describes; pass null to log on its own.
//   e: { action, entity, entityId, branchId, summary, details, asUser }
export async function audit(c, user, e) {
  const who = e.asUser || user || {}
  const run = c ? c.query.bind(c) : query
  await run(
    `INSERT INTO audit_logs (id, user_id, user_name, branch_id, action, entity, entity_id, summary, details, ip)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [uid(), who.id || null, who.fullName || who.full_name || e.userName || null, e.branchId || null, e.action,
     e.entity || null, e.entityId ? String(e.entityId).slice(0, 64) : null, String(e.summary).slice(0, 500),
     e.details ? JSON.stringify(e.details) : null, (user && user.ip) || null],
  )
}

export const rs = (n) => 'Rs ' + Number(n || 0).toLocaleString('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

export function clientIp(req) {
  const f = req.headers['x-forwarded-for']
  return (f ? String(f).split(',')[0] : req.socket?.remoteAddress || '').trim().slice(0, 64) || null
}
