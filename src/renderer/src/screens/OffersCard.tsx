// Setup: multi-buy offers ("3 for £2.50", or any 3 from a group of products).
import { useMemo, useState } from 'react'
import { addOffer, removeOffer } from '../lib/offers'
import { formatPence, typedPounds } from '../../../shared/money'
import { offerName, type Offer } from '../../../shared/offers'
import { searchProducts, type Product, type ProductIndex } from '../../../shared/products'
import type { Binding } from '../../../shared/local'

export function OffersCard({ binding, offers, index, online, onChanged }: {
  binding: Binding; offers: Offer[]; index: ProductIndex | null; online: boolean; onChanged: () => Promise<void>
}) {
  const [quantity, setQuantity] = useState('3')
  const [price, setPrice] = useState('')
  const [query, setQuery] = useState('')
  const [chosen, setChosen] = useState<Product[]>([])
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  const results = useMemo(() => (index && query.trim() ? searchProducts(index, query, 8).filter((p) => !chosen.some((c) => c.id === p.id)) : []), [chosen, index, query])
  const byId = useMemo(() => new Map((index?.all ?? []).map((p) => [p.id, p])), [index])
  const pence = typedPounds(price)
  const qty = Number(quantity)
  const normal = chosen.length > 0 && chosen.every((p) => p.pricePence !== null) ? Math.max(...chosen.map((p) => p.pricePence!)) * qty : null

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
    if (pence === null) return setNote({ ok: false, text: 'Type the offer price in pounds, for example 2.50.' })
    const name = offerName(qty, pence)
    void run(() => addOffer(binding, { name, quantity: qty, pricePence: pence, productIds: chosen.map((p) => p.id) }), `Offer added: ${name}. Every till in the shop will use it.`)
      .then(() => { setChosen([]); setPrice(''); setQuery('') })
  }

  return (
    <section className="card wide">
      <h2>Multi-buy offers</h2>
      <p className="muted">"3 for £2.50" on one product, or mix and match: choose several products and any 3 of them make a set. For buy one get one free, make it 2 for the price of one. The till takes the saving off by itself.</p>
      <ul className="staff">
        {offers.map((o) => (
          <li key={o.id}>
            <span className="name">{o.name}<small>{o.productIds.map((id) => byId.get(id)?.name ?? 'a removed product').slice(0, 4).join(', ')}{o.productIds.length > 4 ? ` and ${o.productIds.length - 4} more` : ''}</small></span>
            <button className="danger" onClick={() => void run(() => removeOffer(o.id), `${o.name} removed.`)} disabled={busy || !online}>Remove</button>
          </li>
        ))}
        {offers.length === 0 && <li className="muted">No offers yet.</li>}
      </ul>

      <h2>Add an offer</h2>
      <div className="add-offer">
        <label>How many<input data-testid="offer-qty" inputMode="numeric" value={quantity} maxLength={2} onChange={(e) => setQuantity(e.target.value.replace(/\D/g, ''))} /></label>
        <label>For this price (pounds)<input data-testid="offer-price" inputMode="decimal" placeholder="2.50" value={price} onChange={(e) => setPrice(e.target.value)} /></label>
      </div>
      <label>Which products
        <input data-testid="offer-search" placeholder="Type part of a name, then tap the product" value={query} onChange={(e) => setQuery(e.target.value)} />
      </label>
      {results.length > 0 && (
        <ul className="results">
          {results.map((p) => (
            <li key={p.id}><button onClick={() => { setChosen([...chosen, p]); setQuery('') }}>
              <span className="name">{p.name}<small>{p.barcode ?? 'no barcode'}</small></span>
              <span className="amount">{p.pricePence === null ? 'No price' : formatPence(p.pricePence)}</span>
            </button></li>
          ))}
        </ul>
      )}
      {chosen.length > 0 && (
        <div className="chips" data-testid="offer-chosen">
          {chosen.map((p) => <button key={p.id} onClick={() => setChosen(chosen.filter((c) => c.id !== p.id))}>{p.name} ✕</button>)}
        </div>
      )}
      {pence !== null && qty >= 2 && chosen.length > 0 && (
        <p className={normal !== null && pence >= normal ? 'error' : 'muted'} data-testid="offer-summary">
          {chosen.length === 1 ? `Any ${qty} of ${chosen[0].name}` : `Any ${qty} from these ${chosen.length} products`} for {formatPence(pence)}
          {normal !== null && (pence >= normal ? `. That is not cheaper than buying ${qty} at the normal price (${formatPence(normal)}), so it would never apply.` : `, instead of up to ${formatPence(normal)}.`)}
        </p>
      )}
      <div className="bar-buttons">
        <button className="primary" onClick={add} disabled={busy || !online || chosen.length === 0 || !(qty >= 2)}>Add this offer</button>
      </div>
      {!online && <p className="muted">Changing offers needs the internet.</p>}
      {note && <p className={note.ok ? 'good' : 'error'} role="status" data-testid="offer-note">{note.text}</p>}
    </section>
  )
}
