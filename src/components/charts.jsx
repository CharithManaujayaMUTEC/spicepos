import { useState } from 'react'
import { money } from '../lib/format.js'

// Series colours follow the entity (never its rank): the validated categorical order
// blue -> orange -> aqua. Net profit is drawn in neutral ink so it never competes with them.
export const COLORS = { revenue: '#257de0', cogs: '#f47230', expenses: '#00b894', profit: '#2b3a32' }
export const LABELS = { revenue: 'Revenue', cogs: 'Cost of goods', expenses: 'Expenses', profit: 'Net profit' }

export const compact = (n) => {
  const a = Math.abs(n)
  const s = a >= 1e6 ? `${+(a / 1e6).toFixed(1)}M` : a >= 1e3 ? `${+(a / 1e3).toFixed(a >= 1e4 ? 0 : 1)}k` : `${Math.round(a)}`
  return (n < 0 ? '-' : '') + s
}

function niceMax(v) {
  if (v <= 0) return 100
  const p = 10 ** Math.floor(Math.log10(v))
  const f = v / p
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p
}

export function Legend({ keys }) {
  return (
    <div className="legend">
      {keys.map((k) => (
        <span key={k}>
          {k === 'profit' ? <i className="sw line" style={{ background: COLORS[k] }} /> : <i className="sw" style={{ background: COLORS[k] }} />}
          {LABELS[k]}
        </span>
      ))}
    </div>
  )
}

