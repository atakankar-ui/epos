// Sends sales saved on this PC to the shared database, in the background.
// A sale is only marked "sent" when the sale, its lines and its payment are all in.
// Sending the same sale twice is harmless: the database ignores rows it already has.
import { supabase } from './supabase'
import type { Binding, DayCloseRow, PendingOther } from '../../../shared/local'
import type { SaleRecord } from '../../../shared/sale'

export type Link = 'online' | 'offline' | 'signin'

export type SyncStatus = {
  link: Link
  waiting: number
  refused: number
  lastRefusal: string | null
}

type Failure = { kind: 'offline' | 'signin' | 'refused'; message: string }

// What went wrong: no way through (try again next round, mark nothing), the sign-in has run out, or the
// database looked at this record and said no. A server that is merely unwell (500s, "too many
// requests", a gateway timeout) is "no way through": it says nothing about the record.
export function classify(error: { message?: string; code?: string }, status: number): Failure {
  const message = error.message ?? 'Unknown error'
  if (status === 0 || /failed to fetch|fetch failed|networkerror|load failed|aborted|timed out|timeout/i.test(message)) {
    return { kind: 'offline', message }
  }
  if (status === 401 || error.code === 'PGRST301' || error.code === 'PGRST303') return { kind: 'signin', message }
  if (status >= 500 || status === 408 || status === 429) return { kind: 'offline', message }
  return { kind: 'refused', message }
}

async function send(table: string, rows: object[]): Promise<Failure | null> {
  if (rows.length === 0) return null
  const { error, status } = await supabase.from(table).upsert(rows, { onConflict: 'id', ignoreDuplicates: true })
  return error ? classify(error, status) : null
}

// Lines that point at a product since deleted in Retail Aid are refused by the database (the product is
// gone), which would leave the sale half sent for ever. The line keeps its name and barcode, so it is
// sent again with no product behind it: exactly what the database itself does to older lines on a delete.
async function sendLines(table: 'sale_items' | 'refund_items', rows: Array<{ product_id: string | null }>): Promise<Failure | null> {
  const failure = await send(table, rows)
  if (!failure || failure.kind !== 'refused' || !/_product_id_fkey/.test(failure.message)) return failure
  const ids = [...new Set(rows.map((r) => r.product_id).filter((id): id is string => !!id))]
  const { data, error, status } = await supabase.from('products').select('id').in('id', ids)
  if (error) return classify(error, status)
  const there = new Set((data ?? []).map((p: { id: string }) => p.id))
  return send(table, rows.map((r) => (r.product_id && !there.has(r.product_id) ? { ...r, product_id: null } : r)))
}

// Close a day in the database. A closing that changed nothing is only "sent" if the day really is
// closed there. Before v0.20.1 "nothing changed" counted as sent, so a closing that arrived before its
// own opening (or while the sign-in was looking at another shop) was lost, the day stayed open in the
// database for ever, and every later day and sale was refused.
async function closeDay(row: DayCloseRow): Promise<Failure | null> {
  const { id, ...closing } = row
  const { data, error, status } = await supabase.from('day_sessions').update(closing).eq('id', id).is('closed_at', null).select('id')
  if (error) return classify(error, status)
  if (data && data.length > 0) return null
  const check = await supabase.from('day_sessions').select('id, closed_at').eq('id', id).maybeSingle()
  if (check.error) return classify(check.error, check.status)
  if (check.data?.closed_at) return null // closed there already: sent twice, and that is fine
  return { kind: 'refused', message: check.data ? 'The shop\'s records would not close this trading day.' : 'This trading day is not in the shop\'s records yet (is the till\'s sign-in working in a different shop?).' }
}

