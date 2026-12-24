// Fetch the shop's whole product list once, so scanning never waits for the internet.
// (Phase 3 keeps this list in a local database on the till PC so it survives with no connection.)
import { supabase } from './supabase'
import { barcodeForms, toProduct, type Product, type ProductRow } from '../../../shared/products'

const PAGE = 1000 // the database hands over at most 1,000 rows per request

const BASE = 'id, name, till_name, barcode, retail_price, vat_rate'
// False once we learn this database has no age column yet (the till works either way).
let ageColumn = true

// One product, asked for by barcode, straight from the shop's records: for a barcode this till's own
// copy does not have yet (a product added on a phone a minute ago). null = the shop has no such product.
export async function fetchByBarcode(orgId: string, code: string): Promise<Product | null> {
  const forms = barcodeForms(code)
  if (forms.length === 0) return null
  const ask = (columns: string) => supabase.from('products').select(columns).eq('org_id', orgId).eq('archived', false).in('barcode', forms).order('id').limit(1)
  let { data, error } = await ask(ageColumn ? `${BASE}, min_age` : BASE)
  if (error && ageColumn && /min_age/.test(error.message)) ({ data, error } = await ask(BASE))
  if (error) throw new Error(error.message)
  const row = (data ?? [])[0] as unknown as ProductRow | undefined
  return row ? toProduct(row) : null
}

export async function loadProducts(onProgress?: (loaded: number) => void): Promise<Product[]> {
  const products: Product[] = []
  // Each page starts after the last id of the one before ("everything after X"), not at a row count:
  // a product added or archived in Retail Aid while the list is coming down cannot make a row be
  // skipped or arrive twice.
  for (let after: string | null = null; ;) {
    let query = supabase
      .from('products')
      .select(ageColumn ? `${BASE}, min_age` : BASE)
      .eq('archived', false)
      .order('id')
      .limit(PAGE)
    if (after) query = query.gt('id', after)
    const { data, error } = await query
    if (error && ageColumn && /min_age/.test(error.message)) {
      ageColumn = false
      return loadProducts(onProgress)
    }
    if (error) throw new Error(error.message)
    const rows = (data ?? []) as unknown as ProductRow[]
    for (const row of rows) products.push(toProduct(row))
    onProgress?.(products.length)
    if (rows.length < PAGE) break
    after = rows[rows.length - 1].id
  }
  return products
}
