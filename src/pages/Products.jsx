import { useMemo, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { api } from '../lib/api.js'
import { db } from '../lib/db.js'
import { pull, useSyncState } from '../lib/sync.js'
import { useAuth } from '../lib/auth.jsx'
import { money } from '../lib/format.js'
import { Modal, Field, PageHead, Banner } from '../components/ui.jsx'
import Icon from '../components/Icon.jsx'
import BarcodeLabels from '../components/BarcodeLabels.jsx'
import { productImg, fileToDataUrl } from '../lib/img.js'

const EMPTY = { code: '', barcode: '', name: '', nameSi: '', categoryId: '', unit: 'kg', price: '', cost: '', reorderLevel: '', image: '', shelfLifeDays: '', expiryAlertDays: '' }

// EAN-13 with the "20" in-store prefix and a valid check digit (for products without a printed barcode).
function genEan13() {
  const d = '20' + String(Math.floor(Math.random() * 1e10)).padStart(10, '0')
  const sum = [...d].reduce((a, c, i) => a + Number(c) * (i % 2 ? 3 : 1), 0)
  return d + ((10 - (sum % 10)) % 10)
}

// Minimal CSV parser (quoted fields, commas, CRLF).
function parseCSV(text) {
  const rows = []
  let row = [], cur = '', q = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++ }
      else if (ch === '"') q = false
      else cur += ch
    } else if (ch === '"') q = true
    else if (ch === ',') { row.push(cur); cur = '' }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      row.push(cur); cur = ''
      if (row.some((c) => c.trim() !== '')) rows.push(row)
      row = []
    } else cur += ch
  }
  row.push(cur)
  if (row.some((c) => c.trim() !== '')) rows.push(row)
  if (!rows.length) return []
  const head = rows[0].map((h) => h.trim().toLowerCase().replace(/\s+/g, '_'))
  return rows.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])))
}