// The database allows a till one open day. If this till's new day is refused because another is still
// open there, that other day is one of two things, and both are put right here:
//   - a day this till closed long ago whose closing never arrived: send the closing now;
//   - a day this till has never heard of (the PC died with a day open and a backup was put back on a
//     new PC): close it there with no report, since nobody else ever can.
async function clearStuckDay(binding: Binding): Promise<Failure | null> {
  const { data, error, status } = await supabase.from('day_sessions').select('id').eq('till_id', binding.tillId).is('closed_at', null)
  if (error) return classify(error, status)
  for (const stuck of (data ?? []) as Array<{ id: string }>) {
    const mine = await window.till.local.dayForRepair(stuck.id)
    if (mine.known && !mine.close) continue // open here too: it is today, leave it
    const failure = await closeDay(mine.close ?? { id: stuck.id, closed_at: new Date().toISOString(), closed_by: null, counted_cash: null, report: null as never })
    if (failure) return failure
  }
  return null
}

async function sendOther(item: PendingOther, binding: Binding): Promise<Failure | null> {
  switch (item.kind) {
    case 'refund': return (await send('refunds', [item.record.refund])) ?? (await sendLines('refund_items', item.record.items))
    case 'audit': return send('audit_log', [item.record])
    case 'day_open': {
      const failure = await send('day_sessions', [item.record])
      if (!failure || failure.kind !== 'refused' || !/day_sessions_one_open_idx/.test(failure.message)) return failure
      return (await clearStuckDay(binding)) ?? send('day_sessions', [item.record])
    }
    case 'day_close': return closeDay(item.record)
  }
}

async function upload(record: SaleRecord): Promise<Failure | null> {
  return (await send('sales', [record.sale])) ?? (await sendLines('sale_items', record.items)) ?? (await send('payments', record.payments))
}

// With nothing to send, ask the database one small question to see if it is reachable.
async function ping(binding: Binding): Promise<Failure | null> {
  const { error, status } = await supabase.from('tills').select('id').eq('id', binding.tillId).limit(1)
  return error ? classify(error, status) : null
}

// One pass: send what is waiting. Records never refused go first, oldest first; a refused record is tried
// again at most every 5 minutes, so it can never hold up the ones behind it. `force` ("Send and update
// now") tries the refused ones straight away. Returns where things stand.
export async function syncOnce(binding: Binding, force = false): Promise<SyncStatus> {
  const local = window.till.local
  let link: Link = 'online'

  // Without a signed-in session the database would refuse every row; don't even try.
  const { data } = await supabase.auth.getSession()
  if (!data.session) {
    link = navigator.onLine ? 'signin' : 'offline'
  } else {
    // Trading days go first, strictly in the order they happened (open, close, open...). The first one
    // that does not go in stops the queue: sending the next would only be refused too.
    for (const item of await local.pendingOther(50, true, force)) {
      const failure = await sendOther(item, binding)
      if (!failure) { await local.markOtherSynced(item.id); continue }
      if (failure.kind === 'refused') await local.markOtherRefused(item.id, failure.message)
      else link = failure.kind
      break
    }
    const waiting = link === 'online' ? await local.pendingSales(50, force) : []
    if (waiting.length === 0 && link === 'online') {
      const failure = await ping(binding)
      if (failure) link = failure.kind === 'signin' ? 'signin' : failure.kind === 'offline' ? 'offline' : 'online'
    }
    for (const sale of waiting) {
      const failure = await upload(sale.record)
      if (!failure) {
        await local.markSynced(sale.id)
      } else if (failure.kind === 'refused') {
        await local.markRefused(sale.id, failure.message) // kept, tried again in 5 minutes
      } else {
        link = failure.kind
        break // no connection or no sign-in: the rest would fail the same way
      }
    }

    // Then refunds and audit entries, in the order they happened. A log entry about a refund is held back
    // until that refund has gone, so once something has been sent, look again straight away for what it
    // was holding up, rather than leaving it to the next round.
    for (let pass = 0; pass < 5 && link === 'online'; pass++) {
      const items = await local.pendingOther(100, false, force && pass === 0)
      let sent = 0
      for (const item of items) {
        const failure = await sendOther(item, binding)
        if (!failure) {
          await local.markOtherSynced(item.id)
          sent++
        } else if (failure.kind === 'refused') {
          await local.markOtherRefused(item.id, failure.message)
        } else {
          link = failure.kind
          break
        }
      }
      if (sent === 0) break
    }
  }

  const state = await local.getState()
  return { link, waiting: state.waiting, refused: state.refused, lastRefusal: state.lastRefusal }
}
