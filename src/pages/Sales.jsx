import { useEffect, useMemo, useState } from 'react'
import { api } from '../lib/api.js'
import { useSyncState } from '../lib/sync.js'
import { useAuth } from '../lib/auth.jsx'
import { money, fmtQty, fmtDateTime, addDays, dayStart, toInputDate } from '../lib/format.js'
import { duration, workedSeconds } from '../lib/shift.js'
import { PageHead, Banner } from '../components/ui.jsx'
import { BarChart, HBars, COLORS, METHOD_COLORS, METHOD_LABELS } from '../components/charts.jsx'
import { Detail, VarianceCell } from './Shifts.jsx'
import Icon from '../components/Icon.jsx'

const today = () => toInputDate(new Date())
const PRESETS = {
  Today: () => [today(), today()],
  'Last 7 days': () => [toInputDate(addDays(new Date(), -6)), today()],
  'Last 30 days': () => [toInputDate(addDays(new Date(), -29)), today()],
  'This month': () => [toInputDate(new Date(new Date().getFullYear(), new Date().getMonth(), 1)), today()],
  'This year': () => [toInputDate(new Date(new Date().getFullYear(), 0, 1)), today()],
}
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const hourLabel = (h) => `${h % 12 || 12}${h < 12 ? 'a' : 'p'}`
const dayLabel = (p) => (p.length === 7
  ? new Date(`${p}-01T00:00:00`).toLocaleDateString('en-GB', { month: 'short', year: '2-digit' })
  : new Date(`${p}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }))
const dayTitle = (p) => (p.length === 7
  ? new Date(`${p}-01T00:00:00`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })
  : new Date(`${p}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }))
const STACK = ['cash', 'card', 'qr'].map((k) => ({ k, label: METHOD_LABELS[k], color: METHOD_COLORS[k] }))

function Kpi({ label, value, sub }) {
  return <div className="card pad stat"><small>{label}</small><b>{value}</b>{sub && <small className="muted">{sub}</small>}</div>
}