export default function Products() {
  const { can, branchId } = useAuth()
  const sync = useSyncState()
  const manage = can('products.manage') && sync.online
  const products = useLiveQuery(() => db.products.orderBy('code').toArray(), [], [])
  const categories = useLiveQuery(() => db.categories.toArray(), [], [])
  const catName = useMemo(() => new Map(categories.map((c) => [c.id, c.name])), [categories])
  const [q, setQ] = useState('')
  const [edit, setEdit] = useState(null)
  const [catOpen, setCatOpen] = useState(false)
  const [imp, setImp] = useState(null)
  const [msg, setMsg] = useState(null)
  const [sel, setSel] = useState(() => new Set())
  const [labels, setLabels] = useState(null)
  const fileRef = useRef(null)

  const shown = products.filter((p) => {
    const s = q.trim().toLowerCase()
    return !s || [p.name, p.name_si, p.code, p.barcode].some((x) => x && String(x).toLowerCase().includes(s))
  })
  const refresh = () => pull(branchId)
  const allSelected = shown.length > 0 && shown.every((p) => sel.has(p.id))
  const toggle = (id) => setSel((s0) => { const n = new Set(s0); n.has(id) ? n.delete(id) : n.add(id); return n })
  const toggleAll = () => setSel(allSelected ? new Set() : new Set(shown.map((p) => p.id)))
  const selected = products.filter((p) => sel.has(p.id))

  async function remove(p) {
    if (!confirm(`Remove ${p.name}? Past orders keep their history.`)) return
    try { await api.del(`products/${p.id}`); await refresh() } catch (e) { setMsg({ kind: 'bad', text: e.message }) }
  }

  async function onFile(e) {
    const file = e.target.files[0]
    e.target.value = ''
    if (!file) return
    const rows = parseCSV(await file.text())
    if (!rows.length) return setMsg({ kind: 'bad', text: 'No rows found. Expected a header row: code,name,name_si,category,unit,price,cost,barcode,reorder_level' })
    setImp(rows)
  }
  async function doImport() {
    try {
      const r = await api.post('products/import', { rows: imp })
      setMsg({ kind: 'ok', text: `Imported: ${r.created} new, ${r.updated} updated.` })
      setImp(null)
      await refresh()
    } catch (e) { setMsg({ kind: 'bad', text: e.message }); setImp(null) }
  }

  return (
    <>
      <PageHead title="Products" sub={`${products.length} active products`}>
        <input placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="btn" disabled={!products.length} onClick={() => setLabels(selected.length ? selected : shown)}><Icon name="barcode" size={16} /> Print barcodes{selected.length ? ` (${selected.length})` : ''}</button>
        {can('products.manage') && (
          <>
            <button className="btn" disabled={!manage} onClick={() => setCatOpen(true)}>Categories</button>
            <button className="btn" disabled={!manage} onClick={() => fileRef.current.click()}>Import CSV</button>
            <input ref={fileRef} type="file" accept=".csv,text/csv" hidden onChange={onFile} />
            <button className="btn primary" disabled={!manage} onClick={() => setEdit({ ...EMPTY })}><Icon name="plus" size={16} /> Add product</button>
          </>
        )}
      </PageHead>
      {!sync.online && can('products.manage') && <Banner kind="warn">Offline - the catalogue is read-only until the connection returns.</Banner>}
      {msg && <Banner kind={msg.kind}>{msg.text}</Banner>}
      <div className="card table-wrap">
        <table>
          <thead><tr><th style={{ width: 36 }}><input type="checkbox" checked={allSelected} onChange={toggleAll} aria-label="Select all" /></th><th>Product</th><th>Code / barcode</th><th>Category</th><th>Unit</th><th className="r">Price</th><th className="r">Cost</th><th /></tr></thead>
          <tbody>
            {shown.map((p) => (
              <tr key={p.id}>
                <td><input type="checkbox" checked={sel.has(p.id)} onChange={() => toggle(p.id)} aria-label={'Select ' + p.name} /></td>
                <td><div className="row gap"><img className="thumb" src={productImg(p)} alt="" loading="lazy" /><div><b>{p.name}</b>{p.name_si && <div className="muted sm">{p.name_si}</div>}</div></div></td>
                <td><b>{p.code}</b>{p.barcode && <div className="muted sm">{p.barcode}</div>}</td>
                <td>{catName.get(p.category_id) || '—'}</td>
                <td>{p.unit}</td>
                <td className="r">{money(p.price)}</td>
                <td className="r">{money(p.cost)}</td>
                <td className="r nowrap">
                  <button className="icon-btn" title="Print barcode" onClick={() => setLabels([p])}><Icon name="barcode" size={17} /></button>
                  {can('products.manage') && <>
                    <button className="btn sm" disabled={!manage} onClick={() => setEdit({
                      id: p.id, code: p.code, barcode: p.barcode || '', name: p.name, nameSi: p.name_si || '',
                      categoryId: p.category_id || '', unit: p.unit, price: p.price, cost: p.cost, reorderLevel: p.reorder_level, image: p.image || '', shelfLifeDays: p.shelf_life_days ?? '', expiryAlertDays: p.expiry_alert_days ?? '',
                    })}>Edit</button>{' '}
                    <button className="btn sm danger" disabled={!manage} onClick={() => remove(p)}>Remove</button>
                  </>}
                </td>
              </tr>
            ))}
            {!shown.length && <tr><td colSpan="8" className="empty">No products yet. Add one, or import a CSV.</td></tr>}
          </tbody>
        </table>
      </div>
      {edit && <ProductForm initial={edit} categories={categories} onClose={() => setEdit(null)} onSaved={async () => { setEdit(null); await refresh() }} />}
      {labels && <BarcodeLabels products={labels} onClose={() => setLabels(null)} />}
      {catOpen && <Categories categories={categories} onClose={() => setCatOpen(false)} onChanged={refresh} />}
      {imp && (
        <Modal title="Import products" onClose={() => setImp(null)}>
          <p>{imp.length} rows found. Existing products with the same <b>code</b> will be updated; new codes are added; new categories are created automatically.</p>
          <div className="row gap end">
            <button className="btn" onClick={() => setImp(null)}>Cancel</button>
            <button className="btn primary" onClick={doImport}>Import {imp.length} rows</button>
          </div>
        </Modal>
      )}
    </>
  )
}

