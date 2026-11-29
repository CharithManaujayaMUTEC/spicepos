import { useEffect, useState } from 'react'
import { api } from '../lib/api.js'
import { useSyncState } from '../lib/sync.js'
import { useAuth } from '../lib/auth.jsx'
import { fmtDateTime } from '../lib/format.js'
import { Modal, Field, PageHead, Banner, Toggle } from '../components/ui.jsx'

export default function Users() {
  const { can, user: me } = useAuth()
  const sync = useSyncState()
  const [users, setUsers] = useState([])
  const [roles, setRoles] = useState([])
  const [branches, setBranches] = useState([])
  const [edit, setEdit] = useState(null)
  const [err, setErr] = useState('')
  const manage = can('users.manage')

  const load = () => Promise.all([api.get('users'), api.get('roles'), api.get('branches')])
    .then(([u, r, b]) => { setUsers(u); setRoles(r); setBranches(b); setErr('') })
    .catch((e) => setErr(e.message))
  useEffect(() => { if (sync.online) load() }, [sync.online])

  return (
    <>
      <PageHead title="Users" sub="Staff accounts, their role and branch">
        {manage && <button className="btn primary" disabled={!sync.online || !roles.length}
          onClick={() => setEdit({ username: '', fullName: '', password: '', roleId: roles[0]?.id, branchId: '', active: true })}>+ Add user</button>}
      </PageHead>
      {!sync.online && <Banner kind="warn">User management needs an internet connection.</Banner>}
      {err && <Banner kind="bad">{err}</Banner>}
      <div className="card table-wrap">
        <table>
          <thead><tr><th>Name</th><th>Username</th><th>Role</th><th>Branch</th><th>Last sign-in</th><th>Status</th><th /></tr></thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id}>
                <td><b>{u.full_name}</b></td>
                <td>{u.username}</td>
                <td><span className="pill">{u.role_name}</span></td>
                <td>{u.branch_name || 'All branches'}</td>
                <td>{u.last_login ? fmtDateTime(u.last_login) : '—'}</td>
                <td>{u.active ? <span className="pill ok">Active</span> : <span className="pill bad">Disabled</span>}</td>
                <td className="r">{manage && <button className="btn sm" disabled={!sync.online}
                  onClick={() => setEdit({ id: u.id, username: u.username, fullName: u.full_name, password: '', roleId: u.role_id, branchId: u.branch_id || '', active: u.active })}>Edit</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {edit && <UserForm initial={edit} roles={roles} branches={branches} isMe={edit.id === me.id} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load() }} />}
    </>
  )
}

function UserForm({ initial, roles, branches, isMe, onClose, onSaved }) {
  const [f, setF] = useState(initial)
  const [err, setErr] = useState('')
  const up = (k) => (e) => setF({ ...f, [k]: e.target.value })
  async function save(e) {
    e.preventDefault()
    try {
      if (f.id) await api.put(`users/${f.id}`, f)
      else await api.post('users', f)
      onSaved()
    } catch (e2) { setErr(e2.message) }
  }
  return (
    <Modal title={f.id ? 'Edit user' : 'Add user'} onClose={onClose}>
      <form onSubmit={save}>
        <Field label="Full name"><input required value={f.fullName} onChange={up('fullName')} /></Field>
        <Field label="Username"><input required disabled={!!f.id} autoCapitalize="none" value={f.username} onChange={up('username')} /></Field>
        <Field label={f.id ? 'New password (leave blank to keep)' : 'Password'} hint="At least 8 characters">
          <input type="password" required={!f.id} minLength={f.password ? 8 : undefined} value={f.password} onChange={up('password')} />
        </Field>
        <div className="grid2">
          <Field label="Role"><select required value={f.roleId} onChange={up('roleId')}>{roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></Field>
          <Field label="Branch" hint="Restricts the user to one branch">
            <select value={f.branchId} onChange={up('branchId')}><option value="">All branches</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
          </Field>
        </div>
        <div className="row gap"><Toggle checked={f.active} disabled={isMe} onChange={(v) => setF({ ...f, active: v })} /> <span>Account active</span></div>
        {err && <Banner kind="bad">{err}</Banner>}
        <div className="row gap end"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn primary">Save</button></div>
      </form>
    </Modal>
  )
}
