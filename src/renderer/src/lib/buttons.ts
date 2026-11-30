// Product buttons are kept in the shared database (every till in the shop shows the same ones) with a
// copy on each PC so they work offline. Only a Buyer login can change them.
import { supabase } from './supabase'
import type { Binding } from '../../../shared/local'
import type { QuickButton } from '../../../shared/buttons'

type Row = { id: string; product_id: string; tab: string; colour: string; position: number }

function plain(message: string): Error {
  return new Error(/PGRST205|find the table|does not exist/i.test(message) ? 'Product buttons need a database update that has not been applied yet.'
    : /failed to fetch/i.test(message) ? 'No internet. Product buttons are saved online, so this needs a connection.'
      : /duplicate key/i.test(message) ? 'That product is already on that tab.'
        : /row-level security|permission/i.test(message) ? 'Only a Buyer login can change product buttons. This till is signed in with a Staff login.' : message)
}

export async function pullButtons(binding: Binding): Promise<QuickButton[]> {
  const { data, error } = await supabase.from('quick_buttons').select('id, product_id, tab, colour, position').eq('org_id', binding.orgId).order('position')
  if (error) throw plain(error.message)
  const buttons = ((data ?? []) as Row[]).map((r) => ({ id: r.id, productId: r.product_id, tab: r.tab, colour: r.colour, position: r.position }))
  await window.till.local.setButtons(buttons)
  return buttons
}

export async function addButton(binding: Binding, button: { productId: string; tab: string; colour: string; position: number }): Promise<void> {
  if (!button.tab.trim()) throw new Error('Type a name for the tab, for example Bakery.')
  const { data, error } = await supabase.from('quick_buttons')
    .insert({ org_id: binding.orgId, product_id: button.productId, tab: button.tab.trim(), colour: button.colour, position: button.position }).select('id')
  if (error) throw plain(error.message)
  if (!data?.length) throw new Error('Nothing was saved. Only a Buyer login can add product buttons.')
}

export async function removeButton(buttonId: string): Promise<void> {
  const { data, error } = await supabase.from('quick_buttons').delete().eq('id', buttonId).select('id')
  if (error) throw plain(error.message)
  if (!data?.length) throw new Error('Nothing was removed. Only a Buyer login can remove product buttons.')
}

// Swap two buttons' places (used by "Move earlier").
export async function swapButtons(a: QuickButton, b: QuickButton): Promise<void> {
  for (const [id, position] of [[a.id, b.position], [b.id, a.position]] as Array<[string, number]>) {
    const { data, error } = await supabase.from('quick_buttons').update({ position }).eq('id', id).select('id')
    if (error) throw plain(error.message)
    if (!data?.length) throw new Error('Nothing was saved. Only a Buyer login can move product buttons.')
  }
}
