import { useCallback, useEffect, useState } from 'react'
import { api } from '../lib/api.js'
import { useSyncState } from '../lib/sync.js'
import { useAuth } from '../lib/auth.jsx'
import { money, fmtDateTime, addDays, dayStart, toInputDate } from '../lib/format.js'
import { duration, workedSeconds } from '../lib/shift.js'
import { PageHead, Banner, Modal, Field } from '../components/ui.jsx'
import { ShiftReport } from '../components/ShiftPanel.jsx'
import Icon from '../components/Icon.jsx'

const today = () => toInputDate(new Date())
const PRESETS = {
  Today: () => [today(), today()],
  'Last 7 days': () => [toInputDate(addDays(new Date(), -6)), today()],
  'This month': () => [toInputDate(new Date(new Date().getFullYear(), new Date().getMonth(), 1)), today()],
  'Last 90 days': () => [toInputDate(addDays(new Date(), -89)), today()],
}
const EVENT = {
  open: 'Shift opened', pause: 'Break started', resume: 'Back from break', close: 'Shift closed',
  cash_in: 'Cash in', cash_out: 'Cash out', drawer_open: 'Drawer opened (no sale)',
}
const statusPill = (s) => <span className={`pill ${s === 'open' ? 'ok' : s === 'paused' ? 'warn' : ''}`}>{s === 'open' ? 'Running' : s === 'paused' ? 'On break' : 'Closed'}</span>
export const VarianceCell = ({ v }) => v == null ? <span className="muted">—</span>
  : <b className={Number(v) === 0 ? 'text-ok' : Number(v) < 0 ? 'text-bad' : ''}>{Number(v) === 0 ? 'Balanced' : `${Number(v) > 0 ? '+' : '−'}${money(Math.abs(v))}`}</b>

