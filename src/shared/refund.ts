// Turning "give the customer their money back for these lines" into database rows.
import { lineTotalPence, lineVatPence, type Basket } from './basket'
import { vatInside } from './basket'
import type { SaleRecord } from './sale'

export type RefundRow = {
  id: string
  org_id: string
  till_id: string
  day_session_id: string | null
  staff_id: string | null
  approved_by: string | null
  sale_id: string | null // null = refunded without a receipt
  receipt_no: string
  method: 'cash' | 'card'
  total: number
  vat_total: number
  reason: string
  refunded_at: string
}

export type RefundItemRow = {
  id: string
  org_id: string
  refund_id: string
  sale_item_id: string | null
  product_id: string | null
  name: string
  quantity: number
  unit_price: number
  line_total: number
  vat_rate: number
  vat_amount: number
  return_to_stock: boolean
}

export type RefundDraft = { refund: Omit<RefundRow, 'receipt_no'>; items: RefundItemRow[]; originalReceiptNo: string | null }
export type RefundRecord = { refund: RefundRow; items: RefundItemRow[]; originalReceiptNo: string | null }

// How many of each line have already been refunded: sale line id -> quantity.
export type Refunded = Record<string, number>

// What to give back for `qty` more of one sale line when `before` of it have been refunded already.
// The running total is what gets rounded: (what is owed for before + qty) less (what was owed for before).
// So a line of 3 for £10.00 gives back £3.33, £3.34, £3.33 one at a time, and exactly £10.00 in all,
// however it is split. Rounding each part on its own could give a penny more or less than was paid.
export function refundPence(item: { line_total: number; quantity: number; vat_rate: number }, before: number, qty: number): { gross: number; vat: number } {
  const linePence = Math.round(item.line_total * 100)
  const upTo = (n: number) => Math.round((linePence * Math.min(n, item.quantity)) / item.quantity)
  const gross = upTo(before + qty) - upTo(before)
  const vat = vatInside(upTo(before + qty), item.vat_rate) - vatInside(upTo(before), item.vat_rate)
  return { gross, vat }
}

// The total the refund page shows. The same sums as buildRefund, so the screen and the saved refund always agree.
export function refundTotalPence(record: SaleRecord, picks: Record<string, number>, already: Refunded): number {
  return record.items.reduce((sum, item) => sum + (picks[item.id] ? refundPence(item, already[item.id] ?? 0, picks[item.id]).gross : 0), 0)
}

// How much of a sale was paid by card and not yet refunded to a card: a card refund can never be more.
export function cardRefundLimitPence(record: SaleRecord, cardRefundedPence: number): number {
  const paid = record.payments.filter((p) => p.method === 'card').reduce((s, p) => s + Math.round(p.amount * 100), 0)
  return Math.max(0, paid - cardRefundedPence)
}

export function refundable(record: SaleRecord, already: Refunded): Array<{ itemId: string; name: string; unitPence: number; sold: number; left: number }> {
  return record.items.filter((i) => !i.voided).map((i) => ({
    // What was actually paid for one, after any discount on the line.
    itemId: i.id, name: i.name, unitPence: Math.round((i.line_total * 100) / i.quantity), sold: i.quantity,
    left: Math.max(0, i.quantity - (already[i.id] ?? 0)),
  }))
}

export function buildRefund(input: {
  record: SaleRecord
  picks: Record<string, number> // sale line id -> quantity to refund
  already: Refunded
  reason: string
  staffId: string | null
  approvedBy: string | null
  returnToStock: boolean
  method?: 'cash' | 'card' // card = refunded on the shop's card machine, confirmed by the cashier
  orgId: string
  tillId: string
  at: Date
  newId: () => string
}): RefundDraft {
  const { record, picks } = input
  if (!input.reason.trim()) throw new Error('A refund needs a reason.')
  const left = new Map(refundable(record, input.already).map((l) => [l.itemId, l.left]))
  const refundId = input.newId()
  const items: RefundItemRow[] = []
  let totalPence = 0
  let vatPence = 0
  for (const item of record.items) {
    const qty = picks[item.id] ?? 0
    if (qty === 0) continue
    if (!Number.isInteger(qty) || qty < 0) throw new Error('Quantities must be whole numbers.')
    if (qty > (left.get(item.id) ?? 0)) throw new Error(`Only ${left.get(item.id) ?? 0} of "${item.name}" can still be refunded.`)
    // Give back what was paid for these, after any discount or offer: the line's total, shared by quantity.
    const { gross, vat } = refundPence(item, input.already[item.id] ?? 0, qty)
    totalPence += gross
    vatPence += vat
    items.push({
      id: input.newId(), org_id: input.orgId, refund_id: refundId, sale_item_id: item.id, product_id: item.product_id,
      name: item.name, quantity: qty, unit_price: Math.round(gross / qty) / 100, line_total: gross / 100,
      vat_rate: item.vat_rate, vat_amount: vat / 100, return_to_stock: input.returnToStock,
    })
  }
  if (items.length === 0) throw new Error('Choose at least one item to refund.')
  return {
    refund: {
      id: refundId, org_id: input.orgId, till_id: input.tillId, day_session_id: null, staff_id: input.staffId, approved_by: input.approvedBy,
      sale_id: record.sale.id, method: input.method ?? 'cash', total: totalPence / 100, vat_total: vatPence / 100,
      reason: input.reason.trim(), refunded_at: input.at.toISOString(),
    },
    items,
    originalReceiptNo: record.sale.receipt_no,
  }
}

// A refund with no receipt: the returned goods are scanned into the basket like a sale, then refunded
// at today's prices, in cash.
export function buildLooseRefund(input: {
  basket: Basket
  reason: string
  staffId: string | null
  approvedBy: string | null
  returnToStock: boolean
  orgId: string
  tillId: string
  at: Date
  newId: () => string
}): RefundDraft {
  if (!input.reason.trim()) throw new Error('A refund needs a reason.')
  const refundId = input.newId()
  const lines = input.basket.lines.filter((l) => !l.voided)
  if (lines.length === 0) throw new Error('Scan the items being returned first.')
  const items: RefundItemRow[] = lines.map((l) => ({
    id: input.newId(), org_id: input.orgId, refund_id: refundId, sale_item_id: null, product_id: l.productId,
    name: l.name, quantity: l.qty, unit_price: Math.round(lineTotalPence(l) / l.qty) / 100, line_total: lineTotalPence(l) / 100,
    vat_rate: l.vatRate, vat_amount: lineVatPence(l) / 100, return_to_stock: input.returnToStock,
  }))
  return {
    refund: {
      id: refundId, org_id: input.orgId, till_id: input.tillId, day_session_id: null, staff_id: input.staffId, approved_by: input.approvedBy,
      sale_id: null, method: 'cash', total: items.reduce((s, i) => s + Math.round(i.line_total * 100), 0) / 100,
      vat_total: items.reduce((s, i) => s + Math.round(i.vat_amount * 100), 0) / 100,
      reason: input.reason.trim(), refunded_at: input.at.toISOString(),
    },
    items,
    originalReceiptNo: null,
  }
}

export function refundReceiptNumber(prefix: string, seq: number): string {
  return `${prefix}-R${String(seq).padStart(6, '0')}`
}

// "7" typed at this till means this till's receipt 7; a full number is used as it is.
export function normaliseReceiptNo(typed: string, prefix: string): string {
  const t = typed.trim().toUpperCase()
  return /^\d{1,6}$/.test(t) ? `${prefix}-${t.padStart(6, '0')}` : t
}
