// Cash that moves in or out of the drawer without being a sale or a refund:
//   paid out  = cash taken from the drawer to pay for something (the window cleaner, a delivery)
//   cash lift = cash moved from the drawer to the safe during the day
//   cashback  = a customer pays extra on their card and is handed that much in cash
// Each one is written to the audit trail, and the end-of-day report takes them off what should be in the drawer.
import { formatPence } from './money'
import type { AuditRow } from './audit'
import type { ReceiptLine } from './escpos'
import type { SaleRecord } from './sale'

export type CashMoveKind = 'paid_out' | 'cash_lift'

export const CASH_MOVE_WORDS: Record<CashMoveKind, { title: string; done: string }> = {
  paid_out: { title: 'PAID OUT', done: 'Paid out' },
  cash_lift: { title: 'CASH LIFT', done: 'Lifted to the safe' },
}

export const PAID_OUT_REASONS = ['Window cleaner', 'Paid a supplier in cash', 'Shop supplies', 'Staff expenses']
export const CASH_LIFT_REASONS = ['To the safe', 'To the bank']

export const MAX_CASHBACK_PENCE = 10_000 // £100

export type CashMoves = {
  paidOut: { count: number; pence: number }
  lifts: { count: number; pence: number }
  cashback: { count: number; pence: number }
}

const pence = (pounds: number | null | undefined): number => Math.round((pounds ?? 0) * 100)

// Paid outs and lifts come from the audit trail (that is the only place they exist). Cashback comes from
// the sales themselves, so it is right even if its audit entry could not be written.
export function sumCashMoves(audits: AuditRow[], sales: SaleRecord[]): CashMoves {
  const of = (action: string) => {
    const rows = audits.filter((a) => a.action === action)
    return { count: rows.length, pence: rows.reduce((s, a) => s + pence(a.amount), 0) }
  }
  const withCashback = sales.filter((s) => (s.cashbackPence ?? 0) > 0)
  return { paidOut: of('paid_out'), lifts: of('cash_lift'), cashback: { count: withCashback.length, pence: withCashback.reduce((s, r) => s + (r.cashbackPence ?? 0), 0) } }
}

// The slip that goes in the drawer in place of the cash.
export function cashSlip(input: { kind: CashMoveKind; amountPence: number; reason: string | null; shopName: string; tillName: string; by: string | null; at: Date; timeZone?: string }): ReceiptLine[] {
  const when = new Intl.DateTimeFormat('en-GB', {
    day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: input.timeZone,
  }).format(input.at).replace(',', '')
  const lines: ReceiptLine[] = [
    { kind: 'text', text: input.shopName, align: 'centre', bold: true },
    { kind: 'text', text: CASH_MOVE_WORDS[input.kind].title, align: 'centre', bold: true, big: true },
    { kind: 'pair', left: when, right: input.tillName },
    { kind: 'rule' },
    { kind: 'pair', left: 'Cash taken from the drawer', right: formatPence(input.amountPence), bold: true },
  ]
  if (input.reason) lines.push({ kind: 'text', text: `For: ${input.reason}` })
  if (input.by) lines.push({ kind: 'text', text: `Approved by: ${input.by}` })
  lines.push({ kind: 'blank' }, { kind: 'text', text: 'Keep this slip in the drawer.', align: 'centre' })
  return lines
}
