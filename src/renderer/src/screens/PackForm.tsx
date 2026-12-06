// "This barcode is a pack of something I already sell": choose the product and how many are in the pack.
import { useEffect, useMemo, useState } from 'react'
import { formatPence } from '../../../shared/money'
import { MAX_PACK } from '../../../shared/packs'
import { searchProducts, type Product, type ProductIndex } from '../../../shared/products'

export function PackForm({ barcode, index, online, onSave, onCancel }: {
  barcode: string
  index: ProductIndex
  online: boolean
  onSave: (product: Product, quantity: number) => Promise<void>
  onCancel: () => void
}) {
  const [query, setQuery] = useState('')
  const [product, setProduct] = useState<Product | null>(null)
  const [quantity, setQuantity] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const results = useMemo(() => (query.trim() && !product ? searchProducts(index, query, 6) : []), [index, product, query])
  const qty = Number(quantity)

  // The basket must not hear what is typed here.
  useEffect(() => {
    const quiet = (event: KeyboardEvent) => event.stopPropagation()
    window.addEventListener('keydown', quiet, true)
    return () => window.removeEventListener('keydown', quiet, true)
  }, [])

  async function save() {
    if (!product) return setError('Choose the single product first.')
    if (!(Number.isInteger(qty) && qty >= 2 && qty <= MAX_PACK)) return setError(`How many are in the pack? Type a number from 2 to ${MAX_PACK}.`)
    setBusy(true)
    setError(null)
    try {
      await onSave(product, qty)
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <div className="overlay" role="dialog" aria-label="Pack barcode">
      <div className="tender approval">
        <h2>A pack of a product you already sell</h2>
        <p className="muted">Pack barcode {barcode}. From now on, scanning it puts that many of the single product in the basket.</p>
        {product ? (
          <div className="chips"><button onClick={() => setProduct(null)}>{product.name} ✕</button></div>
        ) : (
          <label>Which single product is inside?
            <input data-testid="pack-search" autoFocus placeholder="Type part of its name" value={query} onChange={(e) => setQuery(e.target.value)} />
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
        <label>How many are in the pack?
          <input data-testid="pack-qty" inputMode="numeric" placeholder="6" maxLength={3} value={quantity} onChange={(e) => setQuantity(e.target.value.replace(/\D/g, ''))} />
          <small className="muted">{product && product.pricePence !== null && qty >= 2 ? `The till will charge ${qty} x ${formatPence(product.pricePence)} = ${formatPence(product.pricePence * qty)}. For a cheaper pack price, add a multi-buy offer in Setup.` : ' '}</small>
        </label>
        {!online && <p className="error">The till is offline. Pack barcodes are saved online, so this has to wait for the internet.</p>}
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary take" onClick={() => void save()} disabled={busy || !online}>{busy ? 'Saving…' : 'Save and sell it'}</button>
        <button onClick={onCancel} disabled={busy}>Cancel</button>
      </div>
    </div>
  )
}
