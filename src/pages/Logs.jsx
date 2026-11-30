import { Fragment, useCallback, useEffect, useState } from 'react'
import { api } from '../lib/api.js'
import { useSyncState } from '../lib/sync.js'
import { useAuth } from '../lib/auth.jsx'
import { fmtDateTime, toInputDate, addDays } from '../lib/format.js'
import { PageHead, Banner } from '../components/ui.jsx'
import Icon from '../components/Icon.jsx'

const TYPES = [
  ['', 'All activity'], ['order', 'Orders & billing'], ['stock', 'Stock & expiry'], ['product', 'Products'], ['category', 'Categories'],
  ['auth', 'Sign-ins'], ['user', 'Users'], ['role', 'Access / roles'], ['branch', 'Branches'], ['finance', 'Finance'],
  ['shift', 'Shifts & cash drawer'], ['barcode', 'Barcode printing'], ['receipt', 'Receipt printing'], ['system', 'System'],
]

const tone = (a) => (/failed|void|delete|writeoff/.test(a) ? 'bad' : /return|amend|adjust|hold|resume|update|pause|drawer|cash_out/.test(a) ? 'warn' : /login|logout/.test(a) ? '' : 'ok')
const label = (a) => a.replace('.', ' · ').replace(/_/g, ' ')

function csvCell(v) {
  const s = v == null ? '' : String(v)
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export default function Logs() {
  const { user, branches } = useAuth()
  const sync = useSyncState()
  const today = toInputDate(new Date())
  const [from, setFrom] = useState(today)
  const [to, setTo] = useState(today)
  const [who, setWho] = useState('')
  const [type, setType] = useState('')
  const [q, setQ] = useState('')
  const [branch, setBranch] = useState('')
  const [users, setUsers] = useState([])
  const [rows, setRows] = useState([])
  const [next, setNext] = useState(null)
  const [open, setOpen] = useState(null)
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState('')

  const qs = useCallback((before) => {
    const p = new URLSearchParams({
      from: new Date(`${from}T00:00:00`).toISOString(), to: addDays(new Date(`${to}T00:00:00`), 1).toISOString(), limit: '100',
    })
    if (who) p.set('user', who)
    if (type) p.set('group', type)
    if (q.trim()) p.set('q', q.trim())
    if (branch) p.set('branch', branch)
    if (before) p.set('before', before)
    return p
  }, [from, to, who, type, q, branch])

  const load = useCallback(async (more) => {
    if (!sync.online) return
    setLoading(true)
    try {
      const r = await api.get(`logs?${qs(more ? next : null)}`)
      setRows(more ? (prev) => [...prev, ...r.rows] : r.rows)
      setNext(r.next)
      setErr('')
    } catch (e) { setErr(e.message) } finally { setLoading(false) }
  }, [sync.online, qs, next])

  useEffect(() => { if (sync.online) api.get('logs/users').then(setUsers).catch(() => {}) }, [sync.online])
  useEffect(() => {
    const t = setTimeout(() => load(false), q ? 350 : 0) // wait while typing in the search box
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sync.online, from, to, who, type, q, branch])

  function download() {
    const head = ['Time', 'User', 'Action', 'Summary', 'Branch', 'IP']
    const lines = rows.map((r) => [new Date(r.created_at).toISOString(), r.user_name, r.action, r.summary, r.branch_code, r.ip].map(csvCell).join(','))
    const blob = new Blob([[head.join(','), ...lines].join('\n')], { type: 'text/csv' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `activity-log-${from}-to-${to}.csv`
    a.click()
    URL.revokeObjectURL(a.href)
  }

  return (
    <>
      <PageHead title="Activity log" sub="Who did what, and when. Entries cannot be edited or deleted.">
        <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
        <input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
        <select value={type} onChange={(e) => setType(e.target.value)}>{TYPES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        <select value={who} onChange={(e) => setWho(e.target.value)}><option value="">All users</option>{users.map((u) => <option key={u.id} value={u.id}>{u.full_name}</option>)}</select>
        {!user.branchId && branches.length > 1 && (
          <select value={branch} onChange={(e) => setBranch(e.target.value)}><option value="">All branches</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
        )}
        <input placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="btn" onClick={() => load(false)} disabled={loading || !sync.online}><Icon name="refresh" size={15} /> Refresh</button>
        <button className="btn" onClick={download} disabled={!rows.length}><Icon name="download" size={15} /> CSV</button>
      </PageHead>
      {!sync.online && <Banner kind="warn">The activity log needs an internet connection. Actions you take offline are recorded when they sync.</Banner>}
      {err && <Banner kind="bad">{err}</Banner>}

      <div className="card table-wrap">
        <table>
          <thead><tr><th>Time</th><th>User</th><th>Type</th><th>Activity</th><th>Branch</th><th /></tr></thead>
          <tbody>
            {rows.map((r) => (
              <Fragment key={r.id}>
                <tr className="clickable-row" onClick={() => setOpen(open === r.id ? null : r.id)}>
                  <td className="nowrap">{fmtDateTime(r.created_at)}</td>
                  <td>{r.user_name || <span className="muted">—</span>}</td>
                  <td><span className={`pill ${tone(r.action)}`}>{label(r.action)}</span></td>
                  <td>{r.summary}</td>
                  <td>{r.branch_code || '—'}</td>
                  <td className="r muted">{open === r.id ? '▲' : '▼'}</td>
                </tr>
                {open === r.id && (
                  <tr className="detail-row">
                    <td colSpan="6">
                      <div className="log-detail">
                        <div><small className="muted">When</small><div>{new Date(r.created_at).toLocaleString('en-GB', { dateStyle: 'full', timeStyle: 'medium' })}</div></div>
                        {r.ip && <div><small className="muted">IP address</small><div>{r.ip}</div></div>}
                        {r.entity && <div><small className="muted">Record</small><div>{r.entity}{r.entity_id ? ` · ${r.entity_id}` : ''}</div></div>}
                        {r.details && (
                          <div className="grow"><small className="muted">Details</small>
                            <pre>{JSON.stringify(r.details, null, 2)}</pre>
                          </div>
                        )}
                      </div>
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
            {!rows.length && <tr><td colSpan="6" className="empty">{loading ? 'Loading…' : 'No activity in this range'}</td></tr>}
          </tbody>
        </table>
      </div>
      {next && <div className="center" style={{ marginTop: 14 }}><button className="btn" disabled={loading} onClick={() => load(true)}>{loading ? 'Loading…' : 'Load more'}</button></div>}
    </>
  )
}
