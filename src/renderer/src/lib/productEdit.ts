// Adding a product, or correcting one, from the till. Products belong to the shop's shared list (the
// same one Retail Aid uses), so this needs the internet and changes what every till and phone sees.
import { supabase } from './supabase'
import type { Binding } from '../../../shared/local'
import { toProduct, type Product, type ProductRow } from '../../../shared/products'

export type ProductInput = { name: string; barcode: string | null; pricePence: number; vatRate: 0 | 0.05 | 0.2; minAge?: number | null }

const VAT_CODE: Record<string, string> = { '0.2': '20', '0.05': '5', '0': 'Z' } // the codes Retail Aid already uses
const COLUMNS = 'id, name, till_name, barcode, retail_price, vat_rate'
const WITH_AGE = `${COLUMNS}, min_age`

function plain(message: string): Error {
  return new Error(/failed to fetch/i.test(message) ? 'No internet. Products are saved online, so this needs a connection.'
    : /min_age/i.test(message) ? 'Age checks need a database update that has not been applied yet.'
    : /duplicate key|products_org_barcode_key/i.test(message) ? 'Another product already has this barcode.'
      : /row-level security|permission/i.test(message) ? 'This login is not allowed to change products.' : message)
}

// The sign-in must be acting in this till's shop, or the product would land in the wrong one.
async function checkShop(binding: Binding): Promise<void> {
  const { data, error } = await supabase.rpc('current_org')
  if (error) throw plain(error.message)
  if (data !== binding.orgId) throw new Error(`This till's login is currently working in a different shop in Retail Aid. Switch it back to ${binding.orgName} first.`)
}

function fields(input: ProductInput) {
  if (!input.name.trim()) throw new Error('Type a name.')
  if (!Number.isInteger(input.pricePence) || input.pricePence <= 0) throw new Error('Type a price, for example 1.49.')
  // The age is only mentioned when it was set or cleared on the form, so the till still works on a
  // database that has no age column yet.
  return { name: input.name.trim(), retail_price: input.pricePence / 100, vat_code: VAT_CODE[String(input.vatRate)], ...(input.minAge !== undefined ? { min_age: input.minAge } : {}) }
}

export async function addProduct(binding: Binding, input: ProductInput): Promise<Product> {
  const row = { ...fields(input), barcode: input.barcode, org_id: binding.orgId }
  await checkShop(binding)
  const { data, error } = await supabase.from('products').insert(row).select(input.minAge !== undefined ? WITH_AGE : COLUMNS)
  if (error) throw plain(error.message)
  if (!data?.length) throw new Error('Nothing was saved.')
  return toProduct(data[0] as unknown as ProductRow)
}

// Mark many products as needing an age check (or clear it: null), a few hundred at a time.
export async function markAge(binding: Binding, productIds: string[], minAge: number | null): Promise<number> {
  await checkShop(binding)
  let changed = 0
  for (let from = 0; from < productIds.length; from += 200) {
    const { data, error } = await supabase.from('products').update({ min_age: minAge }).in('id', productIds.slice(from, from + 200)).eq('org_id', binding.orgId).select('id')
    if (error) throw plain(error.message)
    changed += data?.length ?? 0
  }
  if (changed === 0) throw new Error('Nothing was saved.')
  return changed
}

// Set only the VAT rate of a product, leaving its name, price and everything else exactly as they are.
// (fixProduct would also rewrite the name from the till's short name, which a one-tap VAT fix must not do.)
export async function setVat(binding: Binding, productId: string, vatRate: 0 | 0.05 | 0.2): Promise<number> {
  await checkShop(binding)
  const { data, error } = await supabase.from('products').update({ vat_code: VAT_CODE[String(vatRate)] }).eq('id', productId).eq('org_id', binding.orgId).select('id')
  if (error) throw plain(error.message)
  if (!data?.length) throw new Error('Nothing was saved. The product may have been removed.')
  return vatRate
}

export async function fixProduct(binding: Binding, productId: string, input: ProductInput): Promise<Product> {
  // The till shows the "till name" when there is one, so a corrected name is written there too.
  const row = { ...fields(input), till_name: null }
  await checkShop(binding)
  const { data, error } = await supabase.from('products').update(row).eq('id', productId).eq('org_id', binding.orgId).select(input.minAge !== undefined ? WITH_AGE : COLUMNS)
  if (error) throw plain(error.message)
  if (!data?.length) throw new Error('Nothing was saved. The product may have been removed.')
  return toProduct(data[0] as unknown as ProductRow)
}
