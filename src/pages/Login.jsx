import { useState } from 'react'
import { api, NetworkError } from '../lib/api.js'
import { useAuth } from '../lib/auth.jsx'
import { Field, Banner } from '../components/ui.jsx'

export default function Login({ needsSetup, onSetupDone }) {
  const { saveSession } = useAuth()
  const [f, setF] = useState({ fullName: '', username: '', password: '', branchName: '', branchCode: '' })
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const up = (k) => (e) => setF({ ...f, [k]: e.target.value })

  async function submit(e) {
    e.preventDefault()
    setErr('')
    setBusy(true)
    try {
      const res = needsSetup === true
        ? await api.post('setup', f, { auth: false })
        : await api.post('auth/login', { username: f.username, password: f.password }, { auth: false })
      if (needsSetup === true) onSetupDone()
      saveSession(res.token, res.user)
    } catch (e2) {
      setErr(e2 instanceof NetworkError ? 'No connection. The first sign-in on a device needs internet.' : e2.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="login-wrap">
      <form className="card pad login" onSubmit={submit}>
        <div className="brand big"><span className="logo">🌿</span><b>SpicePOS</b></div>
        {needsSetup === null && <p className="muted">Connecting…</p>}
        {needsSetup === 'offline' && <Banner kind="warn">Server unreachable. Check your connection.</Banner>}
        {needsSetup === true && (
          <>
            <h2>Welcome - first-time setup</h2>
            <p className="muted">Create the administrator account and your first branch. You can add more branches, roles and users afterwards.</p>
            <Field label="Your full name"><input required value={f.fullName} onChange={up('fullName')} /></Field>
            <div className="grid2">
              <Field label="First branch name"><input required value={f.branchName} onChange={up('branchName')} /></Field>
              <Field label="Branch code" hint="Used on receipts, e.g. B1"><input required maxLength={6} value={f.branchCode} onChange={up('branchCode')} /></Field>
            </div>
          </>
        )}
        {needsSetup === false && <h2>Sign in</h2>}
        {(needsSetup === true || needsSetup === false) && (
          <>
            <Field label="Username"><input required autoFocus autoCapitalize="none" value={f.username} onChange={up('username')} /></Field>
            <Field label="Password" hint={needsSetup ? 'At least 8 characters' : undefined}>
              <input required type="password" value={f.password} onChange={up('password')} />
            </Field>
            {err && <Banner kind="bad">{err}</Banner>}
            <button className="btn primary block" disabled={busy}>{busy ? 'Please wait…' : needsSetup ? 'Create & sign in' : 'Sign in'}</button>
          </>
        )}
      </form>
    </div>
  )
}
