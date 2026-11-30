import { useCallback, useEffect, useState } from 'react'
import { api } from '../lib/api.js'
import { useAuth } from '../lib/auth.jsx'
import { money, toInputDate } from '../lib/format.js'
import { Modal, Field, Banner } from './ui.jsx'

const monthStart = () => toInputDate(new Date(new Date().getFullYear(), new Date().getMonth(), 1))
const ordinal = (n) => `${n}${[, 'st', 'nd', 'rd'][(n % 100 >> 3) ^ 1 && n % 10] || 'th'}`
const monthName = (d) => new Date(`${d}T00:00:00`).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' })

// Monthly costs that repeat (rent, internet...) with an amount that can change over time.
export default function RecurringTab({ cats, onChanged }) {
  const { user, branches, branchId, can } = useAuth()
  const manage = can('finance.manage')
  const [items, setItems] = useState([])
  const [err, setErr] = useState('')
  const [form, setForm] = useState(null) // new / edit
  const [rate, setRate] = useState(null) // change amount
  const [open, setOpen] = useState(null)

  const load = useCallback(() => api.get('recurring').then((r) => { setItems(r); setErr('') }).catch((e) => setErr(e.message)), [])
  useEffect(() => { load() }, [load])
  const refresh = () => { load(); onChanged?.() }

  const active = items.filter((i) => i.active)
  const total = active.reduce((s, i) => s + i.current_amount, 0)

  async function stop(i) {
    if (!confirm(`Stop "${i.description}"? Months already charged stay in the records; nothing more is added.`)) return
    try {
      await api.put(`recurring/${i.id}`, { branchId: i.branch_id || '', categoryId: i.category_id, description: i.description, dayOfMonth: i.day_of_month, endDate: toInputDate(new Date()), active: false })
      refresh()
    } catch (e) { setErr(e.message) }
  }
  async function removeRate(i, r) {
    if (!confirm(`Remove the change to ${money(r.amount)} from ${monthName(r.effective_from)}?`)) return
    try { await api.del(`recurring/${i.id}/rates/${r.id}`); refresh() } catch (e) { setErr(e.message) }
  }

  return (
    <>
      {err && <Banner kind="bad">{err}</Banner>}
      <div className="row between wrap" style={{ marginBottom: 12 }}>
        <div><b>{money(total)}</b> <span className="muted">per month across {active.length} recurring cost{active.length === 1 ? '' : 's'}</span></div>
        {manage && <button className="btn primary" disabled={!cats.length} onClick={() => setForm({ description: '', categoryId: cats[0]?.id || '', amount: '', dayOfMonth: 1, startDate: monthStart(), branchId: user.branchId || branchId || '' })}>+ Add monthly cost</button>}
      </div>
      {!cats.length && <Banner kind="warn">Create an expense category (e.g. Rent) first.</Banner>}
      <p className="muted sm">Each month the cost is added to Expenses automatically on its day, using the amount in force for that month. When the amount changes (e.g. a rent increase), add the new amount with the month it starts - earlier months keep the old amount.</p>

      <div className="rec-list">
        {items.map((i) => (
          <div key={i.id} className={`card pad rec ${i.active ? '' : 'off'}`}>
            <div className="row between wrap">
              <div>
                <b>{i.description}</b> <span className="pill">{i.category}</span> {!i.active && <span className="pill">stopped</span>}
                <div className="muted sm">{i.branch_code || 'Shared'} · every month on the {ordinal(i.day_of_month)} · since {monthName(i.start_date)}{i.end_date ? ` · until ${monthName(i.end_date)}` : ''}</div>
              </div>
              <div className="rec-amt"><b>{money(i.current_amount)}</b><small className="muted">{i.next_due ? `next ${i.next_due}` : 'no more charges'}</small></div>
            </div>
            <div className="row gap wrap" style={{ marginTop: 10 }}>
              <button className="btn sm" onClick={() => setOpen(open === i.id ? null : i.id)}>{open === i.id ? 'Hide' : 'Amount history'} ({i.rates.length})</button>
              {manage && i.active && <>
                <button className="btn sm primary" onClick={() => setRate({ item: i, amount: '', effectiveFrom: monthStart() })}>Change amount</button>
                <button className="btn sm" onClick={() => setForm({ id: i.id, description: i.description, categoryId: i.category_id, dayOfMonth: i.day_of_month, branchId: i.branch_id || '', endDate: i.end_date || '' })}>Edit</button>
                <button className="btn sm danger" onClick={() => stop(i)}>Stop</button>
              </>}
            </div>
            {open === i.id && (
              <ul className="list">
                {[...i.rates].reverse().map((r) => (
                  <li key={r.id}><span className="grow">From <b>{monthName(r.effective_from)}</b></span><b>{money(r.amount)}</b>
                    {manage && i.rates.length > 1 && <button className="btn sm ghost danger" onClick={() => removeRate(i, r)}>Remove</button>}</li>
                ))}
              </ul>
            )}
          </div>
        ))}
        {!items.length && <div className="card pad empty">No recurring costs yet. Add rent, internet, salaries... once and they are posted every month.</div>}
      </div>

      {form && <RecurringForm initial={form} cats={cats} branches={branches} locked={!!user.branchId} onClose={() => setForm(null)} onSaved={() => { setForm(null); refresh() }} />}
      {rate && <RateForm data={rate} onClose={() => setRate(null)} onSaved={() => { setRate(null); refresh() }} />}
    </>
  )
}

