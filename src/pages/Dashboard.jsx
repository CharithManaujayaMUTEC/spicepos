import { useEffect, useState } from 'react'
import { api } from '../lib/api.js'
import { useSyncState } from '../lib/sync.js'
import { useAuth } from '../lib/auth.jsx'
import { money, fmtQty, dayStart, addDays } from '../lib/format.js'
import { PageHead, Banner } from '../components/ui.jsx'

const RANGES = [['Today', 0], ['7 days', 6], ['30 days', 29]]

export default function Dashboard() {
  const { branchId, user, can } = useAuth()
  const sync = useSyncState()
  const [days, setDays] = useState(6)
  const [allBranches, setAll] = useState(false)
  const [data, setData] = useState(null)
  const [err, setErr] = useState('')
  const scopeAll = allBranches && !user.branchId

  useEffect(() => {
    if (!sync.online || !branchId) return
    const qs = new URLSearchParams({ from: addDays(dayStart(), -days).toISOString(), to: addDays(dayStart(), 1).toISOString() })
    if (!scopeAll) qs.set('branch', branchId)
    api.get(`reports/summary?${qs}`).then((d) => { setData(d); setErr('') }).catch((e) => setErr(e.message))
  }, [sync.online, days, scopeAll, branchId])

  const max = Math.max(1, ...(data?.byDay || []).map((d) => Number(d.revenue)))
  const t = data?.totals

  return (
    <>
      <PageHead title="Dashboard" sub="Sales overview">
        <div className="seg">{RANGES.map(([l, d]) => <button key={l} className={days === d ? 'active' : ''} onClick={() => setDays(d)}>{l}</button>)}</div>
        {!user.branchId && <label className="check"><input type="checkbox" checked={allBranches} onChange={(e) => setAll(e.target.checked)} /> All branches</label>}
      </PageHead>
      {!sync.online && <Banner kind="warn">Reports need an internet connection.</Banner>}
      {err && <Banner kind="bad">{err}</Banner>}
      {data && (
        <>
          <div className="stats">
            <div className="card pad stat"><small>Revenue</small><b>{money(t.revenue)}</b></div>
            <div className="card pad stat"><small>Orders</small><b>{t.orders}</b></div>
            <div className="card pad stat"><small>Average order</small><b>{money(t.orders ? t.revenue / t.orders : 0)}</b></div>
            <div className="card pad stat"><small>Discounts given</small><b>{money(t.discount)}</b></div>
          </div>
          <div className="dash-grid">
            <div className="card pad">
              <h3>Revenue by day</h3>
              <div className="bars">
                {data.byDay.map((d) => (
                  <div key={d.day} className="bar-col" title={`${d.day}: ${money(d.revenue)} (${d.orders} orders)`}>
                    <div className="bar" style={{ height: `${(Number(d.revenue) / max) * 100}%` }} />
                    <small>{d.day.slice(5)}</small>
                  </div>
                ))}
                {!data.byDay.length && <div className="empty">No sales in this period</div>}
              </div>
            </div>
            <div className="card pad">
              <h3>Top products</h3>
              <ul className="list">
                {data.topProducts.map((p) => <li key={p.name}><span className="grow">{p.name}<small className="muted"> {fmtQty(p.qty, p.unit)}</small></span><b>{money(p.revenue)}</b></li>)}
                {!data.topProducts.length && <li className="muted">No data</li>}
              </ul>
            </div>
            <div className="card pad">
              <h3>Payment methods</h3>
              <ul className="list">
                {data.byPayment.map((p) => <li key={p.payment_method}><span className="grow cap">{p.payment_method} <small className="muted">{p.orders} orders</small></span><b>{money(p.revenue)}</b></li>)}
              </ul>
              {can('reports.view') && data.byBranch.length > 1 && (<><h3>By branch</h3>
                <ul className="list">{data.byBranch.map((b) => <li key={b.name}><span className="grow">{b.name}</span><b>{money(b.revenue)}</b></li>)}</ul></>)}
            </div>
            <div className="card pad">
              <h3>Low stock {scopeAll ? '(select one branch)' : ''}</h3>
              <ul className="list">
                {data.lowStock.map((p) => <li key={p.code}><span className="grow">{p.code} · {p.name}</span><span className="pill warn">{fmtQty(p.qty, p.unit)}</span></li>)}
                {!data.lowStock.length && <li className="muted">Nothing running low</li>}
              </ul>
            </div>
          </div>
        </>
      )}
    </>
  )
}