function ProductForm({ initial, categories, onClose, onSaved }) {
  const [f, setF] = useState(initial)
  const [err, setErr] = useState('')
  const up = (k) => (e) => setF({ ...f, [k]: e.target.value })
  const [imgErr, setImgErr] = useState('')
  async function pickImage(e) {
    const file = e.target.files[0]
    e.target.value = ''
    if (!file) return
    try { setImgErr(''); setF({ ...f, image: await fileToDataUrl(file) }) } catch (e2) { setImgErr(e2.message) }
  }
  async function save(e) {
    e.preventDefault()
    try {
      if (f.id) await api.put(`products/${f.id}`, f)
      else await api.post('products', f)
      await onSaved()
    } catch (e2) { setErr(e2.message) }
  }
  return (
    <Modal title={f.id ? 'Edit product' : 'Add product'} onClose={onClose}>
      <form onSubmit={save}>
        <div className="upload" style={{ marginBottom: 14 }}>
          <img className="thumb" src={productImg(f)} alt="" />
          <div className="grow">
            <b>Product photo</b>
            <div className="row gap wrap" style={{ marginTop: 6 }}>
              <label className="btn sm"><Icon name="upload" size={14} /> {f.image ? 'Change' : 'Upload'}<input type="file" accept="image/*" hidden onChange={pickImage} /></label>
              {f.image && <button type="button" className="btn sm danger" onClick={() => setF({ ...f, image: '' })}>Remove</button>}
            </div>
            {imgErr && <small className="text-bad">{imgErr}</small>}
          </div>
        </div>
        <div className="grid2">
          <Field label="Product code"><input required value={f.code} onChange={up('code')} /></Field>
          <Field label="Barcode" hint="Leave empty to use the product code">
            <div className="row gap"><input className="grow" value={f.barcode} onChange={up('barcode')} />
              <button type="button" className="btn sm" onClick={() => setF({ ...f, barcode: genEan13() })}>Generate</button></div>
          </Field>
        </div>
        <Field label="Name"><input required value={f.name} onChange={up('name')} /></Field>
        <Field label="Sinhala name (optional)"><input value={f.nameSi} onChange={up('nameSi')} /></Field>
        <div className="grid2">
          <Field label="Category">
            <select value={f.categoryId} onChange={up('categoryId')}>
              <option value="">— none —</option>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </Field>
          <Field label="Sold by">
            <select value={f.unit} onChange={up('unit')}><option value="kg">Weight (kg)</option><option value="pcs">Piece</option></select>
          </Field>
        </div>
        <div className="grid3">
          <Field label={`Price per ${f.unit} (Rs)`}><input required type="number" min="0" step="0.01" value={f.price} onChange={up('price')} /></Field>
          <Field label={`Cost per ${f.unit} (Rs)`}><input type="number" min="0" step="0.01" value={f.cost} onChange={up('cost')} /></Field>
          <Field label="Low-stock level"><input type="number" min="0" step="0.001" value={f.reorderLevel} onChange={up('reorderLevel')} /></Field>
        </div>
        <div className="grid2">
          <Field label="Shelf life (days)" hint="How long this product normally lasts. New stock gets this as its default expiry.">
            <input type="number" min="1" step="1" inputMode="numeric" placeholder="e.g. 365" value={f.shelfLifeDays} onChange={up('shelfLifeDays')} />
          </Field>
          <Field label="Warn before expiry (days)" hint="Alert when a batch has this many days left. Empty = 30.">
            <input type="number" min="0" step="1" inputMode="numeric" placeholder="30" value={f.expiryAlertDays} onChange={up('expiryAlertDays')} />
          </Field>
        </div>
        {err && <Banner kind="bad">{err}</Banner>}
        <div className="row gap end"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn primary">Save</button></div>
      </form>
    </Modal>
  )
}

function Categories({ categories, onClose, onChanged }) {
  const [name, setName] = useState('')
  const [err, setErr] = useState('')
  const run = async (fn) => { try { setErr(''); await fn(); await onChanged() } catch (e) { setErr(e.message) } }
  return (
    <Modal title="Categories" onClose={onClose}>
      <form className="row gap" onSubmit={(e) => { e.preventDefault(); run(async () => { await api.post('categories', { name }); setName('') }) }}>
        <input className="grow" required placeholder="New category name" value={name} onChange={(e) => setName(e.target.value)} />
        <button className="btn primary">Add</button>
      </form>
      {err && <Banner kind="bad">{err}</Banner>}
      <ul className="list">
        {categories.map((c) => (
          <li key={c.id}>
            <span className="grow">{c.name}</span>
            <button className="btn sm" onClick={() => { const n = prompt('Rename category', c.name); if (n) run(() => api.put(`categories/${c.id}`, { name: n, sortOrder: c.sort_order })) }}>Rename</button>
            <button className="btn sm danger" onClick={() => confirm(`Delete "${c.name}"? Products keep existing, just uncategorised.`) && run(() => api.del(`categories/${c.id}`))}>Delete</button>
          </li>
        ))}
        {!categories.length && <li className="muted">No categories yet</li>}
      </ul>
    </Modal>
  )
}
