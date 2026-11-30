// Setup: the product buttons on the selling screen, and age-restricted products.
import { useMemo, useState } from 'react'
import { addButton, removeButton, swapButtons } from '../lib/buttons'
import { markAge } from '../lib/productEdit'
import { formatPence } from '../../../shared/money'
import { BUTTON_COLOURS, buttonsOn, nextPosition, tabsOf, type QuickButton } from '../../../shared/buttons'
import { matchAll, searchProducts, type Product, type ProductIndex } from '../../../shared/products'
import type { Binding } from '../../../shared/local'

type Note = { ok: boolean; text: string } | null

function useRunner(onChanged: () => Promise<void>) {
  const [note, setNote] = useState<Note>(null)
  const [busy, setBusy] = useState(false)
  async function run(work: () => Promise<unknown>, done: string) {
    setBusy(true)
    setNote(null)
    try {
      await work()
      await onChanged()
      setNote({ ok: true, text: done })
    } catch (err) { setNote({ ok: false, text: (err as Error).message }) }
    setBusy(false)
  }
  return { note, busy, run }
}

export function ButtonsCard({ binding, buttons, index, online, onChanged }: {
  binding: Binding; buttons: QuickButton[]; index: ProductIndex | null; online: boolean; onChanged: () => Promise<void>
}) {
  const [query, setQuery] = useState('')
  const [product, setProduct] = useState<Product | null>(null)
  const [tab, setTab] = useState('')
  const [colour, setColour] = useState(BUTTON_COLOURS[0])
  const { note, busy, run } = useRunner(onChanged)
  const tabs = tabsOf(buttons)
  const byId = useMemo(() => new Map((index?.all ?? []).map((p) => [p.id, p])), [index])
  const results = useMemo(() => (index && query.trim() && !product ? searchProducts(index, query, 8) : []), [index, product, query])

  function add() {
    if (!product) return
    const name = product.name
    void run(() => addButton(binding, { productId: product.id, tab, colour, position: nextPosition(buttons) }), `${name} added to ${tab.trim()}.`)
      .then(() => { setProduct(null); setQuery('') })
  }

  return (
    <section className="card wide">
      <h2>Product buttons</h2>
      <p className="muted">One-tap buttons on the selling screen for things with no barcode, such as bread, papers and bags. Group them under tabs you name yourself. Every till in the shop shows the same buttons.</p>
      {tabs.length === 0 && <p className="muted">No buttons yet. Until you add some, the till shows every priced product that has no barcode.</p>}
      {tabs.map((name) => {
        const row = buttonsOn(buttons, name, byId)
        return (
          <div key={name}>
            <p className="tab-name">{name}</p>
            <ul className="staff">
              {row.map(({ button, product: p }, i) => (
                <li key={button.id}>
                  <span className="name"><i className="swatch" style={{ background: button.colour }} />{p.name}<small>{p.pricePence === null ? 'asks for a price' : formatPence(p.pricePence)}</small></span>
                  <span className="row3">
                    <button onClick={() => void run(() => swapButtons(button, row[i - 1].button), `${p.name} moved earlier.`)} disabled={busy || !online || i === 0}>Move earlier</button>
                    <button className="danger" onClick={() => void run(() => removeButton(button.id), `${p.name} removed from ${name}.`)} disabled={busy || !online}>Remove</button>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )
      })}

      <h2>Add a button</h2>
      <label>Which product
        {product ? (
          <div className="chips"><button data-testid="button-product" onClick={() => setProduct(null)}>{product.name} ✕</button></div>
        ) : (
          <input data-testid="button-search" placeholder="Type part of a name, then tap the product" value={query} onChange={(e) => setQuery(e.target.value)} />
        )}
      </label>
      {results.length > 0 && (
        <ul className="results">
          {results.map((p) => (
            <li key={p.id}><button onClick={() => setProduct(p)}>
              <span className="name">{p.name}<small>{p.barcode ?? 'no barcode'}</small></span>
              <span className="amount">{p.pricePence === null ? 'No price' : formatPence(p.pricePence)}</span>
            </button></li>
          ))}
        </ul>
      )}
      <label>Tab
        <input data-testid="button-tab" placeholder="for example Bakery" value={tab} maxLength={24} onChange={(e) => setTab(e.target.value)} />
      </label>
      {tabs.length > 0 && <div className="chips">{tabs.map((name) => <button key={name} onClick={() => setTab(name)}>{name}</button>)}</div>}
      <div>
        <p className="muted">Colour</p>
        <div className="swatches">
          {BUTTON_COLOURS.map((c) => <button key={c} aria-label={`Colour ${c}`} className={c === colour ? 'on' : ''} style={{ background: c }} onClick={() => setColour(c)} />)}
        </div>
      </div>
      <div className="bar-buttons">
        <button className="primary" onClick={add} disabled={busy || !online || !product || !tab.trim()}>Add this button</button>
      </div>
      {!online && <p className="muted">Changing buttons needs the internet.</p>}
      {note && <p className={note.ok ? 'good' : 'error'} role="status" data-testid="button-note">{note.text}</p>}
    </section>
  )
}

export function AgeCard({ binding, index, online, onChanged }: { binding: Binding; index: ProductIndex | null; online: boolean; onChanged: () => Promise<void> }) {
  const [query, setQuery] = useState('')
  const { note, busy, run } = useRunner(onChanged)
  const found = useMemo(() => (index ? matchAll(index, query) : []), [index, query])
  const marked = useMemo(() => (index?.all ?? []).filter((p) => p.minAge).length, [index])
  const toMark = found.filter((p) => !p.minAge)
  const toClear = found.filter((p) => p.minAge)

  return (
    <section className="card wide">
      <h2>Age checks</h2>
      <p className="muted">
        The till asks "is the customer old enough?" once per sale when one of these is scanned. {marked.toLocaleString('en-GB')} {marked === 1 ? 'product is' : 'products are'} marked 18+ now.
        To mark many at once, search a word such as vodka, beer, wine, cigarette or vape, check the list, then mark them all.
      </p>
      <label>Find products
        <input data-testid="age-search" placeholder="for example vodka" value={query} onChange={(e) => setQuery(e.target.value)} />
      </label>
      {query.trim() && (
        <>
          <p data-testid="age-found">{found.length.toLocaleString('en-GB')}{found.length >= 2000 ? ' or more' : ''} found: {toClear.length.toLocaleString('en-GB')} already 18+, {toMark.length.toLocaleString('en-GB')} not.</p>
          <ul className="staff short">
            {found.slice(0, 12).map((p) => <li key={p.id}><span className="name">{p.name}<small>{p.minAge ? `${p.minAge}+` : 'no age check'}</small></span></li>)}
            {found.length > 12 && <li className="muted">and {(found.length - 12).toLocaleString('en-GB')} more</li>}
          </ul>
          <div className="bar-buttons">
            <button className="primary" disabled={busy || !online || toMark.length === 0}
              onClick={() => void run(() => markAge(binding, toMark.map((p) => p.id), 18), `${toMark.length.toLocaleString('en-GB')} marked as 18+.`)}>
              Mark these {toMark.length.toLocaleString('en-GB')} as 18+
            </button>
            <button className="danger" disabled={busy || !online || toClear.length === 0}
              onClick={() => void run(() => markAge(binding, toClear.map((p) => p.id), null), `Age check removed from ${toClear.length.toLocaleString('en-GB')}.`)}>
              Remove the age check from {toClear.length.toLocaleString('en-GB')}
            </button>
          </div>
        </>
      )}
      {!online && <p className="muted">Changing age checks needs the internet.</p>}
      {note && <p className={note.ok ? 'good' : 'error'} role="status" data-testid="age-note">{note.text}</p>}
    </section>
  )
}
