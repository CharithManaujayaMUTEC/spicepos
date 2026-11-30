import { useEffect, useState } from 'react'
import { api } from '../lib/api.js'
import { syncNow, useSyncState } from '../lib/sync.js'
import { useAuth } from '../lib/auth.jsx'
import {
  useMyShift, openShiftOp, pauseShiftOp, resumeShiftOp, cashOp, closeShiftOp, kickDrawer, duration, workedSeconds, pausedFor,
} from '../lib/shift.js'
import { money, fmtDateTime } from '../lib/format.js'
import { Modal, Field, Banner } from './ui.jsx'
import Icon from './Icon.jsx'

const METHOD_LABEL = { cash: 'Cash', card: 'Card', qr: 'QR / wallet' }

// ---------- printable end-of-shift (Z) report ----------
export function ShiftReport({ shift, branchName, onClose }) {
  const t = shift.totals
  const v = shift.variance
  return (
    <Modal title="End of shift report" onClose={onClose}>
      <div className="receipt-print">
        <div className="r-center"><b className="r-title">SpicePOS</b></div>
        <div className="r-center">{shift.branch_name || branchName}</div>
        <div className="r-center"><b>SHIFT REPORT</b></div>
        <hr />
        <div>Cashier: {shift.user_name}</div>
        <div>Opened: {fmtDateTime(shift.opened_at)}</div>
        <div>{shift.closed_at ? `Closed: ${fmtDateTime(shift.closed_at)}` : `Status: ${shift.status}`}</div>
        <div>Worked: {duration(workedSeconds(shift))}{shift.paused_total > 0 ? ` (paused ${duration(shift.paused_total)})` : ''}</div>
        <hr />
        <div className="r-row"><span>Orders</span><span>{t.orders}</span></div>
        <div className="r-row"><span>Gross sales</span><span>{t.gross.toFixed(2)}</span></div>
        <div className="r-row"><span>Refunds</span><span>{t.refunds > 0 ? "-" : ""}{t.refunds.toFixed(2)}</span></div>
        <div className="r-row r-total"><span>NET SALES</span><span>{money(t.net)}</span></div>
        {t.discount > 0 && <div className="r-row"><span>Discounts given</span><span>{t.discount.toFixed(2)}</span></div>}
        {t.voided > 0 && <div className="r-row"><span>Voided ({t.voided})</span><span>{t.voidedTotal.toFixed(2)}</span></div>}
        <hr />
        {Object.entries(t.byMethod).map(([m, b]) => (
          <div className="r-row" key={m}><span>{METHOD_LABEL[m] || m}</span><span>{b.net.toFixed(2)}</span></div>
        ))}
        <hr />
        <div className="r-row"><span>Opening float</span><span>{t.openingFloat.toFixed(2)}</span></div>
        <div className="r-row"><span>+ Cash sales (net)</span><span>{t.byMethod.cash.net.toFixed(2)}</span></div>
        <div className="r-row"><span>+ Cash in</span><span>{t.cashIn.toFixed(2)}</span></div>
        <div className="r-row"><span>- Cash out</span><span>{t.cashOut.toFixed(2)}</span></div>
        <div className="r-row r-total"><span>EXPECTED</span><span>{money(t.expectedCash)}</span></div>
        {shift.counted_cash != null && (
          <>
            <div className="r-row"><span>Counted</span><span>{Number(shift.counted_cash).toFixed(2)}</span></div>
            <div className="r-row r-total"><span>{v === 0 ? 'BALANCED' : v > 0 ? 'OVER' : 'SHORT'}</span><span>{v === 0 ? '0.00' : money(Math.abs(v))}</span></div>
          </>
        )}
        <div className="r-row"><span>Drawer opened (no sale)</span><span>{t.drawerOpens}</span></div>
        {shift.note && <><hr /><div>Note: {shift.note}</div></>}
        <hr />
        <div>Signature: ____________</div>
      </div>
      <div className="row gap end no-print" style={{ marginTop: 14 }}>
        <button className="btn" onClick={onClose}>Close</button>
        <button className="btn primary" onClick={() => window.print()}><Icon name="print" size={16} /> Print</button>
      </div>
    </Modal>
  )
}

// ---------- open the cash drawer (no sale) ----------
export function DrawerDialog({ onClose }) {
  const { user, branch, branchId } = useAuth()
  const { shift } = useMyShift()
  const [reason, setReason] = useState('')
  const [err, setErr] = useState('')
  const go = async () => {
    if (!reason.trim()) return setErr('Say why the drawer is being opened')
    await cashOp(branchId, shift?.id, 'drawer', null, reason.trim())
    kickDrawer({ branchName: branch?.name, who: user.fullName, reason: reason.trim() })
    onClose()
  }
  return (
    <Modal title="Open cash drawer" onClose={onClose}>
      <p className="muted sm" style={{ marginTop: 0 }}>Every opening without a sale is recorded in the activity log with your name and the reason. A "no sale" slip is printed; a drawer connected to the receipt printer opens with it.</p>
      <Field label="Reason">
        <input autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. change for a customer" onKeyDown={(e) => e.key === 'Enter' && go()} />
      </Field>
      <div className="row wrap" style={{ marginBottom: 12 }}>
        {['Make change', 'Check cash', 'Pay supplier', 'Count cash'].map((r) => <button key={r} className="btn sm ghost" onClick={() => setReason(r)}>{r}</button>)}
      </div>
      {err && <Banner kind="bad">{err}</Banner>}
      <div className="row gap end"><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={go}><Icon name="cash" size={16} /> Open drawer</button></div>
    </Modal>
  )
}

