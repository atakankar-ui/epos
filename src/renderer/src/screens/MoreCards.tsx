// Setup: pack barcodes, scale labels, and updates to the till itself.
import { useEffect, useMemo, useState } from 'react'
import { addPack, removePack } from '../lib/packs'
import { formatPence } from '../../../shared/money'
import { MAX_PACK, type Pack } from '../../../shared/packs'
import { findByBarcode, searchProducts, type Product, type ProductIndex } from '../../../shared/products'
import { readScaleLabel, SCALE_FORMATS, type ScaleFormat } from '../../../shared/scale'
import type { UpdateState } from '../../../shared/updates'
import type { Binding } from '../../../shared/local'

export function PacksCard({ binding, packs, index, online, onChanged }: {
  binding: Binding; packs: Pack[]; index: ProductIndex | null; online: boolean; onChanged: () => Promise<void>
}) {
  const [barcode, setBarcode] = useState('')
  const [quantity, setQuantity] = useState('')
  const [query, setQuery] = useState('')
  const [product, setProduct] = useState<Product | null>(null)
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const byId = useMemo(() => new Map((index?.all ?? []).map((p) => [p.id, p])), [index])
  const results = useMemo(() => (index && query.trim() && !product ? searchProducts(index, query, 6) : []), [index, product, query])

  async function run(work: () => Promise<void>, done: string) {
    setBusy(true)
    setNote(null)
    try {
      await work()
      await onChanged()
      setNote({ ok: true, text: done })
    } catch (err) { setNote({ ok: false, text: (err as Error).message }) }
    setBusy(false)
  }

  function add() {
    if (!product) return setNote({ ok: false, text: 'Choose the single product that is inside the pack.' })
    if (index && findByBarcode(index, barcode)) return setNote({ ok: false, text: 'That barcode already belongs to a product, so it cannot also be a pack.' })
    const qty = Number(quantity)
    void run(() => addPack(binding, { barcode, productId: product.id, quantity: qty }).then(() => undefined), `Saved: ${barcode.trim()} sells as ${qty} x ${product.name} on every till.`)
      .then(() => { setBarcode(''); setQuantity(''); setProduct(null) })
  }

  return (
    <section className="card wide">
      <h2>Pack barcodes</h2>
      <p className="muted">For the barcode on a case or multi-pack of something you already sell singly. Scanning the pack puts that many singles in the basket, at the single price. To give the pack a cheaper price, add a multi-buy offer ("6 for £5") on the single product. You can also add a pack at the till: scan it, and choose "It is a pack".</p>
      <ul className="staff">
        {packs.slice(0, 200).map((p) => (
          <li key={p.id}>
            <span className="name">{p.quantity} x {byId.get(p.productId)?.name ?? 'a removed product'}<small>{p.barcode}</small></span>
            <button className="danger" onClick={() => void run(() => removePack(p.id), 'Pack barcode removed.')} disabled={busy || !online}>Remove</button>
          </li>
        ))}
        {packs.length === 0 && <li className="muted">No pack barcodes yet.</li>}
        {packs.length > 200 && <li className="muted">And {packs.length - 200} more.</li>}
      </ul>

      <h2>Add a pack barcode</h2>
      <div className="add-offer">
        <label>Barcode on the pack<input data-testid="pack-barcode" inputMode="numeric" value={barcode} maxLength={14} onChange={(e) => setBarcode(e.target.value.replace(/\D/g, ''))} /></label>
        <label>How many inside<input data-testid="pack-count" inputMode="numeric" placeholder="6" value={quantity} maxLength={3} onChange={(e) => setQuantity(e.target.value.replace(/\D/g, ''))} /></label>
      </div>
      {product ? (
        <div className="chips"><button onClick={() => setProduct(null)}>{product.name} ✕</button></div>
      ) : (
        <label>The single product inside
          <input data-testid="pack-product" placeholder="Type part of a name, then tap the product" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
      )}
      {results.length > 0 && (
        <ul className="results">
          {results.map((p) => (
            <li key={p.id}><button onClick={() => { setProduct(p); setQuery('') }}>
              <span className="name">{p.name}<small>{p.barcode ?? 'no barcode'}</small></span>
              <span className="amount">{p.pricePence === null ? 'No price' : formatPence(p.pricePence)}</span>
            </button></li>
          ))}
        </ul>
      )}
      <div className="bar-buttons">
        <button className="primary" onClick={add} disabled={busy || !online || !barcode || !(Number(quantity) >= 2 && Number(quantity) <= MAX_PACK)}>Add this pack</button>
      </div>
      {!online && <p className="muted">Changing pack barcodes needs the internet.</p>}
      {note && <p className={note.ok ? 'good' : 'error'} role="status" data-testid="pack-note">{note.text}</p>}
    </section>
  )
}

