// A product name suggested for a new barcode by an outside product list.
export type NameFound = { name: string; source: 'UPCitemdb' | 'Open Food Facts' }

export type LookupApi = {
  // null = nothing found (or no internet, or the shop has outside look-ups switched off)
  name(barcode: string, token: string | null): Promise<NameFound | null>
}

// One tidy line for the till: the brand in front if the name does not already say it, the size on the
// end if the name does not already say it, no line breaks or runs of spaces, at most 80 characters.
export function tidyName(name: unknown, brand?: unknown, size?: unknown): string {
  const clean = (v: unknown) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim() : '')
  let out = clean(name)
  if (!out) return ''
  const firstBrand = clean(brand).split(',')[0].trim()
  if (firstBrand && !out.toLowerCase().includes(firstBrand.toLowerCase())) out = `${firstBrand} ${out}`
  const amount = clean(size)
  if (amount && amount.length <= 12 && !out.toLowerCase().replace(/\s/g, '').includes(amount.toLowerCase().replace(/\s/g, ''))) out = `${out} ${amount}`
  return out.slice(0, 80).trim()
}