const fmtPeriod = (p) => {
  if (p.length === 7) return new Date(`${p}-01T00:00:00`).toLocaleDateString('en-GB', { month: 'short', year: '2-digit' })
  return new Date(`${p}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
}

// Grouped bars (revenue / cost of goods / expenses) with a net-profit line on the SAME axis.
export function TrendChart({ series }) {
  const [hover, setHover] = useState(null)
  const [table, setTable] = useState(false)
  if (!series.length) return <div className="empty">No data in this period</div>

  const W = 760, H = 280, m = { t: 14, r: 12, b: 30, l: 48 }
  const iw = W - m.l - m.r, ih = H - m.t - m.b
  const hi = Math.max(...series.flatMap((s) => [s.revenue, s.cogs, s.expenses, s.profit]), 0)
  const lo = Math.min(...series.map((s) => s.profit), 0)
  const top = niceMax(hi)
  const bottom = lo < 0 ? -niceMax(-lo) : 0
  const y = (v) => m.t + ih - ((v - bottom) / (top - bottom)) * ih
  const step = iw / series.length
  const group = Math.min(step * 0.78, 54)
  const bw = group / 3
  const ticks = [0, 1, 2, 3, 4].map((i) => bottom + ((top - bottom) * i) / 4)
  const every = Math.ceil(series.length / 9)
  const cx = (i) => m.l + step * i + step / 2
  const line = series.map((s, i) => `${i ? 'L' : 'M'}${cx(i)},${y(s.profit)}`).join(' ')
  const hv = hover != null ? series[hover] : null

  return (
    <div className="chart">
      <div className="row between wrap">
        <Legend keys={['revenue', 'cogs', 'expenses', 'profit']} />
        <button className="btn sm ghost" onClick={() => setTable(!table)}>{table ? 'Show chart' : 'Show table'}</button>
      </div>
      {table ? (
        <div className="table-wrap"><table>
          <thead><tr><th>Period</th><th className="r">Revenue</th><th className="r">Cost of goods</th><th className="r">Expenses</th><th className="r">Net profit</th></tr></thead>
          <tbody>{series.map((s) => (
            <tr key={s.period}><td>{fmtPeriod(s.period)}</td><td className="r">{money(s.revenue)}</td><td className="r">{money(s.cogs)}</td><td className="r">{money(s.expenses)}</td>
              <td className={`r ${s.profit < 0 ? 'text-bad' : ''}`}>{money(s.profit)}</td></tr>
          ))}</tbody>
        </table></div>
      ) : (
        <div className="chart-box" onMouseLeave={() => setHover(null)}>
          <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Revenue, cost of goods, expenses and net profit over time">
            {ticks.map((t) => (
              <g key={t}>
                <line x1={m.l} x2={W - m.r} y1={y(t)} y2={y(t)} className={t === 0 ? 'axis0' : 'grid'} />
                <text x={m.l - 8} y={y(t) + 4} textAnchor="end" className="tick">{compact(t)}</text>
              </g>
            ))}
            {series.map((s, i) => {
              const x0 = cx(i) - group / 2
              return (
                <g key={s.period}>
                  {hover === i && <rect x={m.l + step * i} y={m.t} width={step} height={ih} className="hoverband" />}
                  {['revenue', 'cogs', 'expenses'].map((k, j) => {
                    const h = Math.max(0, y(0) - y(s[k]))
                    return <path key={k} fill={COLORS[k]}
                      d={h < 1 ? '' : `M${x0 + j * bw + 1},${y(0)} v${-h + 3} q0,-3 3,-3 h${Math.max(0, bw - 8)} q3,0 3,3 v${h - 3} z`} />
                  })}
                  {i % every === 0 && <text x={cx(i)} y={H - 10} textAnchor="middle" className="tick">{fmtPeriod(s.period)}</text>}
                </g>
              )
            })}
            <path d={line} fill="none" stroke={COLORS.profit} strokeWidth="2" strokeLinejoin="round" />
            {series.map((s, i) => <circle key={i} cx={cx(i)} cy={y(s.profit)} r={hover === i ? 5 : series.length > 31 ? 0 : 3.5} fill={COLORS.profit} stroke="#fff" strokeWidth="2" />)}
            {series.map((s, i) => (
              <rect key={i} x={m.l + step * i} y={m.t} width={step} height={ih} fill="transparent" onMouseEnter={() => setHover(i)} onMouseMove={() => setHover(i)} onClick={() => setHover(i)} onTouchStart={() => setHover(i)} />
            ))}
          </svg>
          {hv && (
            <div className="tooltip" style={{ left: `${(cx(hover) / W) * 100}%`, transform: cx(hover) > W * 0.6 ? 'translateX(-105%)' : 'translateX(8px)' }}>
              <b>{fmtPeriod(hv.period)}</b>
              {['revenue', 'cogs', 'expenses', 'profit'].map((k) => (
                <div key={k} className="tt-row"><i className={`sw ${k === 'profit' ? 'line' : ''}`} style={{ background: COLORS[k] }} /><span>{LABELS[k]}</span><b>{money(hv[k])}</b></div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// "Where does each rupee of revenue go?" - one stacked bar, segments separated by a 2px gap.
export function RupeeSplit({ totals }) {
  const [tip, setTip] = useState(null)
  const rev = totals.revenue
  if (!(rev > 0)) return <div className="empty">No sales in this period</div>
  const loss = totals.netProfit < 0
  const parts = [
    { k: 'cogs', label: LABELS.cogs, v: totals.cogs },
    { k: 'expenses', label: LABELS.expenses, v: totals.expenses },
    ...(loss ? [] : [{ k: 'profit', label: LABELS.profit, v: totals.netProfit }]),
  ]
  const base = loss ? totals.cogs + totals.expenses : rev
  return (
    <div className="chart">
      <div className="stack">
        {parts.map((p) => p.v > 0 && (
          <div key={p.k} className="seg-fill" style={{ flex: p.v / base, background: COLORS[p.k] }}
            onMouseEnter={() => setTip(p)} onMouseLeave={() => setTip(null)} title={`${p.label}: ${money(p.v)}`} />
        ))}
      </div>
      <ul className="split-list">
        {parts.map((p) => (
          <li key={p.k} className={tip?.k === p.k ? 'on' : ''}>
            <i className="sw" style={{ background: COLORS[p.k] }} />
            <span className="grow">{p.label}</span>
            <b>{money(p.v)}</b>
            <span className="muted pct">{((p.v / base) * 100).toFixed(1)}%</span>
          </li>
        ))}
      </ul>
      {loss && <div className="banner bad" style={{ margin: 0 }}>▼ Loss of {money(-totals.netProfit)} - costs exceed revenue in this period.</div>}
    </div>
  )
}

// Single-measure ranked bars (one series, so no legend; the title names it).
export function HBars({ rows, valueKey = 'amount', color = COLORS.expenses, format = money, sub }) {
  if (!rows.length) return <div className="empty">Nothing recorded in this period</div>
  const max = Math.max(...rows.map((r) => r[valueKey]), 1)
  const total = rows.reduce((s, r) => s + r[valueKey], 0)
  return (
    <ul className="hbars">
      {rows.map((r) => (
        <li key={r.name} title={`${r.name}: ${format(r[valueKey])}`}>
          <div className="row between"><span>{r.name}{sub && <small className="muted"> {sub(r)}</small>}</span><b>{format(r[valueKey])} <small className="muted">{((r[valueKey] / total) * 100).toFixed(0)}%</small></b></div>
          <div className="hbar-track"><div className="hbar" style={{ width: `${(Math.max(0, r[valueKey]) / max) * 100}%`, background: color }} /></div>
        </li>
      ))}
    </ul>
  )
}

export const METHOD_COLORS = { cash: '#257de0', card: '#f47230', qr: '#00b894' }
export const METHOD_LABELS = { cash: 'Cash', card: 'Card', qr: 'QR / wallet' }

// Column chart with one measure, or stacked segments. rows: [{ key, label, value, parts?: {k: number}, extra?: [[label, text]] }].
// `stack` = [{ k, label, color }] switches on stacking and draws a legend.
export function BarChart({ rows, format = money, color = COLORS.revenue, stack, height = 260, name = 'Value', every: forceEvery }) {
  const [hover, setHover] = useState(null)
  if (!rows.length) return <div className="empty">No sales in this period</div>
  const W = 760, H = height, m = { t: 14, r: 12, b: 30, l: 48 }
  const iw = W - m.l - m.r, ih = H - m.t - m.b
  const top = niceMax(Math.max(...rows.map((r) => r.value), 0))
  const y = (v) => m.t + ih - (v / top) * ih
  const step = iw / rows.length
  const bw = Math.min(step * 0.7, 46)
  const cx = (i) => m.l + step * i + step / 2
  const every = forceEvery || Math.ceil(rows.length / 10)
  const ticks = [0, 1, 2, 3, 4].map((i) => (top * i) / 4)
  const hv = hover != null ? rows[hover] : null
  return (
    <div className="chart">
      {stack && <div className="legend">{stack.map((s) => <span key={s.k}><i className="sw" style={{ background: s.color }} />{s.label}</span>)}</div>}
      <div className="chart-box" onMouseLeave={() => setHover(null)}>
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={name}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={m.l} x2={W - m.r} y1={y(t)} y2={y(t)} className={t === 0 ? 'axis0' : 'grid'} />
              <text x={m.l - 8} y={y(t) + 4} textAnchor="end" className="tick">{compact(t)}</text>
            </g>
          ))}
          {rows.map((r, i) => {
            let acc = 0
            return (
              <g key={r.key}>
                {hover === i && <rect x={m.l + step * i} y={m.t} width={step} height={ih} className="hoverband" />}
                {(stack ? stack.map((s) => ({ k: s.k, c: s.color, v: Math.max(0, r.parts?.[s.k] || 0) })) : [{ k: 'v', c: color, v: Math.max(0, r.value) }]).map((seg) => {
                  const y1 = y(acc + seg.v), h = y(acc) - y1
                  acc += seg.v
                  return h < 0.5 ? null : <rect key={seg.k} x={cx(i) - bw / 2} y={y1} width={bw} height={h} fill={seg.c} stroke="#fff" strokeWidth={stack ? 1 : 0} rx={stack ? 0 : 3} />
                })}
                {i % every === 0 && <text x={cx(i)} y={H - 10} textAnchor="middle" className="tick">{r.label}</text>}
              </g>
            )
          })}
          {rows.map((r, i) => (
            <rect key={i} x={m.l + step * i} y={m.t} width={step} height={ih} fill="transparent" onMouseEnter={() => setHover(i)} onMouseMove={() => setHover(i)} onClick={() => setHover(i)} onTouchStart={() => setHover(i)} />
          ))}
        </svg>
        {hv && (
          <div className="tooltip" style={{ left: `${(cx(hover) / W) * 100}%`, transform: cx(hover) > W * 0.6 ? 'translateX(-105%)' : 'translateX(8px)' }}>
            <b>{hv.title || hv.label}</b>
            <div className="tt-row"><span>{name}</span><b>{format(hv.value)}</b></div>
            {stack && stack.map((s) => <div key={s.k} className="tt-row"><i className="sw" style={{ background: s.color }} /><span>{s.label}</span><b>{format(hv.parts?.[s.k] || 0)}</b></div>)}
            {hv.extra?.map(([l, t]) => <div key={l} className="tt-row"><span>{l}</span><b>{t}</b></div>)}
          </div>
        )}
      </div>
    </div>
  )
}