function download(name, rows) {
  const text = rows.map((l) => l.map((v) => (/[",\n]/.test(String(v ?? '')) ? `"${String(v).replace(/"/g, '""')}"` : v ?? '')).join(',')).join('\n')
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' })); a.download = name; a.click()
}

export default function Sales() {
  const { user, branchId, can } = useAuth()
  const sync = useSyncState()
  const [tab, setTab] = useState('overview')
  const [preset, setPreset] = useState('Last 30 days')
  const [range, setRange] = useState(PRESETS['Last 30 days']())
  const [group, setGroup] = useState('auto')
  const [who, setWho] = useState('')
  const [method, setMethod] = useState('')
  const [q, setQ] = useState('')
  const [allBranches, setAll] = useState(!user.branchId)
  const [data, setData] = useState(null)
  const [err, setErr] = useState('')
  const [open, setOpen] = useState(null)
  const [from, to] = range
  const scopeAll = allBranches && !user.branchId
  const days = Math.max(1, Math.round((new Date(to) - new Date(from)) / 864e5) + 1)
  const grain = group === 'auto' ? (days > 92 ? 'month' : 'day') : group

  useEffect(() => {
    if (!sync.online || !branchId || from > to) return
    const p = new URLSearchParams({
      from: dayStart(`${from}T00:00:00`).toISOString(), to: addDays(dayStart(`${to}T00:00:00`), 1).toISOString(), group: grain,
    })
    if (!scopeAll) p.set('branch', branchId)
    if (who) p.set('user', who)
    if (method) p.set('method', method)
    if (q.trim()) p.set('q', q.trim())
    const t = setTimeout(() => api.get(`sales/analytics?${p}`).then((d) => { setData(d); setErr('') }).catch((e) => setErr(e.message)), q ? 300 : 0)
    return () => clearTimeout(t)
  }, [sync.online, branchId, from, to, grain, scopeAll, who, method, q])

  const t = data?.totals
  const series = useMemo(() => (data?.series || []).map((s) => ({
    key: s.period, label: dayLabel(s.period), title: dayTitle(s.period), value: Number(s.net),
    parts: { cash: Number(s.cash), card: Number(s.card), qr: Number(s.qr) },
    extra: [['Orders', String(s.orders)], ['Refunds', money(s.refunds)]],
  })), [data])
  const hours = useMemo(() => {
    const map = new Map((data?.byHour || []).map((h) => [Number(h.hour), h]))
    const hs = [...map.keys()]
    if (!hs.length) return []
    const lo = Math.min(...hs, 8), hi = Math.max(...hs, 18)
    return Array.from({ length: hi - lo + 1 }, (_, i) => lo + i).map((h) => ({
      key: h, label: hourLabel(h), title: `${hourLabel(h)} - ${hourLabel((h + 1) % 24)}`, value: Number(map.get(h)?.net || 0), extra: [['Orders', String(map.get(h)?.orders || 0)]],
    }))
  }, [data])
  const weekdays = useMemo(() => {
    const map = new Map((data?.byWeekday || []).map((h) => [Number(h.dow), h]))
    return WEEKDAYS.map((d, i) => ({ key: d, label: d, value: Number(map.get(i + 1)?.net || 0), extra: [['Orders', String(map.get(i + 1)?.orders || 0)]] }))
  }, [data])
  const shiftBars = useMemo(() => (data?.shifts || []).slice().reverse().map((s) => ({
    key: s.id, label: `${new Date(s.opened_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`, title: `${s.user_name} · ${fmtDateTime(s.opened_at)}`,
    value: s.totals.net, parts: { cash: s.totals.byMethod.cash.net, card: s.totals.byMethod.card.net, qr: s.totals.byMethod.qr.net },
    extra: [['Orders', String(s.totals.orders)]],
  })), [data])

  const avg = t && t.orders > 0 ? Number(t.net) / t.orders : 0
  const filtered = !!(q.trim() || method || who)

  return (
    <>
      <PageHead title="Sales" sub="Daily, monthly and shift-wise sales - filter by cashier, payment type or search a receipt / product">
        <div className="seg">
          {Object.keys(PRESETS).map((p) => <button key={p} className={preset === p ? 'active' : ''} onClick={() => { setPreset(p); setRange(PRESETS[p]()) }}>{p}</button>)}
        </div>
        <input type="date" value={from} max={to} onChange={(e) => { setPreset(''); setRange([e.target.value, to]) }} />
        <input type="date" value={to} min={from} onChange={(e) => { setPreset(''); setRange([from, e.target.value]) }} />
        <div className="seg">
          {[['auto', 'Auto'], ['day', 'Daily'], ['month', 'Monthly']].map(([k, l]) => <button key={k} className={group === k ? 'active' : ''} onClick={() => setGroup(k)}>{l}</button>)}
        </div>
      </PageHead>
      <div className="filters">
        <div className="searchbar sm"><Icon name="search" size={16} /><input className="search" placeholder="Search receipt no. or product…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <select value={who} onChange={(e) => setWho(e.target.value)}><option value="">All cashiers</option>{(data?.cashiers || []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        <select value={method} onChange={(e) => setMethod(e.target.value)}><option value="">All payment types</option><option value="cash">Cash</option><option value="card">Card</option><option value="qr">QR / wallet</option></select>
        {!user.branchId && <label className="check"><input type="checkbox" checked={allBranches} onChange={(e) => setAll(e.target.checked)} /> All branches</label>}
        {filtered && <button className="btn sm ghost" onClick={() => { setQ(''); setMethod(''); setWho('') }}>Clear filters</button>}
      </div>

      {!sync.online && <Banner kind="warn">Sales analytics need an internet connection.</Banner>}
      {err && <Banner kind="bad">{err}</Banner>}

      <div className="tabs" style={{ marginBottom: 14 }}>
        {[['overview', 'Overview'], ['shifts', `Shift-wise${data ? ` (${data.shifts.length})` : ''}`], ['orders', 'Transactions']].map(([k, l]) => (
          <button key={k} className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>{l}</button>
        ))}
      </div>

      {data && tab === 'overview' && (
        <>
          <div className="stats">
            <Kpi label="Net sales" value={money(t.net)} sub={`gross ${money(t.gross)} · refunds ${money(t.refunds)}`} />
            <Kpi label="Orders" value={t.orders} sub={`${(t.orders / days).toFixed(1)} per day`} />
            <Kpi label="Average order" value={money(avg)} sub="net per order" />
            <Kpi label="Discounts given" value={money(t.discount)} sub={t.subtotal > 0 ? `${((t.discount / t.subtotal) * 100).toFixed(1)}% of sales` : ''} />
          </div>
          <div className="card pad" style={{ marginBottom: 14 }}>
            <h3>{grain === 'month' ? 'Monthly' : 'Daily'} sales by payment type</h3>
            <p className="muted sm">Net of refunds, by the date of the sale. Hover a column for the breakdown.</p>
            <BarChart rows={series} stack={STACK} name="Net sales" />
          </div>
          <div className="dash-grid">
            <div className="card pad"><h3>Busiest hours</h3><p className="muted sm">Net sales by hour of the day (Sri Lanka time).</p><BarChart rows={hours} height={220} name="Net sales" color={COLORS.expenses} every={1} /></div>
            <div className="card pad"><h3>Day of the week</h3><p className="muted sm">Which weekdays sell best in this period.</p><BarChart rows={weekdays} height={220} name="Net sales" color={COLORS.cogs} every={1} /></div>
          </div>
          <div className="dash-grid" style={{ marginTop: 14 }}>
            <div className="card pad"><h3>Best-selling products</h3><HBars rows={data.topProducts.map((p) => ({ ...p, revenue: Number(p.revenue) }))} valueKey="revenue" color={COLORS.revenue} sub={(r) => fmtQty(r.qty, r.unit)} /></div>
            <div className="card pad">
              <h3>By cashier</h3>
              <HBars rows={data.byCashier.map((c) => ({ ...c, net: Number(c.net) }))} valueKey="net" color={COLORS.revenue} sub={(r) => `${r.orders} orders`} />
              {data.byBranch.length > 1 && <><h3 style={{ marginTop: 18 }}>By branch</h3><HBars rows={data.byBranch.map((c) => ({ ...c, net: Number(c.net) }))} valueKey="net" color={COLORS.expenses} sub={(r) => `${r.orders} orders`} /></>}
            </div>
          </div>
        </>
      )}

      {data && tab === 'shifts' && (
        <>
          <div className="card pad" style={{ marginBottom: 14 }}>
            <h3>Sales per shift</h3>
            <p className="muted sm">One column per shift that opened in this period{filtered ? ' (shifts ignore the search and payment filters)' : ''}.</p>
            <BarChart rows={shiftBars} stack={STACK} name="Net sales" />
          </div>
          <div className="card table-wrap">
            <table>
              <thead><tr><th>Cashier</th><th>Opened</th><th>Worked</th><th className="r">Orders</th><th className="r">Cash</th><th className="r">Card</th><th className="r">QR</th><th className="r">Net sales</th><th>Drawer</th><th /></tr></thead>
              <tbody>
                {data.shifts.map((s) => (
                  <tr key={s.id}>
                    <td><b>{s.user_name}</b><br /><small className="muted">{s.branch_code} · {s.status === 'closed' ? 'closed' : 'open'}</small></td>
                    <td>{fmtDateTime(s.opened_at)}</td>
                    <td>{duration(workedSeconds(s))}</td>
                    <td className="r">{s.totals.orders}</td>
                    <td className="r">{money(s.totals.byMethod.cash.net)}</td>
                    <td className="r">{money(s.totals.byMethod.card.net)}</td>
                    <td className="r">{money(s.totals.byMethod.qr.net)}</td>
                    <td className="r"><b>{money(s.totals.net)}</b></td>
                    <td><VarianceCell v={s.variance} /></td>
                    <td className="r">{can('shifts.view') && <button className="btn sm" onClick={() => setOpen(s.id)}>View</button>}</td>
                  </tr>
                ))}
                {!data.shifts.length && <tr><td colSpan={10} className="center muted">No shifts in this period</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}

      {data && tab === 'orders' && (
        <div className="card table-wrap">
          <div className="row between pad" style={{ paddingBottom: 0 }}>
            <small className="muted">{data.orders.length === 200 ? 'Showing the latest 200 matching orders' : `${data.orders.length} matching orders`}</small>
            <button className="btn sm" disabled={!data.orders.length} onClick={() => download(`sales-${from}-to-${to}.csv`, [
              ['Receipt', 'Time', 'Branch', 'Cashier', 'Payment', 'Items', 'Total', 'Refunded', 'Net'],
              ...data.orders.map((o) => [o.receipt_no, o.created_at, o.branch_code, o.cashier, o.payment_method, o.item_count, o.total, o.returned_total, o.total - o.returned_total])])}><Icon name="download" size={14} /> CSV</button>
          </div>
          <table>
            <thead><tr><th>Receipt</th><th>Time</th><th>Cashier</th><th>Payment</th><th className="r">Items</th><th className="r">Total</th><th className="r">Refunded</th><th className="r">Net</th></tr></thead>
            <tbody>
              {data.orders.map((o) => (
                <tr key={o.id}>
                  <td>{o.receipt_no}</td><td>{fmtDateTime(o.created_at)}</td><td>{o.cashier}</td><td className="cap">{o.payment_method}</td>
                  <td className="r">{o.item_count}</td><td className="r">{money(o.total)}</td>
                  <td className="r">{o.returned_total > 0 ? <span className="text-bad">{money(o.returned_total)}</span> : '—'}</td>
                  <td className="r"><b>{money(o.total - o.returned_total)}</b></td>
                </tr>
              ))}
              {!data.orders.length && <tr><td colSpan={8} className="center muted">No orders match</td></tr>}
            </tbody>
          </table>
        </div>
      )}
      {open && <Detail id={open} onClose={() => setOpen(null)} canManage={false} onChanged={() => {}} />}
    </>
  )
}
