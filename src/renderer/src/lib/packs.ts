// Pack barcodes are kept in the shared database (every till in the shop uses the same ones) with a
// copy on each PC so they work offline. Only a Buyer login can change them.
import { supabase } from './supabase'
import type { Binding } from '../../../shared/local'
import { checkPack, type Pack } from '../../../shared/packs'

type Row = { id: string; barcode: string; product_id: string; quantity: number }

function plain(message: string): Error {
  return new Error(/PGRST205|find the table|does not exist/i.test(message) ? 'Pack barcodes need a database update that has not been applied yet.'
    : /failed to fetch/i.test(message) ? 'No internet. Pack barcodes are saved online, so this needs a connection.'
      : /duplicate key/i.test(message) ? 'That barcode is already saved as a pack.'
        : /row-level security|permission/i.test(message) ? 'Only a Buyer login can change pack barcodes. This till is signed in with a Staff login.' : message)
}

const toPack = (r: Row): Pack => ({ id: r.id, barcode: r.barcode, productId: r.product_id, quantity: r.quantity })

export async function pullPacks(binding: Binding): Promise<Pack[]> {
  const packs: Pack[] = []
  for (let from = 0; ; from += 1000) { // the database hands over at most 1,000 rows per request
    const { data, error } = await supabase.from('pack_barcodes').select('id, barcode, product_id, quantity')
      .eq('org_id', binding.orgId).order('id').range(from, from + 999)
    if (error) throw plain(error.message)
    const rows = (data ?? []) as Row[]
    packs.push(...rows.map(toPack))
    if (rows.length < 1000) break
  }
  await window.till.local.setPacks(packs)
  return packs
}

export async function addPack(binding: Binding, input: { barcode: string; productId: string; quantity: number }): Promise<Pack> {
  checkPack(input)
  const { data, error } = await supabase.from('pack_barcodes')
    .insert({ org_id: binding.orgId, barcode: input.barcode.trim(), product_id: input.productId, quantity: input.quantity }).select('id, barcode, product_id, quantity')
  if (error) throw plain(error.message)
  if (!data?.length) throw new Error('Nothing was saved. Only a Buyer login can add pack barcodes.')
  return toPack(data[0] as Row)
}

export async function removePack(packId: string): Promise<void> {
  const { data, error } = await supabase.from('pack_barcodes').delete().eq('id', packId).select('id')
  if (error) throw plain(error.message)
  if (!data?.length) throw new Error('Nothing was removed. Only a Buyer login can remove pack barcodes.')
}