// ---------- shift control panel ----------
export function ShiftPanel({ onClose }) {
  const { user, branchId, branch } = useAuth()
  const sync = useSyncState()
  const { shift } = useMyShift()
  const [mode, setMode] = useState('home')
  const [live, setLive] = useState(null)
  const [float, setFloat] = useState('')
  const [reason, setReason] = useState('')
  const [amount, setAmount] = useState('')
  const [counted, setCounted] = useState('')
  const [note, setNote] = useState('')
  const [err, setErr] = useState('')
  const [report, setReport] = useState(null)
  const [busy, setBusy] = useState(false)

  // Live figures of the running shift (needs the server; offline the panel still works without them).
  useEffect(() => {
    if (!shift || !sync.online) return
    api.get(`shifts/${shift.id}`).then(setLive).catch(() => setLive(null))
  }, [shift?.id, sync.online, mode])

  const fail = (m) => { setErr(m); return false }
  const t = live?.totals
  const expected = t ? t.expectedCash : null
  const diff = counted !== '' && expected != null ? Math.round((Number(counted) - expected) * 100) / 100 : null

  async function doOpen() {
    setErr('')
    if (float === '' || !(Number(float) >= 0)) return fail('Enter the cash you are starting with (0 if none)')
    await openShiftOp(branchId, float, note)
    onClose()
  }
  async function doPause() { await pauseShiftOp(branchId, shift.id, reason); onClose() }
  async function doResume() { await resumeShiftOp(branchId, shift.id); onClose() }
  async function doCash() {
    setErr('')
    if (!(Number(amount) > 0)) return fail('Enter an amount greater than zero')
    if (!reason.trim()) return fail('A reason is required')
    await cashOp(branchId, shift.id, mode === 'cash-in' ? 'in' : 'out', Number(amount), reason.trim())
    setMode('home'); setAmount(''); setReason('')
  }
  async function doClose() {
    setErr('')
    if (counted === '' || !(Number(counted) >= 0)) return fail('Count the cash in the drawer and enter the total')
    setBusy(true)
    const id = shift.id
    await closeShiftOp(branchId, id, counted, note)
    if (!sync.online) { setBusy(false); setReport({ offline: true }); return }
    // Wait for the queue to reach the server, then show the official report.
    await syncNow()
    for (let i = 0; i < 6; i++) {
      try {
        const d = await api.get(`shifts/${id}`)
        if (d.status === 'closed') { setBusy(false); return setReport(d) }
      } catch { /* retry */ }
      await new Promise((r) => setTimeout(r, 900)); syncNow()
    }
    setBusy(false); setReport({ offline: true })
  }

  if (report?.offline) {
    return (
      <Modal title="Shift closed" onClose={onClose}>
        <Banner kind="warn">Your shift is closed on this device. The report (expected cash, difference) is calculated when the device syncs - open <b>Shifts</b> after you are back online.</Banner>
        <div className="row end"><button className="btn primary" onClick={onClose}>OK</button></div>
      </Modal>
    )
  }
  if (report) return <ShiftReport shift={report} branchName={branch?.name} onClose={onClose} />

  const worked = shift ? duration(workedSeconds(shift)) : ''
  return (
    <Modal title={mode === 'close' ? 'Close shift' : mode === 'cash-in' ? 'Cash in' : mode === 'cash-out' ? 'Cash out' : 'Shift'} onClose={onClose}>
      {err && <Banner kind="bad">{err}</Banner>}

      {!shift && (
        <>
          <p className="muted sm" style={{ marginTop: 0 }}>Start your shift to begin selling. Count the cash already in the drawer - that is your opening float.</p>
          <Field label="Opening float (Rs)"><input type="number" min="0" step="0.01" inputMode="decimal" autoFocus value={float} onChange={(e) => setFloat(e.target.value)} placeholder="0.00" /></Field>
          <Field label="Note (optional)"><input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
          <div className="row gap end"><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={doOpen}>Open shift</button></div>
        </>
      )}

      {shift && mode === 'home' && (
        <>
          <div className="row between" style={{ marginBottom: 10 }}>
            <div><b>{user.fullName}</b><br /><small className="muted">Opened {fmtDateTime(shift.opened_at)} · worked {worked}{pausedFor(shift) > 60 ? ` · paused ${duration(pausedFor(shift))}` : ''}</small></div>
            <span className={`pill ${shift.status === 'open' ? 'ok' : 'warn'}`}>{shift.status === 'open' ? 'Running' : 'On break'}</span>
          </div>
          {t ? (
            <div className="shift-grid">
              <div><small>Orders</small><b>{t.orders}</b></div>
              <div><small>Net sales</small><b>{money(t.net)}</b></div>
              <div><small>Cash sales</small><b>{money(t.byMethod.cash.net)}</b></div>
              <div><small>Cash in drawer (expected)</small><b>{money(t.expectedCash)}</b></div>
            </div>
          ) : <p className="muted sm">{sync.online ? 'Loading figures…' : 'Offline - live figures appear once you are back online. Selling and the shift controls still work.'}</p>}
          <div className="shift-actions">
            {shift.status === 'open'
              ? <button className="btn" onClick={() => setMode('pause')}><Icon name="pause" size={16} /> Pause (lunch / break)</button>
              : <button className="btn primary" onClick={doResume}><Icon name="clock" size={16} /> Resume shift</button>}
            <button className="btn" onClick={() => { setMode('cash-in'); setErr('') }}><Icon name="plus" size={16} /> Cash in</button>
            <button className="btn" onClick={() => { setMode('cash-out'); setErr('') }}><Icon name="cash" size={16} /> Cash out</button>
            <button className="btn danger" onClick={() => { setMode('close'); setErr('') }}><Icon name="check" size={16} /> Close shift</button>
          </div>
        </>
      )}

      {shift && mode === 'pause' && (
        <>
          <p className="muted sm" style={{ marginTop: 0 }}>The POS is locked while the shift is paused, and the break time is not counted as working time.</p>
          <div className="row wrap" style={{ marginBottom: 12 }}>
            {['Lunch', 'Tea break', 'Prayer', 'Other'].map((r) => <button key={r} className={`btn sm ${reason === r ? 'primary' : 'ghost'}`} onClick={() => setReason(r)}>{r}</button>)}
          </div>
          <div className="row gap end"><button className="btn" onClick={() => setMode('home')}>Back</button><button className="btn primary" onClick={doPause}>Start break</button></div>
        </>
      )}

      {shift && (mode === 'cash-in' || mode === 'cash-out') && (
        <>
          <p className="muted sm" style={{ marginTop: 0 }}>{mode === 'cash-in' ? 'Money added to the drawer (e.g. extra change from the bank).' : 'Money taken out of the drawer (e.g. petty cash, supplier payment, bank deposit).'} It is included in the expected cash.</p>
          <Field label="Amount (Rs)"><input type="number" min="0" step="0.01" inputMode="decimal" autoFocus value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
          <Field label="Reason"><input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={mode === 'cash-in' ? 'e.g. change from bank' : 'e.g. paid tea supplier'} /></Field>
          <div className="row gap end"><button className="btn" onClick={() => setMode('home')}>Back</button><button className="btn primary" onClick={doCash}>Save</button></div>
        </>
      )}

      {shift && mode === 'close' && (
        <>
          <p className="muted sm" style={{ marginTop: 0 }}>Count all the cash in the drawer, including the float. The system compares it with what it expects.</p>
          {t && (
            <div className="shift-grid" style={{ marginBottom: 12 }}>
              <div><small>Net sales</small><b>{money(t.net)}</b></div>
              <div><small>Card</small><b>{money(t.byMethod.card.net)}</b></div>
              <div><small>QR / wallet</small><b>{money(t.byMethod.qr.net)}</b></div>
              <div><small>Cash expected</small><b>{money(t.expectedCash)}</b></div>
            </div>
          )}
          {!t && <Banner kind="warn">Offline: the expected cash cannot be shown now. Count the drawer anyway - the difference is worked out when you are back online.</Banner>}
          <Field label="Cash counted in drawer (Rs)"><input type="number" min="0" step="0.01" inputMode="decimal" autoFocus value={counted} onChange={(e) => setCounted(e.target.value)} /></Field>
          {diff != null && (
            <div className={`variance ${diff === 0 ? 'ok' : diff > 0 ? 'warn' : 'bad'}`}>
              {diff === 0 ? 'Drawer balances' : diff > 0 ? `Over by ${money(diff)}` : `Short by ${money(-diff)}`}
            </div>
          )}
          <Field label="Note (optional)"><input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Explain any difference" /></Field>
          <div className="row gap end"><button className="btn" onClick={() => setMode('home')}>Back</button><button className="btn danger" disabled={busy} onClick={doClose}>{busy ? 'Closing…' : 'Close shift'}</button></div>
        </>
      )}
    </Modal>
  )
}

// ---------- top bar chip ----------
export function ShiftChip() {
  const { required } = useMyShift()
  const { shift } = useMyShift()
  const [open, setOpen] = useState(false)
  if (!required) return null
  const label = !shift ? 'Open shift' : shift.status === 'paused' ? 'On break' : `Shift · ${duration(workedSeconds(shift))}`
  const cls = !shift ? 'bad' : shift.status === 'paused' ? 'warn' : 'ok'
  return (
    <>
      <button className={`shift-chip ${cls}`} onClick={() => setOpen(true)} title="Shift controls">
        <Icon name={shift?.status === 'paused' ? 'pause' : 'clock'} size={15} /> {label}
      </button>
      {open && <ShiftPanel onClose={() => setOpen(false)} />}
    </>
  )
}
