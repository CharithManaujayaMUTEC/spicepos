import { useEffect, useState } from 'react'
import { api } from '../lib/api.js'
import { useSyncState } from '../lib/sync.js'
import { useAuth } from '../lib/auth.jsx'
import { money, toInputDate } from '../lib/format.js'
import { Modal, Field, PageHead, Banner } from '../components/ui.jsx'
import RecurringTab from '../components/Recurring.jsx'

const monthStart = () => toInputDate(new Date(new Date().getFullYear(), new Date().getMonth(), 1))

export default function Expenses() {
  const { can, user, branches, branchId } = useAuth()
  const sync = useSyncState()
  const manage = can('finance.manage') && sync.online
  const [from, setFrom] = useState(monthStart())
  const [to, setTo] = useState(toInputDate(new Date()))
  const [allBranches, setAll] = useState(!user.branchId)
  const [rows, setRows] = useState([])
  const [cats, setCats] = useState([])
  const [edit, setEdit] = useState(null)
  const [catOpen, setCatOpen] = useState(false)
  const [err, setErr] = useState('')
  const [q, setQ] = useState('')
  const [tab, setTab] = useState('entries')
  const scopeAll = allBranches && !user.branchId

  const load = () => {
    if (!sync.online || from > to) return
    const qs = new URLSearchParams({ fromDate: from, toDate: to })
    if (!scopeAll) qs.set('branch', branchId)
    return Promise.all([api.get(`expenses?${qs}`), api.get('expense-categories')])
      .then(([e, c]) => { setRows(e); setCats(c); setErr('') }).catch((e) => setErr(e.message))
  }
  useEffect(() => { load() }, [sync.online, from, to, scopeAll, branchId])

  const shown = rows.filter((r) => !q || `${r.description} ${r.category}`.toLowerCase().includes(q.toLowerCase()))
  const total = shown.reduce((s, r) => s + Number(r.amount), 0)

  async function remove(r) {
    if (!confirm(`Delete "${r.description}" (${money(r.amount)})?`)) return
    try { await api.del(`expenses/${r.id}`); load() } catch (e) { setErr(e.message) }
  }

  return (
    <>
      <PageHead title="Expenses" sub={`${shown.length} entries · ${money(total)}`}>
        <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
        <input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
        <input placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} />
        {!user.branchId && <label className="check"><input type="checkbox" checked={allBranches} onChange={(e) => setAll(e.target.checked)} /> All branches</label>}
        {can('finance.manage') && <>
          <button className="btn" disabled={!manage} onClick={() => setCatOpen(true)}>Categories</button>
          <button className="btn primary" disabled={!manage} onClick={() => setEdit({ expenseDate: toInputDate(new Date()), categoryId: cats[0]?.id || '', description: '', amount: '', branchId: user.branchId || branchId || '' })}>+ Add expense</button>
        </>}
      </PageHead>
      {!sync.online && <Banner kind="warn">Expenses need an internet connection.</Banner>}
      {err && <Banner kind="bad">{err}</Banner>}
      <div className="tabs"><button className={tab === 'entries' ? 'active' : ''} onClick={() => setTab('entries')}>Entries</button><button className={tab === 'recurring' ? 'active' : ''} onClick={() => setTab('recurring')}>Monthly recurring</button></div>
      {tab === 'recurring' && sync.online && <RecurringTab cats={cats} onChanged={load} />}
      {tab === 'entries' && <div className="card table-wrap">
        <table>
          <thead><tr><th>Date</th><th>Category</th><th>Description</th><th>Branch</th><th>Recorded by</th><th className="r">Amount</th><th /></tr></thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.id}>
                <td>{r.expense_date}</td><td><span className="pill">{r.category}</span></td><td>{r.description}{r.recurring_id && <span className="pill" style={{ marginLeft: 6 }}>monthly</span>}</td>
                <td>{r.branch_code || 'Shared'}</td><td>{r.recorded_by || '—'}</td><td className="r"><b>{money(r.amount)}</b></td>
                <td className="r nowrap">{can('finance.manage') && <>
                  <button className="btn sm" disabled={!manage} onClick={() => setEdit({ id: r.id, expenseDate: r.expense_date, categoryId: r.category_id, description: r.description, amount: r.amount, branchId: r.branch_id || '' })}>Edit</button>{' '}
                  {!r.recurring_id && <button className="btn sm danger" disabled={!manage} onClick={() => remove(r)}>Delete</button>}</>}</td>
              </tr>
            ))}
            {!shown.length && <tr><td colSpan="7" className="empty">No expenses in this range</td></tr>}
          </tbody>
        </table>
      </div>}
      {edit && <ExpenseForm initial={edit} cats={cats} branches={branches} locked={!!user.branchId} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load() }} onManageCats={() => setCatOpen(true)} />}
      {catOpen && <Categories cats={cats} onClose={() => setCatOpen(false)} onChanged={load} />}
    </>
  )
}

