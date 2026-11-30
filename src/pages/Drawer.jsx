import { useEffect, useState } from 'react'
import { api } from '../lib/api.js'
import { useSyncState } from '../lib/sync.js'
import { useAuth } from '../lib/auth.jsx'
import { useMyShift, cashOp, kickDrawer } from '../lib/shift.js'
import { money, fmtDateTime } from '../lib/format.js'
import { PageHead, Banner, Field } from '../components/ui.jsx'
import { ShiftPanel } from '../components/ShiftPanel.jsx'
import Icon from '../components/Icon.jsx'

const REASONS = ['Give change', 'Customer refund', 'Pay supplier', 'Petty cash', 'Check cash', 'Count cash']
const LABEL = { drawer_open: 'Drawer opened', cash_in: 'Cash in', cash_out: 'Cash out' }

export default function Drawer() {
  const { user, branch, branchId } = useAuth()
  const sync = useSyncState()
  const { shift, loading } = useMyShift()
  const [reason, setReason] = useState('')
  const [mode, setMode] = useState('') // '' | 'in' | 'out'
  const [amount, setAmount] = useState('')
  const [cashReason, setCashReason] = useState('')
  const [live, setLive] = useState(null)
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')
  const [panel, setPanel] = useState(false)
  const [tick, setTick] = useState(0)

  useEffect(() => {
    if (!shift || !sync.online) return setLive(null)
    api.get(`shifts/${shift.id}`).then(setLive).catch(() => setLive(null))
  }, [shift?.id, sync.online, tick])

  async function open(why) {
    const r = (why ?? reason).trim()
    setErr(''); setMsg('')
    if (!r) return setErr('Choose or type a reason first')
    await cashOp(branchId, shift?.id, 'drawer', null, r)
    kickDrawer({ branchName: branch?.name, who: user.fullName, reason: r })
    setMsg(`Drawer opened: ${r}`); setReason('')
    setTimeout(() => setTick((n) => n + 1), 1500)
  }
  async function saveCash() {
    setErr(''); setMsg('')
    if (!shift) return setErr('Open a shift first')
    if (!(Number(amount) > 0)) return setErr('Enter an amount greater than zero')
    if (!cashReason.trim()) return setErr('A reason is required')
    await cashOp(branchId, shift.id, mode, Number(amount), cashReason.trim())
    setMsg(`Cash ${mode === 'in' ? 'in' : 'out'} recorded: ${money(amount)}`)
    setMode(''); setAmount(''); setCashReason('')
    setTimeout(() => setTick((n) => n + 1), 1500)
  }

  const t = live?.totals
  const events = (live?.events || []).filter((e) => LABEL[e.type]).slice().reverse()
  return (
    <>
      <PageHead title="Cash drawer" sub="Open the drawer for change and other shop needs - every opening is logged" />
      {!loading && !shift && (
        <Banner kind="warn">You have no open shift. You can still open the drawer, but cash in/out and the expected-cash total need a shift.
          {' '}<button className="btn sm" onClick={() => setPanel(true)}>Open shift</button></Banner>
      )}
      {shift?.status === 'paused' && <Banner kind="warn">Your shift is on a break.</Banner>}
      {msg && <Banner kind="info">{msg}</Banner>}
      {err && <Banner kind="bad">{err}</Banner>}

      <div className="dash-grid">
        <div className="card pad">
          <h3>Open the drawer</h3>
          <p className="muted sm">Pick why you are opening it (a "no sale" slip prints, and a drawer wired to the receipt printer opens).</p>
          <div className="drawer-reasons">
            {REASONS.map((r) => <button key={r} className="btn lg soft" onClick={() => open(r)}><Icon name="cash" size={18} /> {r}</button>)}
          </div>
          <Field label="Other reason">
            <div className="row gap">
              <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Type a reason" onKeyDown={(e) => e.key === 'Enter' && open()} />
              <button className="btn primary" onClick={() => open()}>Open</button>
            </div>
          </Field>
          <small className="muted">After a sale, use <b>Open cash drawer</b> on the receipt to give change.</small>
        </div>

        <div className="card pad">
          <h3>Cash in the drawer</h3>
          {t ? (
            <div className="shift-grid">
              <div><small>Expected now</small><b>{money(t.expectedCash)}</b></div>
              <div><small>Opening float</small><b>{money(t.openingFloat)}</b></div>
              <div><small>Cash in / out</small><b className="sm">{money(t.cashIn)} / {money(t.cashOut)}</b></div>
              <div><small>Drawer openings</small><b>{t.drawerOpens}</b></div>
            </div>
          ) : <p className="muted sm">{shift ? (sync.online ? 'Loading…' : 'Figures appear when back online.') : 'Open a shift to see the cash in the drawer.'}</p>}
          {!mode ? (
            <div className="row gap">
              <button className="btn" disabled={!shift} onClick={() => setMode('in')}><Icon name="plus" size={16} /> Cash in</button>
              <button className="btn" disabled={!shift} onClick={() => setMode('out')}><Icon name="cash" size={16} /> Cash out</button>
            </div>
          ) : (
            <>
              <Field label={`${mode === 'in' ? 'Cash in' : 'Cash out'} amount (Rs)`}><input type="number" min="0" step="0.01" inputMode="decimal" autoFocus value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
              <Field label="Reason"><input value={cashReason} onChange={(e) => setCashReason(e.target.value)} placeholder={mode === 'in' ? 'e.g. change from bank' : 'e.g. paid tea supplier'} /></Field>
              <div className="row gap end"><button className="btn" onClick={() => setMode('')}>Cancel</button><button className="btn primary" onClick={saveCash}>Save</button></div>
            </>
          )}
        </div>
      </div>

      <div className="card pad" style={{ marginTop: 14 }}>
        <h3>This shift's drawer activity</h3>
        <ul className="bell-list">
          {events.map((e) => (
            <li key={e.id}>
              <span className={`dot ${e.type === 'cash_out' ? 'bad' : e.type === 'drawer_open' ? 'warn' : ''}`} />
              <div className="grow"><b>{LABEL[e.type]}{e.amount != null ? ` · ${money(e.amount)}` : ''}</b><small className="muted">{e.reason} · {e.user_name}</small></div>
              <small className="muted">{fmtDateTime(e.created_at)}</small>
            </li>
          ))}
          {!events.length && <li className="muted">{live ? 'Nothing yet in this shift.' : 'Shown when online with an open shift.'}</li>}
        </ul>
      </div>
      {panel && <ShiftPanel onClose={() => setPanel(false)} />}
    </>
  )
}
