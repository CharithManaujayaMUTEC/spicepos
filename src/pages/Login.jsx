import { useState } from 'react'
import { api, NetworkError } from '../lib/api.js'
import { useAuth } from '../lib/auth.jsx'
import { Field, Banner } from '../components/ui.jsx'
import { BrandMark } from '../components/Layout.jsx'
import Icon from '../components/Icon.jsx'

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
      <section className="login-hero">
        <div className="brand big"><BrandMark />SpicePOS</div>
        <div>
          <div className="hero-bowls">
            {['001', '004', '015', '009'].map((c) => <img key={c} src={`/products/${c}.svg`} alt="" />)}
          </div>
          <h2 style={{ marginTop: 34 }}>Fresh spice, faster checkout.</h2>
          <p>Sell by weight, scan barcodes, track stock and profit across all your branches - even when the internet drops.</p>
          <div className="hero-badges">
            <span><Icon name="wifioff" size={15} /> Works offline</span>
            <span><Icon name="barcode" size={15} /> Barcode ready</span>
            <span><Icon name="store" size={15} /> Multi-branch</span>
            <span><Icon name="trend" size={15} /> Profit insights</span>
          </div>
        </div>
        <small style={{ opacity: .7 }}>© SpicePOS</small>
      </section>

      <section className="login-side">
        <form className="card pad login" onSubmit={submit}>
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
          {needsSetup === false && <><h2>Welcome back</h2><p className="muted">Sign in to your shop.</p></>}
          {(needsSetup === true || needsSetup === false) && (
            <>
              <Field label="Username"><input required autoFocus autoCapitalize="none" value={f.username} onChange={up('username')} /></Field>
              <Field label="Password" hint={needsSetup ? 'At least 8 characters' : undefined}>
                <input required type="password" value={f.password} onChange={up('password')} />
              </Field>
              {err && <Banner kind="bad">{err}</Banner>}
              <button className="btn primary block lg" disabled={busy}>{busy ? 'Please wait…' : needsSetup ? 'Create & sign in' : 'Sign in'}</button>
            </>
          )}
        </form>
      </section>
    </div>
  )
}
