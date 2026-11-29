// Multi-buy offers are kept in the shared database (every till in the shop uses the same ones) with a
// copy on each PC so they work offline. Only a Buyer login can change them.
import { supabase } from './supabase'
import type { Binding } from '../../../shared/local'
import type { Offer } from '../../../shared/offers'

type Row = { id: string; name: string; quantity: number; price: number | string; offer_products: Array<{ product_id: string }> }

function plain(message: string): Error {
  return new Error(/PGRST205|find the table|does not exist/i.test(message) ? 'Offers need a database update that has not been applied yet.'
    : /failed to fetch/i.test(message) ? 'No internet. Offers are saved online, so this needs a connection.'
      : /row-level security|permission/i.test(message) ? 'Only a Buyer login can change offers. This till is signed in with a Staff login.' : message)
}

export async function pullOffers(binding: Binding): Promise<Offer[]> {
  const { data, error } = await supabase.from('offers').select('id, name, quantity, price, offer_products(product_id)')
    .eq('org_id', binding.orgId).eq('active', true).order('created_at')
  if (error) throw plain(error.message)
  const offers = ((data ?? []) as Row[]).map((r) => ({
    id: r.id, name: r.name, quantity: r.quantity, pricePence: Math.round(Number(r.price) * 100), productIds: r.offer_products.map((p) => p.product_id),
  }))
  await window.till.local.setOffers(offers)
  return offers
}

export async function addOffer(binding: Binding, offer: { name: string; quantity: number; pricePence: number; productIds: string[] }): Promise<void> {
  if (!Number.isInteger(offer.quantity) || offer.quantity < 2 || offer.quantity > 99) throw new Error('How many? Type a number from 2 to 99.')
  if (!Number.isInteger(offer.pricePence) || offer.pricePence <= 0) throw new Error('Type the offer price, for example 2.50.')
  if (offer.productIds.length === 0) throw new Error('Choose at least one product for the offer.')
  const { data, error } = await supabase.from('offers')
    .insert({ org_id: binding.orgId, name: offer.name.trim(), quantity: offer.quantity, price: offer.pricePence / 100 }).select('id')
  if (error) throw plain(error.message)
  if (!data?.length) throw new Error('Nothing was saved. Only a Buyer login can add offers.')
  const offerId = (data[0] as { id: string }).id
  const { error: linkError } = await supabase.from('offer_products').insert(offer.productIds.map((product_id) => ({ offer_id: offerId, org_id: binding.orgId, product_id })))
  if (linkError) {
    await supabase.from('offers').delete().eq('id', offerId) // do not leave an offer with no products behind
    throw plain(linkError.message)
  }
}

export async function removeOffer(offerId: string): Promise<void> {
  const { data, error } = await supabase.from('offers').delete().eq('id', offerId).select('id')
  if (error) throw plain(error.message)
  if (!data?.length) throw new Error('Nothing was removed. Only a Buyer login can remove offers.')
}