function ExpenseForm({ initial, cats, branches, locked, onClose, onSaved, onManageCats }) {
  const [f, setF] = useState(initial)
  const [err, setErr] = useState('')
  const up = (k) => (e) => setF({ ...f, [k]: e.target.value })
  async function save(e) {
    e.preventDefault()
    try {
      if (f.id) await api.put(`expenses/${f.id}`, f)
      else await api.post('expenses', f)
      onSaved()
    } catch (e2) { setErr(e2.message) }
  }
  return (
    <Modal title={f.id ? 'Edit expense' : 'Add expense'} onClose={onClose}>
      {!cats.length ? (
        <>
          <p>Create at least one expense category first (e.g. Rent, Salaries, Electricity, Transport).</p>
          <button className="btn primary" onClick={() => { onClose(); onManageCats() }}>Create categories</button>
        </>
      ) : (
        <form onSubmit={save}>
          <div className="grid2">
            <Field label="Date"><input required type="date" value={f.expenseDate} onChange={up('expenseDate')} /></Field>
            <Field label="Amount (Rs)"><input required type="number" min="0.01" step="0.01" autoFocus value={f.amount} onChange={up('amount')} /></Field>
          </div>
          <Field label="Category"><select required value={f.categoryId} onChange={up('categoryId')}>
            <option value="">— choose —</option>{cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
          <Field label="Description"><input required value={f.description} onChange={up('description')} /></Field>
          <Field label="Branch" hint="Shared costs (e.g. head-office rent) are not tied to one branch">
            <select value={f.branchId} disabled={locked} onChange={up('branchId')}>
              {!locked && <option value="">Shared (all branches)</option>}
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </Field>
          {err && <Banner kind="bad">{err}</Banner>}
          <div className="row gap end"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn primary">Save</button></div>
        </form>
      )}
    </Modal>
  )
}

function Categories({ cats, onClose, onChanged }) {
  const [name, setName] = useState('')
  const [err, setErr] = useState('')
  const run = async (fn) => { try { setErr(''); await fn(); await onChanged() } catch (e) { setErr(e.message) } }
  return (
    <Modal title="Expense categories" onClose={onClose}>
      <form className="row gap" onSubmit={(e) => { e.preventDefault(); run(async () => { await api.post('expense-categories', { name }); setName('') }) }}>
        <input className="grow" required placeholder="New category (e.g. Rent)" value={name} onChange={(e) => setName(e.target.value)} />
        <button className="btn primary">Add</button>
      </form>
      {err && <Banner kind="bad">{err}</Banner>}
      <ul className="list">
        {cats.map((c) => (
          <li key={c.id}>
            <span className="grow">{c.name}</span>
            <button className="btn sm" onClick={() => { const n = prompt('Rename category', c.name); if (n) run(() => api.put(`expense-categories/${c.id}`, { name: n })) }}>Rename</button>
            <button className="btn sm danger" onClick={() => confirm(`Delete "${c.name}"?`) && run(() => api.del(`expense-categories/${c.id}`))}>Delete</button>
          </li>
        ))}
        {!cats.length && <li className="muted">No categories yet</li>}
      </ul>
    </Modal>
  )
}