function RecurringForm({ initial, cats, branches, locked, onClose, onSaved }) {
  const [f, setF] = useState(initial)
  const [err, setErr] = useState('')
  const up = (k) => (e) => setF({ ...f, [k]: e.target.value })
  async function save(e) {
    e.preventDefault()
    try {
      if (f.id) await api.put(`recurring/${f.id}`, { ...f, active: true })
      else await api.post('recurring', f)
      onSaved()
    } catch (e2) { setErr(e2.message) }
  }
  return (
    <Modal title={f.id ? 'Edit monthly cost' : 'Add monthly cost'} onClose={onClose}>
      <form onSubmit={save}>
        <Field label="Description"><input required autoFocus value={f.description} onChange={up('description')} placeholder="e.g. Shop rent" /></Field>
        <Field label="Category"><select required value={f.categoryId} onChange={up('categoryId')}>{cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
        {!f.id && (
          <div className="grid2">
            <Field label="Monthly amount (Rs)"><input required type="number" min="0.01" step="0.01" inputMode="decimal" value={f.amount} onChange={up('amount')} /></Field>
            <Field label="Starts on" hint="Charged from the first due day on or after this date"><input required type="date" value={f.startDate} onChange={up('startDate')} /></Field>
          </div>
        )}
        <div className="grid2">
          <Field label="Charged on day (1-28)"><input required type="number" min="1" max="28" value={f.dayOfMonth} onChange={up('dayOfMonth')} /></Field>
          <Field label="Branch" hint="Shared = not tied to one branch">
            <select value={f.branchId} disabled={locked} onChange={up('branchId')}>
              {!locked && <option value="">Shared (all branches)</option>}
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </Field>
        </div>
        {f.id && <Field label="Ends on (optional)" hint="No charges after this date"><input type="date" value={f.endDate || ''} onChange={up('endDate')} /></Field>}
        {err && <Banner kind="bad">{err}</Banner>}
        <div className="row gap end"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn primary">Save</button></div>
      </form>
    </Modal>
  )
}

function RateForm({ data, onClose, onSaved }) {
  const [f, setF] = useState(data)
  const [err, setErr] = useState('')
  async function save(e) {
    e.preventDefault()
    try { await api.post(`recurring/${f.item.id}/rates`, { amount: f.amount, effectiveFrom: f.effectiveFrom }); onSaved() } catch (e2) { setErr(e2.message) }
  }
  return (
    <Modal title={`Change amount - ${f.item.description}`} onClose={onClose}>
      <p className="muted sm" style={{ marginTop: 0 }}>Currently <b>{money(f.item.current_amount)}</b> per month. The new amount applies from the date below; earlier months keep their old amount (months from that date that were already posted are updated).</p>
      <form onSubmit={save}>
        <div className="grid2">
          <Field label="New monthly amount (Rs)"><input required autoFocus type="number" min="0.01" step="0.01" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
          <Field label="Applies from"><input required type="date" value={f.effectiveFrom} onChange={(e) => setF({ ...f, effectiveFrom: e.target.value })} /></Field>
        </div>
        {err && <Banner kind="bad">{err}</Banner>}
        <div className="row gap end"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn primary">Save</button></div>
      </form>
    </Modal>
  )
}
