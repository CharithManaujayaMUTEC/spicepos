import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import Icon from './Icon.jsx'
import { useAuth } from '../lib/auth.jsx'
import { useExpiry, expiryLabel } from '../lib/expiry.js'
import { fmtQty } from '../lib/format.js'

// Bell in the top bar: red when batches have expired, amber when some are close to expiring.
export function ExpiryBell() {
  const { can } = useAuth()
  const { rows, expired, soon, total } = useExpiry()
  const [open, setOpen] = useState(false)
  const ref = useRef(null)

  useEffect(() => {
    if (!open) return
    const h = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false) }
    document.addEventListener('mousedown', h)
    document.addEventListener('touchstart', h)
    return () => { document.removeEventListener('mousedown', h); document.removeEventListener('touchstart', h) }
  }, [open])

  const tone = expired.length ? 'bad' : soon.length ? 'warn' : ''
  const list = rows.filter((r) => r.state === 'expired' || r.state === 'soon').slice(0, 8)

  return (
    <div className="bell-wrap" ref={ref}>
      <button className={`bell ${tone}`} onClick={() => setOpen(!open)} aria-label={`Expiry alerts: ${total}`} title="Expiry alerts">
        <Icon name="bell" size={19} />
        {total > 0 && <span className="bell-badge">{total}</span>}
      </button>
      {open && (
        <div className="bell-pop card">
          <div className="row between"><b>Expiry alerts</b><button className="icon-btn" onClick={() => setOpen(false)} aria-label="Close"><Icon name="close" size={16} /></button></div>
          {!list.length && <p className="muted" style={{ margin: '10px 0 2px' }}>Nothing is expired or close to expiring.</p>}
          <ul className="bell-list">
            {list.map((r) => (
              <li key={r.id}>
                <span className={`dot ${r.state === 'expired' ? 'bad' : 'warn'}`} />
                <div className="grow"><b>{r.name}</b><small className="muted">{fmtQty(r.qty_remaining, r.unit)}{r.batch_no ? ` · batch ${r.batch_no}` : ''}</small></div>
                <span className={`pill ${r.state === 'expired' ? 'bad' : 'warn'}`}>{expiryLabel(r.expiry_date)}</span>
              </li>
            ))}
          </ul>
          {total > list.length && <small className="muted">+ {total - list.length} more</small>}
          {can('inventory.view') && <Link className="btn sm block" style={{ marginTop: 10 }} to="/inventory?tab=expiry" onClick={() => setOpen(false)}>Open expiry list</Link>}
        </div>
      )}
    </div>
  )
}

// Persistent banner: expired stock is a hard warning, "expiring soon" can be dismissed for the day.
export function ExpiryBanner() {
  const { can } = useAuth()
  const { expired, soon } = useExpiry()
  const key = `spicepos.expiry-dismissed.${new Date().toDateString()}.${soon.length}`
  const [hidden, setHidden] = useState(() => sessionStorage.getItem(key) === '1')
  useEffect(() => { setHidden(sessionStorage.getItem(key) === '1') }, [key])
  const link = can('inventory.view') ? <Link to="/inventory?tab=expiry">View list</Link> : null

  return (
    <>
      {(expired.length > 0 || soon.length > 0) && (
        <Link className={`exp-strip no-print ${expired.length ? 'bad' : 'warn'}`} to={can('inventory.view') ? '/inventory?tab=expiry' : '#'}>
          <Icon name={expired.length ? 'alert' : 'clock'} size={16} />
          <span>{expired.length > 0 && <b>{expired.length} expired</b>}{expired.length > 0 && soon.length > 0 && ' · '}{soon.length > 0 && <b>{soon.length} expiring soon</b>}</span>
          <span className="grow" /><u>View</u>
        </Link>
      )}
      {expired.length > 0 && (
        <div className="banner bad no-print exp-full">
          <Icon name="alert" size={18} />
          <span><b>{expired.length} batch{expired.length > 1 ? 'es have' : ' has'} expired</b> - expired stock is not sold by the POS. Write it off after removing it from the shelf. {link}</span>
        </div>
      )}
      {soon.length > 0 && !hidden && (
        <div className="banner warn no-print exp-full">
          <Icon name="clock" size={18} />
          <span><b>{soon.length} batch{soon.length > 1 ? 'es are' : ' is'} close to expiring.</b> Sell {soon.length > 1 ? 'them' : 'it'} first. {link}</span>
          <button className="btn sm ghost" onClick={() => { sessionStorage.setItem(key, '1'); setHidden(true) }}>Dismiss</button>
        </div>
      )}
    </>
  )
}
