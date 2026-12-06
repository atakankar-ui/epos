// The form for adding a product at the till, or correcting one.
import { useEffect, useState } from 'react'
import { formatPence, typedPounds } from '../../../shared/money'
import type { Product } from '../../../shared/products'
import type { ProductInput } from '../lib/productEdit'

const RATES: Array<{ rate: ProductInput['vatRate']; label: string }> = [
  { rate: 0.2, label: '20% (most things)' },
  { rate: 0.05, label: '5%' },
  { rate: 0, label: '0% (most food)' },
]

export function ProductForm({ title, barcode, product, online, onSave, onCancel, note, startPence }: {
  title: string
  barcode: string | null
  product?: Product // set when correcting an existing product
  online: boolean
  onSave: (input: ProductInput) => Promise<void>
  onCancel: () => void
  note?: string // extra words under the barcode
  startPence?: number // a price to start the form with
}) {
  const [name, setName] = useState(product?.name ?? '')
  const [price, setPrice] = useState(product?.pricePence ? (product.pricePence / 100).toFixed(2) : startPence ? (startPence / 100).toFixed(2) : '')
  const [vatRate, setVatRate] = useState<ProductInput['vatRate'] | null>(product?.vatRate === 0.2 || product?.vatRate === 0.05 || product?.vatRate === 0 ? product.vatRate : null)
  const [ageCheck, setAgeCheck] = useState(!!product?.minAge)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const pence = typedPounds(price)

  // The basket must not hear what is typed here.
  useEffect(() => {
    const quiet = (event: KeyboardEvent) => event.stopPropagation()
    window.addEventListener('keydown', quiet, true)
    return () => window.removeEventListener('keydown', quiet, true)
  }, [])

  async function save() {
    if (!name.trim()) return setError('Type a name.')
    if (pence === null) return setError('Type the price in pounds, for example 1.49.')
    if (vatRate === null) return setError('Choose the VAT rate.')
    setBusy(true)
    setError(null)
    try {
      // Only mention the age when it is being set or cleared, so an untouched form changes nothing about it.
      const minAge = ageCheck ? product?.minAge ?? 18 : product?.minAge ? null : undefined
      await onSave({ name, barcode, pricePence: pence, vatRate, ...(minAge !== undefined ? { minAge } : {}) })
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <div className="overlay" role="dialog" aria-label={title}>
      <div className="tender approval">
        <h2>{title}</h2>
        {barcode && <p className="muted">Barcode {barcode}</p>}
        {note && <p className="muted">{note}</p>}
        <label>Name<input data-testid="product-name" autoFocus value={name} maxLength={80} onChange={(e) => setName(e.target.value)} /></label>
        <label>Price in pounds, VAT included
          <input data-testid="product-price" inputMode="decimal" placeholder="1.49" value={price} onChange={(e) => setPrice(e.target.value)} />
          <small className="muted">{pence !== null ? `The till will charge ${formatPence(pence)}.` : ' '}</small>
        </label>
        <div>
          <p className="muted">VAT rate</p>
          <div className="quick three">
            {RATES.map((r) => <button key={r.rate} className={vatRate === r.rate ? 'tab on' : 'tab'} onClick={() => setVatRate(r.rate)}>{r.label}</button>)}
          </div>
        </div>
        <label className="tick"><input type="checkbox" data-testid="product-age" checked={ageCheck} onChange={(e) => setAgeCheck(e.target.checked)} />Needs an age check (18+): alcohol, tobacco, vapes, lottery</label>
        {!online && <p className="error">The till is offline. Products are saved online, so this has to wait for the internet.</p>}
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary take" onClick={() => void save()} disabled={busy || !online}>{busy ? 'Saving…' : product ? 'Save the changes' : 'Save and sell it'}</button>
        <button onClick={onCancel} disabled={busy}>Cancel</button>
      </div>
    </div>
  )
}