export function ScaleCard({ index }: { index: ProductIndex | null }) {
  const [format, setFormat] = useState<ScaleFormat>('off')
  const [sample, setSample] = useState('')
  useEffect(() => { void window.till.local.getScale().then(setFormat) }, [])

  function choose(next: ScaleFormat) {
    setFormat(next)
    void window.till.local.setScale(next)
  }

  const label = readScaleLabel(sample, format)
  const product = label && index ? index.byScaleItem.get(label.item) : undefined

  return (
    <section className="card wide">
      <h2>Scale and deli labels</h2>
      <p className="muted">For labels printed by the shop's own scale or deli counter, where the barcode starts with 2 (or 02) and has the price inside it. The till reads the price from the label. This is set on each till PC. Leave it off if the shop has no such labels.</p>
      <div className="reasons">
        {SCALE_FORMATS.map((f) => <button key={f.format} className={format === f.format ? 'tab on' : 'tab'} onClick={() => choose(f.format)}>{f.label}</button>)}
      </div>
      {format !== 'off' && (
        <>
          <label>Check a label: scan or type one here
            <input data-testid="scale-sample" inputMode="numeric" maxLength={13} value={sample} onChange={(e) => setSample(e.target.value.replace(/\D/g, ''))} />
          </label>
          {sample.length >= 12 && (
            <p className={label ? 'good' : 'error'} role="status" data-testid="scale-note">
              {label
                ? `The till reads this as ${formatPence(label.pricePence)}, item ${label.item}${product ? `: ${product.name}` : '. No product has this item number yet: scan the label on the selling screen and choose "Add it as a new product".'}`
                : 'That is not a scale label the till can read. Check the digits, or try the other setting.'}
            </p>
          )}
          <p className="muted">Does the price the till reads match the price printed on the label? If not, try the other setting.</p>
        </>
      )}
    </section>
  )
}

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'not yet')

export function updateWords(update: UpdateState, version: string): string {
  switch (update.state) {
    case 'off': return update.reason
    case 'idle': return update.checkedAt ? `This till is up to date (v${version}). Last looked: ${when(update.checkedAt)}.` : `Version ${version}. The till looks for a newer version by itself.`
    case 'checking': return 'Looking for a newer version…'
    case 'downloading': return `Downloading version ${update.version} in the background (${update.percent}%). You can keep selling.`
    case 'ready': return `Version ${update.version} is ready. It goes in by itself the next time the till is closed, or press the button to do it now (about a minute).`
    case 'error': return `Could not look for an update: ${update.message}`
  }
}

export function UpdateCard({ waiting }: { waiting: number }) {
  const [update, setUpdate] = useState<UpdateState | null>(null)
  const [version, setVersion] = useState('')
  const [confirm, setConfirm] = useState(false)

  useEffect(() => {
    void window.till.appInfo().then((info) => setVersion(info.version))
    const read = () => void window.till.updates.status().then(setUpdate)
    read()
    const timer = setInterval(read, 3000)
    return () => clearInterval(timer)
  }, [])

  if (!update) return null
  return (
    <section className="card wide">
      <h2>Updates</h2>
      <p className={update.state === 'error' ? 'error' : update.state === 'ready' ? 'good' : 'muted'} role="status" data-testid="update-note">{updateWords(update, version)}</p>
      <div className="bar-buttons">
        {(update.state === 'idle' || update.state === 'error') && <button onClick={() => void window.till.updates.check().then(setUpdate)}>Look for an update now</button>}
        {update.state === 'ready' && !confirm && <button className="primary" onClick={() => setConfirm(true)}>Update now</button>}
        {update.state === 'ready' && confirm && (
          <>
            <button className="primary" onClick={() => void window.till.updates.install()}>Yes, close the till and update</button>
            <button onClick={() => setConfirm(false)}>Not now</button>
          </>
        )}
      </div>
      {update.state === 'ready' && confirm && <p className="muted">The till closes, updates and opens again by itself. {waiting > 0 ? `The ${waiting} records waiting to send are kept safe and go afterwards.` : 'Nothing is lost.'}</p>}
    </section>
  )
}