export function Detail({ id, onClose, canManage, onChanged }) {
  const [d, setD] = useState(null)
  const [report, setReport] = useState(false)
  const [closing, setClosing] = useState(false)
  const [counted, setCounted] = useState('')
  const [err, setErr] = useState('')
  const load = useCallback(() => api.get(`shifts/${id}`).then(setD).catch((e) => setErr(e.message)), [id])
  useEffect(() => { load() }, [load])
  if (report && d) return <ShiftReport shift={d} onClose={() => setReport(false)} />
  const t = d?.totals
  async function forceClose() {
    try {
      await api.post(`shifts/${id}/close`, { counted: Number(counted), note: 'Closed by a manager' })
      setClosing(false); await load(); onChanged()
    } catch (e) { setErr(e.message) }
  }
  return (
    <Modal title="Shift details" onClose={onClose} wide>
      {err && <Banner kind="bad">{err}</Banner>}
      {!d && !err && <div className="empty">Loading…</div>}
      {d && (
        <>
          <div className="row between wrap" style={{ marginBottom: 12 }}>
            <div><b>{d.user_name}</b> · {d.branch_name}<br /><small className="muted">{fmtDateTime(d.opened_at)}{d.closed_at ? ` → ${fmtDateTime(d.closed_at)}` : ''} · worked {duration(workedSeconds(d))}{d.paused_total > 0 ? ` · paused ${duration(d.paused_total)}` : ''}</small></div>
            {statusPill(d.status)}
          </div>
          <div className="shift-grid">
            <div><small>Orders</small><b>{t.orders}</b></div>
            <div><small>Net sales</small><b>{money(t.net)}</b><small className="muted">gross {money(t.gross)} · refunds {money(t.refunds)}</small></div>
            <div><small>Cash / Card / QR</small><b className="sm">{money(t.byMethod.cash.net)}</b><small className="muted">{money(t.byMethod.card.net)} · {money(t.byMethod.qr.net)}</small></div>
            <div><small>Drawer</small><b>{money(d.counted_cash ?? t.expectedCash)}</b><small className="muted">{d.counted_cash != null ? <>expected {money(d.expected_cash)} · <VarianceCell v={d.variance} /></> : 'expected now'}</small></div>
          </div>
          <div className="dash-grid" style={{ marginTop: 14 }}>
            <div>
              <h4>Timeline</h4>
              <ul className="timeline">
                {d.events.map((e) => (
                  <li key={e.id}>
                    <i className={`tl-dot ${e.type === 'close' || e.type === 'cash_out' ? 'bad' : e.type === 'pause' || e.type === 'drawer_open' ? '' : 'ok'}`} />
                    <div className="grow"><b>{EVENT[e.type] || e.type}</b>
                    {e.amount != null && e.type !== 'resume' && <span> · {money(e.amount)}</span>}
                    {e.type === 'resume' && <span> · break {duration(e.amount)}</span>}
                    {e.reason && <span className="muted"> · {e.reason}</span>}
                    <small className="muted" style={{ display: 'block' }}>{fmtDateTime(e.created_at)} · {e.user_name}</small></div>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <h4>Orders in this shift ({d.orders.length})</h4>
              <div className="table-scroll">
                <table>
                  <thead><tr><th>Receipt</th><th>Time</th><th>Method</th><th className="r">Total</th></tr></thead>
                  <tbody>
                    {d.orders.map((o) => (
                      <tr key={o.id}><td>{o.receipt_no}{o.status === 'void' && <span className="pill bad" style={{ marginLeft: 6 }}>void</span>}</td>
                        <td>{new Date(o.created_at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</td>
                        <td className="cap">{o.payment_method}</td><td className="r">{money(o.total - o.returned_total)}</td></tr>
                    ))}
                    {!d.orders.length && <tr><td colSpan={4} className="center muted">No sales yet</td></tr>}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
          {closing && (
            <div className="card pad" style={{ marginTop: 12 }}>
              <Field label={`Cash counted (expected ${money(t.expectedCash)})`}><input type="number" min="0" step="0.01" autoFocus value={counted} onChange={(e) => setCounted(e.target.value)} /></Field>
              <div className="row gap end"><button className="btn" onClick={() => setClosing(false)}>Cancel</button><button className="btn danger" disabled={counted === ''} onClick={forceClose}>Close this shift</button></div>
            </div>
          )}
          <div className="row gap end" style={{ marginTop: 14 }}>
            {canManage && d.status !== 'closed' && !closing && <button className="btn danger" onClick={() => setClosing(true)}>Close on behalf of cashier</button>}
            <button className="btn primary" onClick={() => setReport(true)}><Icon name="print" size={16} /> Report / print</button>
          </div>
        </>
      )}
    </Modal>
  )
}

export default function Shifts() {
  const { user, branchId, can } = useAuth()
  const sync = useSyncState()
  const [preset, setPreset] = useState('Last 7 days')
  const [range, setRange] = useState(PRESETS['Last 7 days']())
  const [status, setStatus] = useState('')
  const [who, setWho] = useState('')
  const [q, setQ] = useState('')
  const [allBranches, setAll] = useState(false)
  const [rows, setRows] = useState([])
  const [err, setErr] = useState('')
  const [open, setOpen] = useState(null)
  const [from, to] = range
  const viewAll = can('shifts.view')
  const scopeAll = allBranches && !user.branchId

  const load = useCallback(() => {
    if (!sync.online || !branchId || from > to) return
    const p = new URLSearchParams({ from: dayStart(`${from}T00:00:00`).toISOString(), to: addDays(dayStart(`${to}T00:00:00`), 1).toISOString() })
    if (!scopeAll) p.set('branch', branchId)
    if (status) p.set('status', status)
    if (who) p.set('user', who)
    if (q.trim()) p.set('q', q.trim())
    api.get(`shifts?${p}`).then((r) => { setRows(r); setErr('') }).catch((e) => setErr(e.message))
  }, [sync.online, branchId, from, to, scopeAll, status, who, q])
  useEffect(() => { const t = setTimeout(load, q ? 250 : 0); return () => clearTimeout(t) }, [load, q])

  const cashiers = [...new Map(rows.map((r) => [r.user_id, r.user_name])).entries()]
  const closed = rows.filter((r) => r.status === 'closed')
  const net = rows.reduce((s, r) => s + r.totals.net, 0)
  const varSum = closed.reduce((s, r) => s + Number(r.variance || 0), 0)
  const short = closed.filter((r) => Number(r.variance) < 0).length

  function csv() {
    const head = ['Cashier', 'Branch', 'Opened', 'Closed', 'Status', 'Worked (min)', 'Paused (min)', 'Orders', 'Net sales', 'Cash', 'Card', 'QR', 'Opening float', 'Cash in', 'Cash out', 'Expected cash', 'Counted', 'Variance']
    const lines = rows.map((r) => [r.user_name, r.branch_code, r.opened_at, r.closed_at || '', r.status, Math.round(workedSeconds(r) / 60), Math.round(r.paused_total / 60),
      r.totals.orders, r.totals.net, r.totals.byMethod.cash.net, r.totals.byMethod.card.net, r.totals.byMethod.qr.net, r.totals.openingFloat, r.totals.cashIn, r.totals.cashOut,
      r.expected_cash ?? r.totals.expectedCash, r.counted_cash ?? '', r.variance ?? ''])
    const text = [head, ...lines].map((l) => l.map((v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v)).join(',')).join('\n')
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' })); a.download = `shifts-${from}-to-${to}.csv`; a.click()
  }

  return (
    <>
      <PageHead title="Shifts" sub="Who worked when, what they sold, and whether the drawer balanced">
        <div className="seg">
          {Object.keys(PRESETS).map((p) => <button key={p} className={preset === p ? 'active' : ''} onClick={() => { setPreset(p); setRange(PRESETS[p]()) }}>{p}</button>)}
        </div>
        <input type="date" value={from} max={to} onChange={(e) => { setPreset(''); setRange([e.target.value, to]) }} />
        <input type="date" value={to} min={from} onChange={(e) => { setPreset(''); setRange([from, e.target.value]) }} />
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">Any status</option><option value="open">Running</option><option value="paused">On break</option><option value="closed">Closed</option>
        </select>
        {viewAll && <select value={who} onChange={(e) => setWho(e.target.value)}><option value="">All cashiers</option>{cashiers.map(([id, n]) => <option key={id} value={id}>{n}</option>)}</select>}
        {viewAll && <input type="search" placeholder="Search cashier…" value={q} onChange={(e) => setQ(e.target.value)} />}
        {!user.branchId && <label className="check"><input type="checkbox" checked={allBranches} onChange={(e) => setAll(e.target.checked)} /> All branches</label>}
        <button className="btn" onClick={csv} disabled={!rows.length}><Icon name="download" size={16} /> CSV</button>
      </PageHead>
      {!sync.online && <Banner kind="warn">Shift history needs an internet connection. Opening, pausing and closing your own shift still works offline from the shift button at the top.</Banner>}
      {err && <Banner kind="bad">{err}</Banner>}

      <div className="stats">
        <div className="card pad stat"><small>Shifts</small><b>{rows.length}</b><small className="muted">{rows.length - closed.length} still open</small></div>
        <div className="card pad stat"><small>Net sales</small><b>{money(net)}</b><small className="muted">across these shifts</small></div>
        <div className="card pad stat"><small>Drawer difference</small><b className={varSum < 0 ? 'text-bad' : ''}>{varSum === 0 ? 'Balanced' : `${varSum > 0 ? '+' : '−'}${money(Math.abs(varSum))}`}</b><small className="muted">{short} short shift{short === 1 ? '' : 's'}</small></div>
      </div>

      <div className="card table-wrap">
        <table>
          <thead><tr><th>Cashier</th><th>Opened</th><th>Status</th><th>Worked</th><th className="r">Orders</th><th className="r">Net sales</th><th className="r">Cash expected</th><th className="r">Counted</th><th>Difference</th><th /></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td><b>{r.user_name}</b><br /><small className="muted">{r.branch_code}</small></td>
                <td>{fmtDateTime(r.opened_at)}</td>
                <td>{statusPill(r.status)}</td>
                <td>{duration(workedSeconds(r))}{r.paused_total > 60 && <small className="muted"><br />break {duration(r.paused_total)}</small>}</td>
                <td className="r">{r.totals.orders}</td>
                <td className="r">{money(r.totals.net)}</td>
                <td className="r">{money(r.expected_cash ?? r.totals.expectedCash)}</td>
                <td className="r">{r.counted_cash != null ? money(r.counted_cash) : '—'}</td>
                <td><VarianceCell v={r.variance} /></td>
                <td className="r"><button className="btn sm" onClick={() => setOpen(r.id)}>View</button></td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={10} className="center muted">{sync.online ? 'No shifts in this period' : 'Offline'}</td></tr>}
          </tbody>
        </table>
      </div>
      {open && <Detail id={open} onClose={() => setOpen(null)} canManage={can('shifts.manage')} onChanged={load} />}
    </>
  )
}
