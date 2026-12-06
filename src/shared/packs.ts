// Pack barcodes: the barcode on a case or multi-pack that sells as several of a product the shop
// already has. Scanning a 6-pack puts 6 of the single item in the basket, at the single price; a
// multi-buy offer ("6 for £5") gives the pack its own price.
import { barcodeKey, type Product } from './products'

export type Pack = {
  id: string
  barcode: string
  productId: string
  quantity: number
}

export const MAX_PACK = 200

export type PackIndex = Map<string, Pack>

export function buildPackIndex(packs: Pack[]): PackIndex {
  const index: PackIndex = new Map()
  for (const pack of packs) index.set(barcodeKey(pack.barcode), pack)
  return index
}

// The product and how many of it a scanned pack barcode stands for, or null when it is not a pack.
export function findPack(index: PackIndex, code: string, productsById: Map<string, Product>): { pack: Pack; product: Product } | null {
  if (!code.trim()) return null
  const pack = index.get(barcodeKey(code))
  const product = pack ? productsById.get(pack.productId) : undefined
  return pack && product ? { pack, product } : null
}

export function checkPack(input: { barcode: string; quantity: number }): void {
  if (!/^\d{6,14}$/.test(input.barcode.trim())) throw new Error('Scan or type the barcode on the pack (6 to 14 digits).')
  if (!Number.isInteger(input.quantity) || input.quantity < 2 || input.quantity > MAX_PACK) throw new Error(`How many are in the pack? Type a number from 2 to ${MAX_PACK}.`)
}
