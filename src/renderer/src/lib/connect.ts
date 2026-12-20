// Connecting a till PC to its shop (done once, needs internet), and keeping its
// copy of the products fresh afterwards.
import { supabase } from './supabase'
import { loadShop, type ShopInfo } from './shop'
import { loadProducts } from './products'
import type { Binding } from '../../../shared/local'

export const STAFF_LOGIN = 'This is a Staff login. A till has to be connected with a Buyer login (the owner\'s or a manager\'s Retail Aid sign-in). Sign out, then sign in with one.'

// Register this PC as the shop's next till: "Till 1" / T1, "Till 2" / T2 ...
async function registerTill(): Promise<{ id: string; name: string; receipt_prefix: string }> {
  const { data: existing, error } = await supabase.from('tills').select('name, receipt_prefix')
  if (error) throw new Error(error.message)
  const names = new Set((existing ?? []).map((t) => t.name))
  const prefixes = new Set((existing ?? []).map((t) => t.receipt_prefix))
  let n = 1
  while (names.has(`Till ${n}`) || prefixes.has(`T${n}`)) n++
  const { data, error: insertError } = await supabase
    .from('tills')
    .insert({ name: `Till ${n}`, receipt_prefix: `T${n}` })
    .select('id, name, receipt_prefix')
    .single()
  if (insertError) throw new Error(insertError.message)
  return data
}

type NewTill = { id: string; name: string; receipt_prefix: string }
// A till row can never be deleted, so one that has been registered is remembered until this PC is
// connected: pressing "Try again" after a failed download (or restarting the till half-way) carries on
// with the same till, not a new one.
const HALF_DONE = 'till.halfConnected'
function halfDone(orgId: string): NewTill | null {
  try {
    const saved = JSON.parse(localStorage.getItem(HALF_DONE) ?? 'null') as { orgId: string; till: NewTill } | null
    return saved && saved.orgId === orgId && saved.till?.id ? saved.till : null
  } catch {
    return null
  }
}

// Which shop this sign-in is working in. Shown to the person before anything is registered.
export { loadShop as findShop }

export async function connectTill(shop: ShopInfo, userId: string, email: string, onProgress: (text: string) => void): Promise<Binding> {
  // A till signs in with a Buyer login. A Staff login cannot see the shop's till staff, and (from the
  // database rules of December 2026) cannot save sales either, so say so before anything is registered.
  if (shop.role !== 'buyer') throw new Error(STAFF_LOGIN)
  onProgress('Registering this till…')
  // The sign-in must still be working in the shop that was confirmed on screen.
  const now = await loadShop(userId)
  if (now.id !== shop.id) throw new Error(`This sign-in is now working in a different shop (${now.name}). Sign out and start again.`)
  const till = halfDone(shop.id) ?? (await registerTill())
  try { localStorage.setItem(HALF_DONE, JSON.stringify({ orgId: shop.id, till })) } catch { /* only a convenience */ }
  const binding: Binding = {
    orgId: shop.id, orgName: shop.name, userId, email,
    tillId: till.id, tillName: till.name, receiptPrefix: till.receipt_prefix,
  }
  onProgress('Downloading products…')
  const products = await loadProducts((n) => onProgress(`Downloading products… ${n.toLocaleString('en-GB')}`))
  await window.till.local.replaceProducts(products)
  await window.till.local.bind(binding)
  try { localStorage.removeItem(HALF_DONE) } catch { /* nothing to do */ }
  return binding
}

// Fetch the latest products and prices into the local copy. Returns false (and changes
// nothing) if the sign-in is currently acting in a different shop: its products must
// never be mixed into this till.
export async function refreshProducts(binding: Binding): Promise<boolean> {
  const { data: orgId, error } = await supabase.rpc('current_org')
  if (error) throw new Error(error.message)
  if (orgId !== binding.orgId) return false
  const products = await loadProducts()
  await window.till.local.replaceProducts(products)
  return true
}
