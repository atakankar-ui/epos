// The shapes passed between the screen and the till PC's own storage.
import type { Product } from './products'
import type { Basket } from './basket'
import type { Offer } from './offers'
import type { QuickButton } from './buttons'
import type { Pack } from './packs'
import type { ScaleFormat } from './scale'
import type { SaleDraft, SaleRecord } from './sale'
import type { RefundDraft, RefundRecord, Refunded } from './refund'
import type { AuditRow } from './audit'
import type { Staff } from './staff'
import type { DayInfo, Report } from './report'

// A sale put to one side while the next customer is served. Kept on the PC, so it survives a restart.
export const MAX_PARKED = 20
export type ParkedSale = { id: string; basket: Basket; parkedAt: string; staffId: string | null }

// Everything that happened in one trading day on this till.
export type DayData = { day: DayInfo; sales: SaleRecord[]; refunds: RefundRecord[]; audits: AuditRow[] }

// What is sent to the database for a trading day.
export type DayOpenRow = { id: string; org_id: string; till_id: string; z_number: number; opened_at: string; opened_by: string | null; opening_float: number }
export type DayCloseRow = { id: string; closed_at: string; closed_by: string | null; counted_cash: number | null; report: Report }

// Which shop and which till this PC is. Saved on the PC so the till opens with no internet.
export type Binding = {
  orgId: string
  orgName: string
  userId: string
  email: string
  tillId: string
  tillName: string
  receiptPrefix: string
}

export type LocalState = {
  binding: Binding | null
  productCount: number
  productsSyncedAt: string | null
  waiting: number // sales saved here, not yet sent to the database
  refused: number // of those, how many the database turned down on the last try
  lastRefusal: string | null
  lastSentAt: string | null // when anything last reached the shop's database
}

export type PendingSale = { id: string; record: SaleRecord }

// Refunds and audit entries waiting to be sent, in the order they happened.
export type PendingOther =
  | { id: string; kind: 'refund'; record: RefundRecord }
  | { id: string; kind: 'audit'; record: AuditRow }
  | { id: string; kind: 'day_open'; record: DayOpenRow }
  | { id: string; kind: 'day_close'; record: DayCloseRow }

export type LocalApi = {
  getState(): Promise<LocalState>
  bind(binding: Binding): Promise<void>
  unbind(): Promise<void>
  getProducts(): Promise<Product[]>
  replaceProducts(products: Product[]): Promise<void>
  upsertProduct(product: Product): Promise<void> // one product added or changed at the till
  // logs = log entries written in the same step as the sale (cashback)
  saveSale(draft: SaleDraft, logs?: AuditRow[]): Promise<{ receiptNo: string; saleId: string }>
  // force = also offer records refused in the last 5 minutes ("Send and update now")
  pendingSales(limit: number, force?: boolean): Promise<PendingSale[]>
  markSynced(id: string): Promise<void>
  markRefused(id: string, reason: string): Promise<void>
  // staff, refunds and the audit trail
  getStaff(): Promise<Staff[]>
  setStaff(staff: Staff[]): Promise<void>
  logAudit(row: AuditRow): Promise<void>
  // log = the refund's log entry, written in the same step: both are saved or neither is
  saveRefund(draft: RefundDraft, log?: AuditRow): Promise<{ receiptNo: string; refundId: string }>
  cardRefundedHere(saleId: string, onlyUnsent: boolean): Promise<number> // pence already refunded to a card for this sale, on this till
  findSale(receiptNo: string): Promise<SaleRecord | null>
  recentSales(limit: number): Promise<SaleRecord[]>
  refundedHere(saleId: string, onlyUnsent: boolean): Promise<Refunded>
  // onlyDays = the trading-day queue (openings and closings, strictly in order) instead of refunds and log entries
  pendingOther(limit: number, onlyDays?: boolean, force?: boolean): Promise<PendingOther[]>
  dayForRepair(dayId: string): Promise<{ known: boolean; close: DayCloseRow | null }>
  markOtherSynced(id: string): Promise<void>
  markOtherRefused(id: string, reason: string): Promise<void>
  // trading days and reports
  currentDay(): Promise<DayInfo | null>
  openDay(input: { id: string; openedBy: string | null; floatPence: number; at: string }): Promise<DayInfo>
  closeDay(input: { id: string; closedBy: string | null; countedPence: number | null; at: string; report: Report }, log?: AuditRow): Promise<DayInfo>
  dayData(dayId: string): Promise<DayData>
  listDays(limit: number): Promise<DayInfo[]>
  topProductIds(limit: number): Promise<string[]> // most sold on this till, best first
  getButtons(): Promise<QuickButton[]>
  setButtons(buttons: QuickButton[]): Promise<void>
  getOffers(): Promise<Offer[]>
  setOffers(offers: Offer[]): Promise<void>
  getPacks(): Promise<Pack[]>
  setPacks(packs: Pack[]): Promise<void>
  // How this shop's scale labels hold their price. Kept per PC, like the printer settings.
  getScale(): Promise<ScaleFormat>
  setScale(format: ScaleFormat): Promise<void>
  getParked(): Promise<ParkedSale[]>
  setParked(parked: ParkedSale[]): Promise<void>
}
