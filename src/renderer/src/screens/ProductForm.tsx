// The form for adding a product at the till, or correcting one.
import { useEffect, useRef, useState } from 'react'
import { formatPence, typedPrice } from '../../../shared/money'
import type { Product } from '../../../shared/products'
import type { ProductInput } from '../lib/productEdit'

const BIG_PRICE_PENCE = 10_000 // £100: almost always a slip in a corner shop, so it is pointed out (never refused)

const RATES: Array<{ rate: ProductInput['vatRate']; label: string }> = [
  { rate: 0.2, label: '20% (most things)' },
  { rate: 0.05, label: '5%' },
  { rate: 0, label: '0% (most food)' },
]

export function ProductForm({ title, barcode, product, online, onSave, onCancel, note, startPence, findName }: {
  title: string
  barcode: string | null
  product?: Product // set when correcting an existing product
  online: boolean
  onSave: (input: ProductInput) => Promise<void>
  onCancel: () => void
  note?: string // extra words under the barcode
  startPence?: number // a price to start the form with
  // Ask the outside product lists what this barcode is called (new products only). null = nothing found.
  findName?: (barcode: string) => Promise<{ name: string; source: string } | null>
}) {
  const [name, setName] = useState(product?.name ?? '')
  const [price, setPrice] = useState(product?.pricePence ? String(product.pricePence) : startPence ? String(startPence) : '')
  const [vatRate, setVatRate] = useState<ProductInput['vatRate'] | null>(product?.vatRate === 0.2 || product?.vatRate === 0.05 || product?.vatRate === 0 ? product.vatRate : null)
  const [ageCheck, setAgeCheck] = useState(!!product?.minAge)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const pence = typedPrice(price)

  // A new barcode: ask what it is called while the person is looking at the form. The name is only
  // filled in if the box is still empty when the answer comes, so it never overwrites what was typed.
  const [found, setFound] = useState<'looking' | 'none' | string | null>(null)
  const typedName = useRef(false)
  useEffect(() => {
    if (product || !barcode || !online || !findName) return
    let live = true
    setFound('looking')
    findName(barcode).then((hit) => {
      if (!live) return
      if (!hit) return setFound('none')
      if (!typedName.current) { setName(hit.name); setFound(hit.source) } else setFound(null)
    }, () => { if (live) setFound('none') })
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // The basket must not hear what is typed here.
  useEffect(() => {
    const quiet = (event: KeyboardEvent) => event.stopPropagation()
    window.addEventListener('keydown', quiet, true)
    return () => window.removeEventListener('keydown', quiet, true)
  }, [])

  async function save() {
    if (!name.trim()) return setError('Type a name.')
    if (pence === null) return setError('Type the price in pence, for example 149 for £1.49.')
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
        <label>Name<input data-testid="product-name" autoFocus value={name} maxLength={80} onChange={(e) => { typedName.current = true; setName(e.target.value) }} />
          {found === 'looking' ? <small className="muted" data-testid="name-lookup">Looking this barcode up…</small>
            : found === 'none' ? <small className="muted" data-testid="name-lookup">Not found in the product lists. Type the name.</small>
              : found ? <small className="good" data-testid="name-lookup">Name found in {found}. Check it, and change it if it is not right.</small> : null}
        </label>
        <label>Price in pence, VAT included (like the keypad: 175 is £1.75)
          <input data-testid="product-price" inputMode="numeric" placeholder="149" value={price} onChange={(e) => setPrice(e.target.value)} />
          <small className={pence !== null && pence >= BIG_PRICE_PENCE ? 'error' : 'muted'} data-testid="price-says">{pence !== null ? `The till will charge ${formatPence(pence)}.${pence >= BIG_PRICE_PENCE ? ' That is a lot for one item: check it.' : ''}` : ' '}</small>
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
