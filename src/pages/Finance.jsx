import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../lib/api.js'
import { useSyncState } from '../lib/sync.js'
import { useAuth } from '../lib/auth.jsx'
import { money, fmtQty, addDays, dayStart, toInputDate } from '../lib/format.js'
import { PageHead, Banner } from '../components/ui.jsx'
import { TrendChart, RupeeSplit, HBars, COLORS } from '../components/charts.jsx'

const today = () => toInputDate(new Date())
const PRESETS = {
  'This month': () => [toInputDate(new Date(new Date().getFullYear(), new Date().getMonth(), 1)), today()],
  'Last 30 days': () => [toInputDate(addDays(new Date(), -29)), today()],
  'Last 90 days': () => [toInputDate(addDays(new Date(), -89)), today()],
  'This year': () => [toInputDate(new Date(new Date().getFullYear(), 0, 1)), today()],
}
const pct = (a, b) => (b > 0 ? `${((a / b) * 100).toFixed(1)}%` : '—')

function Kpi({ label, value, sub, tone }) {
  return (
    <div className="card pad stat">
      <small>{label}</small>
      <b className={tone === 'bad' ? 'text-bad' : ''}>{value}</b>
      {sub && <small className="muted">{sub}</small>}
    </div>
  )
}

export default function Finance() {
  const { user, branchId, can } = useAuth()
  const sync = useSyncState()
  const [preset, setPreset] = useState('This month')
  const [range, setRange] = useState(PRESETS['This month']())
  const [allBranches, setAll] = useState(!user.branchId)
  const [data, setData] = useState(null)
  const [err, setErr] = useState('')
  const [from, to] = range
  const scopeAll = allBranches && !user.branchId

  useEffect(() => {
    if (!sync.online || !branchId || from > to) return
    const days = (new Date(to) - new Date(from)) / 864e5 + 1
    const qs = new URLSearchParams({
      from: dayStart(`${from}T00:00:00`).toISOString(),
      to: addDays(dayStart(`${to}T00:00:00`), 1).toISOString(),
      fromDate: from, toDate: to, group: days > 62 ? 'month' : 'day',
    })
    if (!scopeAll) qs.set('branch', branchId)
    api.get(`finance/summary?${qs}`).then((d) => { setData(d); setErr('') }).catch((e) => setErr(e.message))
  }, [sync.online, from, to, scopeAll, branchId])

  const t = data?.totals
  return (
    <>
      <PageHead title="Finance" sub="Profit and loss, costs and trends">
        <div className="seg">
          {Object.keys(PRESETS).map((p) => (
            <button key={p} className={preset === p ? 'active' : ''} onClick={() => { setPreset(p); setRange(PRESETS[p]()) }}>{p}</button>
          ))}
        </div>
        <input type="date" value={from} max={to} onChange={(e) => { setPreset(''); setRange([e.target.value, to]) }} />
        <input type="date" value={to} min={from} onChange={(e) => { setPreset(''); setRange([from, e.target.value]) }} />
        {!user.branchId && <label className="check"><input type="checkbox" checked={allBranches} onChange={(e) => setAll(e.target.checked)} /> All branches</label>}
      </PageHead>
      {!sync.online && <Banner kind="warn">Finance analytics need an internet connection.</Banner>}
      {err && <Banner kind="bad">{err}</Banner>}
      {data && (
        <>
          {data.productsWithoutCost > 0 && (
            <Banner kind="warn">
              {data.productsWithoutCost} product(s) sold in this period have no cost price, so cost of goods is understated and profit overstated.
              {can('products.manage') && <> Set costs in <Link to="/products">Products</Link>.</>}
            </Banner>
          )}
          <div className="stats">
            <Kpi label="Revenue" value={money(t.revenue)} sub={`${t.orders} orders · discounts ${money(t.discount)}`} />
            <Kpi label="Gross profit" value={money(t.grossProfit)} sub={`${pct(t.grossProfit, t.revenue)} margin · after cost of goods ${money(t.cogs)}`} />
            <Kpi label="Operating expenses" value={money(t.expenses)} sub={`${pct(t.expenses, t.revenue)} of revenue${t.recurringExpenses > 0 ? ` · ${money(t.recurringExpenses)} recurring` : ''}`} />
            <Kpi label="Net profit" tone={t.netProfit < 0 ? 'bad' : ''} value={`${t.netProfit < 0 ? '▼ ' : '▲ '}${money(t.netProfit)}`} sub={`${pct(t.netProfit, t.revenue)} net margin`} />
          </div>

          <div className="card pad" style={{ marginBottom: 14 }}>
            <h3>Revenue, costs and profit over time</h3>
            <p className="muted sm">Net profit = revenue − cost of goods − expenses. All series share one axis (Rs).</p>
            <TrendChart series={data.series} />
          </div>

          <div className="dash-grid">
            <div className="card pad">
              <h3>Where each rupee of revenue goes</h3>
              <RupeeSplit totals={t} />
            </div>
            <div className="card pad">
              <h3>Expenses by category</h3>
              <HBars rows={data.expensesByCategory} sub={(r) => `${r.entries} entr${r.entries === 1 ? 'y' : 'ies'}`} />
            </div>
          </div>

          {data.recurring.items.length > 0 && (
            <div className="card pad" style={{ marginTop: 14 }}>
              <div className="row between wrap"><h3 style={{ margin: 0 }}>Monthly recurring costs</h3><b>{money(data.recurring.monthlyTotal)} <small className="muted">per month</small></b></div>
              <p className="muted sm">Fixed costs posted automatically every month at their current amount (rent, internet…). Change them under <Link to="/expenses">Expenses → Monthly recurring</Link>.</p>
              <div className="table-wrap"><table>
                <thead><tr><th>Cost</th><th>Category</th><th>Branch</th><th>Day</th><th className="r">Current amount</th><th>Next charge</th></tr></thead>
                <tbody>{data.recurring.items.map((r) => (
                  <tr key={r.id}><td>{r.description}</td><td><span className="pill">{r.category}</span></td><td>{r.branch_code || 'Shared'}</td><td>{r.day}</td><td className="r"><b>{money(r.amount)}</b></td><td>{r.next_due || '—'}</td></tr>
                ))}</tbody>
              </table></div>
            </div>
          )}

          <div className="dash-grid" style={{ marginTop: 14 }}>
            <div className="card pad">
              <h3>Most profitable products</h3>
              <p className="muted sm">Sales minus cost price, before order-level discounts.</p>
              <HBars rows={data.topProducts} valueKey="profit" color={COLORS.revenue}
                sub={(r) => `${fmtQty(r.qty, r.unit)} · ${pct(r.profit, r.revenue)} margin`} />
            </div>
            {data.byBranch.length > 0 && (
              <div className="card pad">
                <h3>Branch comparison</h3>
                <div className="table-wrap"><table>
                  <thead><tr><th>Branch</th><th className="r">Revenue</th><th className="r">Costs</th><th className="r">Net profit</th></tr></thead>
                  <tbody>{data.byBranch.map((b) => (
                    <tr key={b.name}><td>{b.name}</td><td className="r">{money(b.revenue)}</td><td className="r">{money(b.cogs + b.expenses)}</td>
                      <td className={`r ${b.profit < 0 ? 'text-bad' : ''}`}><b>{b.profit < 0 ? '▼ ' : ''}{money(b.profit)}</b></td></tr>
                  ))}</tbody>
                </table></div>
              </div>
            )}
          </div>
        </>
      )}
    </>
  )
}
