import { poundsToPence } from './money'
import { isScaleItem } from './scale'

// A product as the till needs it. Comes from Retail Aid's products table.
export type Product = {
  id: string
  name: string
  barcode: string | null
  pricePence: number | null // null = no selling price set yet
  vatRate: number | null // null = no VAT code set yet
  minAge?: number // set (18, sometimes 16) on things the till must do an age check for
}

// The row shape the database sends.
export type ProductRow = {
  id: string
  name: string
  till_name: string | null
  barcode: string | null
  retail_price: number | string | null
  vat_rate: number | string | null
  min_age?: number | null
}

export function toProduct(row: ProductRow): Product {
  const price = poundsToPence(row.retail_price)
  const rate = row.vat_rate === null || row.vat_rate === '' ? null : Number(row.vat_rate)
  return {
    id: row.id,
    name: (row.till_name && row.till_name.trim()) || row.name,
    barcode: row.barcode && row.barcode.trim() ? row.barcode.trim() : null,
    pricePence: price !== null && price > 0 ? price : null,
    vatRate: rate !== null && Number.isFinite(rate) ? rate : null,
    ...(row.min_age ? { minAge: Number(row.min_age) } : {}),
  }
}

// Scanners and labels disagree about zeros at the front (a 12-digit UPC is the
// same item as its 13-digit form with a 0 in front), so compare without them.
export function barcodeKey(code: string): string {
  const trimmed = code.trim()
  const stripped = trimmed.replace(/^0+/, '')
  return stripped === '' ? trimmed : stripped
}

export type ProductIndex = {
  all: Product[]
  byBarcode: Map<string, Product>
  byScaleItem: Map<string, Product> // products sold by scale label, by the 7 digits their labels start with
  searchText: string[] // lower-case name + barcode, same order as `all`
}

export function buildIndex(products: Product[]): ProductIndex {
  const byBarcode = new Map<string, Product>()
  const byScaleItem = new Map<string, Product>()
  for (const product of products) {
    if (product.barcode) byBarcode.set(barcodeKey(product.barcode), product)
    if (isScaleItem(product.barcode)) byScaleItem.set(product.barcode!.trim(), product)
  }
  return {
    all: products,
    byBarcode,
    byScaleItem,
    searchText: products.map((p) => `${p.name} ${p.barcode ?? ''}`.toLowerCase()),
  }
}

// Every product whose name (or barcode) has all the words typed. For marking many products at once.
export function matchAll(index: ProductIndex, query: string, limit = 2000): Product[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return []
  const out: Product[] = []
  for (let i = 0; i < index.all.length && out.length < limit; i++) {
    if (words.every((w) => index.searchText[i].includes(w))) out.push(index.all[i])
  }
  return out
}

// Other ways the same barcode may have been saved: with or without leading zeros.
export function barcodeForms(code: string): string[] {
  const digits = code.trim()
  if (!/^\d{4,14}$/.test(digits)) return digits ? [digits] : []
  const bare = digits.replace(/^0+/, '') || '0'
  return [...new Set([digits, bare, ...[8, 12, 13, 14].filter((n) => n >= bare.length).map((n) => bare.padStart(n, '0'))])]
}

export function findByBarcode(index: ProductIndex, code: string): Product | null {
  if (!code.trim()) return null
  return index.byBarcode.get(barcodeKey(code)) ?? null
}

// Every word typed must appear somewhere in the name (or barcode). Names that
// start with the first word come first.
export function searchProducts(index: ProductIndex, query: string, limit = 40): Product[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return []
  const starts: Product[] = []
  const rest: Product[] = []
  for (let i = 0; i < index.all.length; i++) {
    const text = index.searchText[i]
    if (!words.every((w) => text.includes(w))) continue
    if (text.startsWith(words[0])) starts.push(index.all[i])
    else rest.push(index.all[i])
    if (starts.length >= limit) break
  }
  return starts.concat(rest).slice(0, limit)
}
