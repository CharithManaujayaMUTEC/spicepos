import { useState } from 'react'
import { Modal } from './ui.jsx'
import Icon from './Icon.jsx'
import { money, fmtQty, fmtDateTime } from '../lib/format.js'

// Thermal-printer friendly receipt (58/80 mm). Printing uses the browser/OS print
// dialog, so it works with a Bluetooth printer on Android or a USB printer on Windows.
// A printer-driven cash drawer (RJ11) opens automatically when the printer prints.
export default function Receipt({ order, branch, onClose, onDrawer }) {
  const [opened, setOpened] = useState(false)
  return (
    <Modal title={order.title || 'Receipt'} onClose={onClose}>
      <div className="receipt-print">
        <div className="r-center"><b className="r-title">SpicePOS</b></div>
        <div className="r-center">{branch?.name}</div>
        {branch?.address && <div className="r-center">{branch.address}</div>}
        {branch?.phone && <div className="r-center">{branch.phone}</div>}
        <hr />
        <div>No: {order.receipt_no}{order.__amend ? ' (add-on)' : ''}</div>
        <div>{fmtDateTime(order.created_at)}</div>
        {order.cashier && <div>Cashier: {order.cashier}</div>}
        <hr />
        {order.items.map((i, k) => (
          <div key={k} className="r-line">
            <div>{i.name}{Number(i.returned_qty) > 0 ? ` (returned ${fmtQty(i.returned_qty, i.unit)})` : ''}</div>
            <div className="r-row">
              <span>{fmtQty(i.qty, i.unit)} × {Number(i.unit_price ?? i.unitPrice).toFixed(2)}</span>
              <span>{Number(i.line_total ?? i.lineTotal).toFixed(2)}</span>
            </div>
          </div>
        ))}
        <hr />
        <div className="r-row"><span>Subtotal</span><span>{Number(order.subtotal).toFixed(2)}</span></div>
        {Number(order.discount) > 0 && <div className="r-row"><span>Discount</span><span>-{Number(order.discount).toFixed(2)}</span></div>}
        <div className="r-row r-total"><span>TOTAL</span><span>{money(order.total)}</span></div>
        {Number(order.returned_total) > 0 && <div className="r-row"><span>Refunded</span><span>-{Number(order.returned_total).toFixed(2)}</span></div>}
        {Number(order.returned_total) > 0 && <div className="r-row r-total"><span>NET</span><span>{money(Number(order.total) - Number(order.returned_total))}</span></div>}
        <div className="r-row"><span>Paid ({order.payment_method})</span><span>{Number(order.tendered ?? order.total).toFixed(2)}</span></div>
        {order.change_due != null && <div className="r-row"><span>Change</span><span>{Number(order.change_due).toFixed(2)}</span></div>}
        {order.status === 'void' && <div className="r-center"><b>*** VOID ***</b></div>}
        <hr />
        <div className="r-center">Thank you! Come again.</div>
      </div>
      <div className="row gap end no-print receipt-actions" style={{ marginTop: 14, flexWrap: "wrap" }}>
        {onDrawer && <button className="btn soft" onClick={async () => { await onDrawer(); setOpened(true) }}><Icon name="cash" size={16} /> {opened ? 'Drawer opened' : 'Open cash drawer'}</button>}
        <button className="btn" onClick={onClose}>Close</button>
        <button className="btn primary" onClick={() => window.print()}><Icon name="print" size={16} /> Print</button>
      </div>
    </Modal>
  )
}
