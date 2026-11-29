import { useEffect, useState } from 'react'
import { api } from '../lib/api.js'
import { useSyncState } from '../lib/sync.js'
import { PERMISSION_GROUPS } from '../../shared/permissions.js'
import { PageHead, Banner, Field, Toggle } from '../components/ui.jsx'

export default function Roles() {
  const sync = useSyncState()
  const [roles, setRoles] = useState([])
  const [sel, setSel] = useState(null)
  const [draft, setDraft] = useState(null)
  const [msg, setMsg] = useState(null)

  const load = (keep) => api.get('roles').then((r) => {
    setRoles(r)
    const pick = r.find((x) => x.id === (keep || sel)) || r[0]
    setSel(pick?.id || null)
    setDraft(pick ? { ...pick, permissions: [...pick.permissions] } : null)
  }).catch((e) => setMsg({ kind: 'bad', text: e.message }))
  useEffect(() => { if (sync.online) load() }, [sync.online])

  const choose = (r) => { setSel(r.id); setDraft({ ...r, permissions: [...r.permissions] }); setMsg(null) }
  const toggle = (p, on) => setDraft({ ...draft, permissions: on ? [...draft.permissions, p] : draft.permissions.filter((x) => x !== p) })
  const locked = draft?.is_system

  async function save() {
    try {
      if (draft.id) await api.put(`roles/${draft.id}`, draft)
      else { const r = await api.post('roles', draft); draft.id = r.id }
      setMsg({ kind: 'ok', text: 'Role saved' })
      load(draft.id)
    } catch (e) { setMsg({ kind: 'bad', text: e.message }) }
  }
  async function remove() {
    if (!confirm(`Delete role "${draft.name}"?`)) return
    try { await api.del(`roles/${draft.id}`); load(null) } catch (e) { setMsg({ kind: 'bad', text: e.message }) }
  }

  return (
    <>
      <PageHead title="Access management" sub="Define roles and exactly what each role may do">
        <button className="btn primary" disabled={!sync.online} onClick={() => { setSel('new'); setDraft({ name: '', description: '', permissions: [], user_count: 0 }); setMsg(null) }}>+ New role</button>
      </PageHead>
      {!sync.online && <Banner kind="warn">Access management needs an internet connection.</Banner>}
      <div className="roles-layout">
        <div className="card roles-list">
          {roles.map((r) => (
            <button key={r.id} className={`role-item ${sel === r.id ? 'active' : ''}`} onClick={() => choose(r)}>
              <b>{r.name}</b><small>{r.user_count} user(s){r.is_system ? ' · system' : ''}</small>
            </button>
          ))}
          {sel === 'new' && <div className="role-item active"><b>New role</b></div>}
        </div>
        {draft && (
          <div className="card pad grow">
            <div className="grid2">
              <Field label="Role name"><input disabled={locked} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></Field>
              <Field label="Description"><input disabled={locked} value={draft.description || ''} onChange={(e) => setDraft({ ...draft, description: e.target.value })} /></Field>
            </div>
            {locked && <Banner kind="info">The Administrator role always has every permission and cannot be changed.</Banner>}
            {PERMISSION_GROUPS.map((g) => (
              <div key={g.group} className="perm-group">
                <h4>{g.group}</h4>
                {g.items.map(([key, label]) => (
                  <div key={key} className="perm-row">
                    <div><b>{label}</b><small className="muted">{key}</small></div>
                    <Toggle checked={draft.permissions.includes(key)} disabled={locked || !sync.online} onChange={(on) => toggle(key, on)} />
                  </div>
                ))}
              </div>
            ))}
            {msg && <Banner kind={msg.kind}>{msg.text}</Banner>}
            {!locked && (
              <div className="row gap end">
                {draft.id && <button className="btn danger" disabled={!sync.online} onClick={remove}>Delete role</button>}
                <button className="btn primary" disabled={!sync.online || !draft.name.trim()} onClick={save}>Save role</button>
              </div>
            )}
          </div>
        )}
      </div>
    </>
  )
}
