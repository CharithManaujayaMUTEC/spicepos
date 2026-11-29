import { useEffect, useState } from 'react'
import { api } from '../lib/api.js'
import { useSyncState, syncNow } from '../lib/sync.js'
import { Modal, Field, PageHead, Banner, Toggle } from '../components/ui.jsx'

export default function Branches() {
  const sync = useSyncState()
  const [rows, setRows] = useState([])
  const [edit, setEdit] = useState(null)
  const [err, setErr] = useState('')
  const load = () => api.get('branches').then(setRows).catch((e) => setErr(e.message))
  useEffect(() => { if (sync.online) load() }, [sync.online])

  async function save(e) {
    e.preventDefault()
    try {
      if (edit.id) await api.put(`branches/${edit.id}`, edit)
      else await api.post('branches', edit)
      setEdit(null); setErr(''); await load(); syncNow()
    } catch (e2) { setErr(e2.message) }
  }
  const up = (k) => (e) => setEdit({ ...edit, [k]: e.target.value })

  return (
    <>
      <PageHead title="Branches" sub="Each branch keeps its own stock and sales">
        <button className="btn primary" disabled={!sync.online} onClick={() => { setErr(''); setEdit({ code: '', name: '', address: '', phone: '', active: true }) }}>+ Add branch</button>
      </PageHead>
      {err && !edit && <Banner kind="bad">{err}</Banner>}
      <div className="card table-wrap">
        <table>
          <thead><tr><th>Code</th><th>Name</th><th>Address</th><th>Phone</th><th>Status</th><th /></tr></thead>
          <tbody>
            {rows.map((b) => (
              <tr key={b.id}>
                <td><b>{b.code}</b></td><td>{b.name}</td><td>{b.address || '—'}</td><td>{b.phone || '—'}</td>
                <td>{b.active ? <span className="pill ok">Active</span> : <span className="pill bad">Closed</span>}</td>
                <td className="r"><button className="btn sm" disabled={!sync.online} onClick={() => { setErr(''); setEdit({ ...b, address: b.address || '', phone: b.phone || '' }) }}>Edit</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {edit && (
        <Modal title={edit.id ? 'Edit branch' : 'Add branch'} onClose={() => setEdit(null)}>
          <form onSubmit={save}>
            <div className="grid2">
              <Field label="Code" hint="Printed on receipts"><input required maxLength={6} value={edit.code} onChange={up('code')} /></Field>
              <Field label="Name"><input required value={edit.name} onChange={up('name')} /></Field>
            </div>
            <Field label="Address"><input value={edit.address} onChange={up('address')} /></Field>
            <Field label="Phone"><input value={edit.phone} onChange={up('phone')} /></Field>
            {edit.id && <div className="row gap"><Toggle checked={edit.active} onChange={(v) => setEdit({ ...edit, active: v })} /> <span>Branch active</span></div>}
            {err && <Banner kind="bad">{err}</Banner>}
            <div className="row gap end"><button type="button" className="btn" onClick={() => setEdit(null)}>Cancel</button><button className="btn primary">Save</button></div>
          </form>
        </Modal>
      )}
    </>
  )
}
