// Labels printed by a shop's own scale or deli counter. The barcode holds a short item number and
// the price of that pack, so every label is different but they all belong to one product.
//
// Two layouts cover almost every UK scale. Both are 13 digits and start with 2 (or 02):
//   'price4'  PP IIIII V PPPP C   prefix, 5-digit item, a check digit for the price, price in pence (up to £99.99)
//   'price5'  PP IIIII PPPPP C    prefix, 5-digit item, price in pence (up to £999.99)
// C is the usual barcode check digit. The till only reads the price; it does not work out weights.
export type ScaleFormat = 'off' | 'price4' | 'price5'

export const SCALE_FORMATS: Array<{ format: ScaleFormat; label: string }> = [
  { format: 'off', label: 'Off: the shop has no scale labels' },
  { format: 'price4', label: 'Price in the last 4 digits (most UK scales)' },
  { format: 'price5', label: 'Price in the last 5 digits' },
]

export type ScaleLabel = {
  item: string // the first 7 digits: what the product's barcode is saved as
  pricePence: number
}

// The last digit of a 13-digit barcode is worked out from the other twelve.
export function ean13CheckOk(code: string): boolean {
  if (!/^\d{13}$/.test(code)) return false
  let sum = 0
  for (let i = 0; i < 12; i++) sum += Number(code[i]) * (i % 2 === 0 ? 1 : 3)
  return (10 - (sum % 10)) % 10 === Number(code[12])
}

// Scanners sometimes drop the 0 at the front of an "02…" label and send 12 digits.
function thirteen(code: string): string {
  const digits = code.trim()
  return /^2\d{11}$/.test(digits) ? `0${digits}` : digits
}

// What a scanned label says, or null when it is not a scale label (or scale labels are switched off).
export function readScaleLabel(code: string, format: ScaleFormat): ScaleLabel | null {
  if (format === 'off') return null
  const full = thirteen(code)
  if (!/^(02|2\d)\d{11}$/.test(full) || !ean13CheckOk(full)) return null
  const pricePence = Number(format === 'price4' ? full.slice(8, 12) : full.slice(7, 12))
  if (pricePence <= 0) return null
  return { item: full.slice(0, 7), pricePence }
}

// True for a barcode that names a scale item rather than one fixed pack: the 7 digits a label starts with.
export function isScaleItem(barcode: string | null): boolean {
  return !!barcode && /^(02|2\d)\d{5}$/.test(barcode.trim())
}
