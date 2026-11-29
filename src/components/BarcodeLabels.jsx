import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import JsBarcode from 'jsbarcode'
import { Modal, Field } from './ui.jsx'
import Icon from './Icon.jsx'
import { money } from '../lib/format.js'

// Label presets. "roll" sizes print one label per page (thermal label printers);
// the A4 preset fills a sheet of sticky labels.
const SIZES = {
  '50x30': { label: 'Roll label 50 × 30 mm', w: '50mm', h: '30mm', page: '@page{size:50mm 30mm;margin:0}', roll: true },
  '40x25': { label: 'Roll label 40 × 25 mm', w: '40mm', h: '25mm', page: '@page{size:40mm 25mm;margin:0}', roll: true },
  a4: { label: 'A4 sheet (3 columns)', w: '62mm', h: '34mm', page: '@page{size:A4;margin:8mm}', roll: false },
}

// The value a scanner will read back: the barcode if the product has one, else its code.
export const barcodeValue = (p) => String(p.barcode || p.code)

function BarcodeSvg({ value }) {
  const ref = useRef(null)
  useEffect(() => {
    try {
      JsBarcode(ref.current, value, { format: 'CODE128', width: 2, height: 46, displayValue: true, fontSize: 14, margin: 0, textMargin: 2 })
    } catch { /* value not encodable */ }
  }, [value])
  return <svg ref={ref} />
}

function Label({ p, price }) {
  return (
    <div className="label">
      <div className="l-name">{p.name}</div>
      {p.name_si && <div className="l-si">{p.name_si}</div>}
      <BarcodeSvg value={barcodeValue(p)} />
      {price && <div className="l-price">{money(p.price)} / {p.unit}</div>}
    </div>
  )
}

export default function BarcodeLabels({ products, onClose }) {
  const [copies, setCopies] = useState(1)
  const [size, setSize] = useState('50x30')
  const [price, setPrice] = useState(true)
  const sz = SIZES[size]
  const n = Math.max(1, Math.min(100, Number(copies) || 1))
  const all = products.flatMap((p) => Array.from({ length: n }, () => p))

  function doPrint() {
    const style = document.createElement('style')
    style.textContent = sz.page
    document.head.appendChild(style)
    document.body.classList.add('printing-labels')
    const cleanup = () => {
      document.body.classList.remove('printing-labels')
      style.remove()
      window.removeEventListener('afterprint', cleanup)
    }
    window.addEventListener('afterprint', cleanup)
    setTimeout(() => window.print(), 60)
  }

  return (
    <Modal title={`Print barcodes · ${products.length} product${products.length > 1 ? 's' : ''}`} onClose={onClose} wide>
      <div className="grid3">
        <Field label="Label size">
          <select value={size} onChange={(e) => setSize(e.target.value)}>
            {Object.entries(SIZES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
          </select>
        </Field>
        <Field label="Copies of each"><input type="number" min="1" max="100" value={copies} onChange={(e) => setCopies(e.target.value)} /></Field>
        <Field label="Options"><label className="check" style={{ height: 42 }}><input type="checkbox" checked={price} onChange={(e) => setPrice(e.target.checked)} /> Show price on label</label></Field>
      </div>
      <p className="muted sm" style={{ marginTop: -4 }}>
        Labels use <b>Code 128</b>, readable by any USB or Bluetooth scanner. Products without a barcode use their product code, so scanning it adds the item in the POS.
        Choose your label printer in the print dialog and turn off headers/margins.
      </p>
      <div className="label-preview">
        {all.slice(0, 24).map((p, i) => <Label key={i} p={p} price={price} />)}
      </div>
      {all.length > 24 && <p className="muted sm">Preview shows the first 24 of {all.length} labels.</p>}
      <div className="row gap end">
        <button className="btn" onClick={onClose}>Close</button>
        <button className="btn primary" onClick={doPrint}><Icon name="print" size={16} /> Print {all.length} label{all.length > 1 ? 's' : ''}</button>
      </div>

      {createPortal(
        <div className={`labels-print ${sz.roll ? 'roll' : 'sheet'}`} style={{ '--lw': sz.w, '--lh': sz.h }}>
          {all.map((p, i) => <Label key={i} p={p} price={price} />)}
        </div>,
        document.body,
      )}
    </Modal>
  )
}
