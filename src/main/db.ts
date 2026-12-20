// The till PC's own storage: a small SQLite database file in the app's data folder.
// It holds the shop this till belongs to, a copy of the products, and every sale made
// here. A sale is written to this file BEFORE anything else happens, so a power cut or
// lost connection cannot lose it.
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { Product } from '../shared/products'
import type { Binding, DayCloseRow, DayData, DayOpenRow, LocalState, ParkedSale, PendingOther, PendingSale } from '../shared/local'
import type { DayInfo, Report } from '../shared/report'
import { refundReceiptNumber, type RefundDraft, type RefundRecord, type Refunded } from '../shared/refund'
import type { AuditRow } from '../shared/audit'
import type { Staff } from '../shared/staff'
import type { Offer } from '../shared/offers'
import type { Pack } from '../shared/packs'
import type { QuickButton } from '../shared/buttons'
import { withReceipt, type SaleDraft, type SaleRecord } from '../shared/sale'

// A record the database refused is tried again at most this often (it used to be every 15 seconds).
export const RETRY_REFUSED_MS = 5 * 60_000

// A refused record is due again when it was never tried, 5 minutes have passed, someone forced it, or its
// "last tried" time is in the future (the PC clock was wrong and has been put back).
const RETRY_RULE = '(last_error is null or ? = 1 or last_tried_at is null or last_tried_at <= ? or last_tried_at > ?)'

export const BACKUP_NAME = /^till-\d{4}-\d{2}-\d{2}\.sqlite$/

export function backupName(now = new Date()): string {
  return `till-${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}.sqlite`
}

// Keep the newest `keep` backups in a folder; older ones go. Only files with a backup's exact name are touched.
export function thinBackups(folder: string, keep = 14): void {
  const old = readdirSync(folder).filter((name) => BACKUP_NAME.test(name)).sort().reverse().slice(keep)
  for (const name of old) rmSync(join(folder, name), { force: true })
}

export class LocalDb {
  private db: DatabaseSync
  readonly file: string

  constructor(file: string, options: { readOnly?: boolean } = {}) {
    this.file = file
    this.db = new DatabaseSync(file, options.readOnly ? { readOnly: true } : {})
    if (options.readOnly) return // looking inside a backup: change nothing
    // If the file turns out to be damaged, let go of it before saying so. On Windows an open file is
    // locked: a damaged file still held here could not be moved aside or replaced by a backup.
    try {
      this.setUp()
    } catch (err) {
      try { this.db.close() } catch { /* already closed */ }
      throw err
    }
  }

  private setUp(): void {
    // WAL + FULL: once a save returns, it is on the disk.
    this.db.exec(`
      pragma journal_mode = wal;
      pragma synchronous = full;
      create table if not exists meta (key text primary key, value text not null);
      create table if not exists products (
        id text primary key, name text not null, barcode text, price_pence integer, vat_rate real
      );
      create table if not exists sales (
        id text primary key,
        receipt_seq integer not null,
        payload text not null,
        created_at text not null,
        synced_at text,
        attempts integer not null default 0,
        last_error text
      );
      create index if not exists sales_waiting on sales (receipt_seq) where synced_at is null;
      -- Refunds and audit entries, in the order they happened. Only ever added to.
      create table if not exists outbox (
        seq integer primary key autoincrement,
        id text not null unique,
        kind text not null,
        payload text not null,
        created_at text not null,
        synced_at text,
        last_error text
      );
      create index if not exists outbox_waiting on outbox (seq) where synced_at is null;
      -- Trading days on this till. At most one is open (closed_at is null).
      create table if not exists days (id text primary key, z_number integer not null, opened_at text not null, closed_at text, payload text not null);
    `)
    // Tills installed before age checks existed have a products table without the age column: add it.
    const columns = this.db.prepare('pragma table_info(products)').all() as Array<{ name: string }>
    if (!columns.some((c) => c.name === 'min_age')) this.db.exec('alter table products add column min_age integer')
    // v0.20.0: when a refused record was last tried, so it is not tried again every 15 seconds.
    this.addColumn('sales', 'last_tried_at', 'text')
    this.addColumn('outbox', 'attempts', 'integer not null default 0')
    this.addColumn('outbox', 'last_tried_at', 'text')
    this.keepFast()
  }

  // v0.20.0: stay fast after a year of sales. The receipt number and the trading day used to be dug out
  // of each sale's JSON on every look-up, and "Most sold" re-read every sale ever made after each one.
  // Now there is a small index beside the sales (`sale_index`) and a running tally (`sold`), filled in
  // once for a till that already has sales.
  //
  // The index is its own small table on purpose. Adding columns to `sales` itself would mean rewriting
  // every sale (about 1 KB each) on the first start: 17 seconds for a year of sales on a slow disk.
  // This way the sales are only read, once, and a few megabytes are written.
  private keepFast(): void {
    this.addColumn('outbox', 'day_id', 'text') // refunds: the trading day
    this.addColumn('outbox', 'at', 'text') // log entries: when it happened
    this.db.exec(`
      create table if not exists sale_index (sale_id text primary key, receipt_no text not null, day_id text, receipt_seq integer not null) without rowid;
      create table if not exists sold (product_id text primary key, quantity real not null);
      create index if not exists outbox_day on outbox (kind, day_id);
      create index if not exists outbox_at on outbox (kind, at);
    `)
    // A till rolled back to an older version and forward again has sales the index never heard of (the
    // old version did not keep it up). Two quick counts say so, and the fill-in below runs again.
    const counts = this.db.prepare('select (select count(*) from sales) as sales, (select count(*) from sale_index) as indexed').get() as { sales: number; indexed: number }
    if (this.getMeta('fast_columns') !== '2' || counts.sales !== counts.indexed) {
      this.transaction(() => {
        this.db.exec(`
          delete from sale_index;
          delete from sold;
          update outbox set day_id = json_extract(payload, '$.refund.day_session_id') where kind = 'refund';
          update outbox set at = json_extract(payload, '$.occurred_at') where kind = 'audit' and at is null;
        `)
        const index = this.db.prepare('insert into sale_index (sale_id, receipt_no, day_id, receipt_seq) values (?, ?, ?, ?)')
        const page = this.db.prepare('select rowid as n, payload from sales where rowid > ? order by rowid limit 2000')
        const tally = new Map<string, number>()
        for (let after = 0; ;) {
          const rows = page.all(after) as Array<{ n: number; payload: string }>
          if (rows.length === 0) break
          for (const row of rows) {
            // One unreadable sale must not stop the till from starting: it is left out of the index
            // (it stays in the file, and is still sent).
            try {
              const record = JSON.parse(row.payload) as SaleRecord
              index.run(record.sale.id, record.sale.receipt_no, record.sale.day_session_id, record.sale.receipt_seq)
              for (const item of record.items) if (item.product_id && !item.voided) tally.set(item.product_id, (tally.get(item.product_id) ?? 0) + item.quantity)
            } catch { /* skipped */ }
          }
          after = rows[rows.length - 1].n
        }
        const sold = this.db.prepare('insert into sold (product_id, quantity) values (?, ?)')
        for (const [product, quantity] of tally) sold.run(product, quantity)
        this.setMeta('fast_columns', '2')
      })
    }
    // The look-up indexes are made after the fill-in: building them once is quicker than keeping them up as it goes.
    this.db.exec(`
      create index if not exists sale_index_receipt on sale_index (receipt_no);
      create index if not exists sale_index_day on sale_index (day_id, receipt_seq);
    `)
  }

  private addColumn(table: 'sales' | 'outbox' | 'products', column: string, type: string): boolean {
    const columns = this.db.prepare(`pragma table_info(${table})`).all() as Array<{ name: string }>
    if (columns.some((c) => c.name === column)) return false
    this.db.exec(`alter table ${table} add column ${column} ${type}`)
    return true
  }

  getMeta(key: string): string | null {
    const row = this.db.prepare('select value from meta where key = ?').get(key) as { value: string } | undefined
    return row?.value ?? null
  }

  setMeta(key: string, value: string): void {
    this.db.prepare('insert into meta (key, value) values (?, ?) on conflict (key) do update set value = excluded.value').run(key, value)
  }

  private transaction<T>(work: () => T): T {
    this.db.exec('begin immediate')
    try {
      const result = work()
      this.db.exec('commit')
      return result
    } catch (err) {
      this.db.exec('rollback')
      throw err
    }
  }

  binding(): Binding | null {
    const raw = this.getMeta('binding')
    return raw ? (JSON.parse(raw) as Binding) : null
  }

  getState(): LocalState {
    const products = this.db.prepare('select count(*) as n from products').get() as { n: number }
    const waiting = this.db.prepare(`
      select count(*) as n, sum(last_error is not null) as refused from (
        select last_error from sales where synced_at is null
        union all select last_error from outbox where synced_at is null)`,
    ).get() as { n: number; refused: number | null }
    const last = this.db.prepare(`
      select last_error from (
        select last_error from sales where synced_at is null and last_error is not null
        union all select last_error from outbox where synced_at is null and last_error is not null) limit 1`,
    ).get() as { last_error: string } | undefined
    return {
      binding: this.binding(),
      productCount: products.n,
      productsSyncedAt: this.getMeta('products_synced_at'),
      waiting: waiting.n,
      refused: waiting.refused ?? 0,
      lastRefusal: last?.last_error ?? null,
      lastSentAt: this.getMeta('last_sent_at'),
    }
  }

  bind(binding: Binding): void {
    this.transaction(() => {
      this.setMeta('binding', JSON.stringify(binding))
      if (this.getMeta(`next_seq:${binding.tillId}`) === null) this.setMeta(`next_seq:${binding.tillId}`, '1')
    })
  }

  // Disconnect this PC from its shop. Refused while any sale is still waiting to be sent.
  unbind(): void {
    this.transaction(() => {
      const waiting = this.getState().waiting
      if (waiting > 0) throw new Error(`${waiting} sales or records are still waiting to be sent. Connect to the internet and send them first.`)
      this.db.exec("delete from meta where key in ('binding', 'products_synced_at', 'shop_details', 'staff', 'parked', 'offers', 'buttons', 'packs'); delete from products;")
    })
  }

  getProducts(): Product[] {
    const rows = this.db.prepare('select id, name, barcode, price_pence, vat_rate, min_age from products').all() as Array<{
      id: string; name: string; barcode: string | null; price_pence: number | null; vat_rate: number | null; min_age: number | null
    }>
    return rows.map((r) => ({ id: r.id, name: r.name, barcode: r.barcode, pricePence: r.price_pence, vatRate: r.vat_rate, ...(r.min_age ? { minAge: r.min_age } : {}) }))
  }

  // Swap the whole product copy in one go: the till never sees a half-updated list.
  replaceProducts(products: Product[]): void {
    this.transaction(() => {
      this.db.exec('delete from products')
      const insert = this.db.prepare('insert into products (id, name, barcode, price_pence, vat_rate, min_age) values (?, ?, ?, ?, ?, ?)')
      for (const p of products) insert.run(p.id, p.name, p.barcode, p.pricePence, p.vatRate, p.minAge ?? null)
      this.setMeta('products_synced_at', new Date().toISOString())
    })
  }

  upsertProduct(p: Product): void {
    this.db.prepare('insert into products (id, name, barcode, price_pence, vat_rate, min_age) values (?, ?, ?, ?, ?, ?) on conflict (id) do update set name = excluded.name, barcode = excluded.barcode, price_pence = excluded.price_pence, vat_rate = excluded.vat_rate, min_age = excluded.min_age')
      .run(String(p.id), String(p.name), p.barcode, p.pricePence, p.vatRate, p.minAge ?? null)
  }

  // Give the sale the next receipt number and store it, as one step.
  // `logs` are log entries that belong to the sale (cashback): they are written in the same step, so
  // there is never a sale with cashback and no entry for it, or the other way round.
  saveSale(draft: SaleDraft, logs: AuditRow[] = []): SaleRecord {
    return this.transaction(() => {
      const binding = this.binding()
      if (!binding) throw new Error('This till is not connected to a shop.')
      if (draft.sale.till_id !== binding.tillId || draft.sale.org_id !== binding.orgId) {
        throw new Error('This sale belongs to a different till.')
      }
      const day = this.currentDay()
      if (!day) throw new Error('No day is open on this till. Start the day first.')
      const key = `next_seq:${binding.tillId}`
      const seq = Number(this.getMeta(key) ?? '1')
      const stamped = { ...draft, sale: { ...draft.sale, day_session_id: day.id } }
      const record = withReceipt(stamped, binding.receiptPrefix, seq)
      this.db.prepare('insert into sales (id, receipt_seq, payload, created_at) values (?, ?, ?, ?)')
        .run(record.sale.id, seq, JSON.stringify(record), new Date().toISOString())
      this.db.prepare('insert into sale_index (sale_id, receipt_no, day_id, receipt_seq) values (?, ?, ?, ?)')
        .run(record.sale.id, record.sale.receipt_no, record.sale.day_session_id, seq)
      // The running "most sold" tally. Voided lines and typed-price items do not count.
      const tally = this.db.prepare('insert into sold (product_id, quantity) values (?, ?) on conflict (product_id) do update set quantity = quantity + excluded.quantity')
      for (const item of record.items) if (item.product_id && !item.voided) tally.run(item.product_id, item.quantity)
      this.setMeta(key, String(seq + 1))
      for (const log of logs) this.logAudit({ ...log, sale_id: record.sale.id, details: { ...(log.details ?? {}), receipt_no: record.sale.receipt_no } })
      return record
    })
  }

  // Waiting sales: the ones never refused first, oldest first, then refused ones, least recently tried
  // first. So a pile of refused sales can never stand in front of good ones. A refused sale is offered
  // again at most every 5 minutes, unless `force` (someone pressed "Send and update now").
  // A sale is held back while its own trading day's opening has not reached the database: the database
  // would only refuse it.
  pendingSales(limit: number, force = false, now = new Date()): PendingSale[] {
    const rows = this.db.prepare(`
      select id, payload from sales
      where synced_at is null and ${RETRY_RULE}
        and not exists (select 1 from sale_index i join outbox d on d.id = 'open:' || i.day_id where i.sale_id = sales.id and d.synced_at is null)
      order by (last_error is not null), case when last_error is null then receipt_seq end, last_tried_at, receipt_seq limit ?`,
    ).all(force ? 1 : 0, new Date(now.getTime() - RETRY_REFUSED_MS).toISOString(), now.toISOString(), Math.max(1, Math.min(200, Math.floor(limit)))) as Array<{ id: string; payload: string }>
    return rows.map((r) => ({ id: r.id, record: JSON.parse(r.payload) as SaleRecord }))
  }

  // Any sale ever made on this PC, sent or not (for printing its receipt).
  getSale(id: string): SaleRecord | null {
    const row = this.db.prepare('select payload from sales where id = ?').get(id) as { payload: string } | undefined
    return row ? (JSON.parse(row.payload) as SaleRecord) : null
  }

  markSynced(id: string): void {
    const now = new Date().toISOString()
    this.db.prepare('update sales set synced_at = ?, last_error = null where id = ?').run(now, id)
    this.setMeta('last_sent_at', now)
  }

  // The database said no. The sale stays here and is tried again; it is never dropped.
  markRefused(id: string, reason: string): void {
    this.db.prepare('update sales set attempts = attempts + 1, last_error = ?, last_tried_at = ? where id = ? and synced_at is null')
      .run(String(reason).slice(0, 500), new Date().toISOString(), id)
  }

  // ---------- staff ----------
  getStaff(): Staff[] {
    const raw = this.getMeta('staff')
    return raw ? (JSON.parse(raw) as Staff[]) : []
  }

  setStaff(staff: Staff[]): void {
    this.setMeta('staff', JSON.stringify(staff))
  }

  // ---------- refunds and the audit trail ----------
  private addToOutbox(id: string, kind: PendingOther['kind'], payload: unknown, where: { dayId?: string | null; at?: string } = {}): void {
    this.db.prepare('insert into outbox (id, kind, payload, created_at, day_id, at) values (?, ?, ?, ?, ?, ?)')
      .run(id, kind, JSON.stringify(payload), new Date().toISOString(), where.dayId ?? null, where.at ?? null)
  }

  // `dayId` is only given by closeDay: the Z report's own entry is written once the day has closed, and
  // is marked '' (no day) so it is never counted among a day's entries by its time.
  logAudit(row: AuditRow, dayId?: string): void {
    const binding = this.binding()
    if (!binding || row.till_id !== binding.tillId || row.org_id !== binding.orgId) throw new Error('This record belongs to a different till.')
    // The trading day it happened in is kept beside the entry (not in it: the shop's log has no such
    // column), so the day's report does not depend on the PC clock being right.
    this.addToOutbox(row.id, 'audit', row, { at: row.occurred_at, dayId: dayId ?? this.currentDay()?.id ?? null })
  }

  // The refund and its log entry are written in one step: both are saved, or neither is.
  saveRefund(draft: RefundDraft, log?: AuditRow): RefundRecord {
    return this.transaction(() => {
      const binding = this.binding()
      if (!binding) throw new Error('This till is not connected to a shop.')
      if (draft.refund.till_id !== binding.tillId || draft.refund.org_id !== binding.orgId) throw new Error('This refund belongs to a different till.')
      const day = this.currentDay()
      if (!day) throw new Error('No day is open on this till. Start the day first.')
      const key = `next_refund_seq:${binding.tillId}`
      const seq = Number(this.getMeta(key) ?? '1')
      const record: RefundRecord = { ...draft, refund: { ...draft.refund, day_session_id: day.id, receipt_no: refundReceiptNumber(binding.receiptPrefix, seq) } }
      // The log entry goes in first, as everywhere else: the entry, then the thing it is about.
      if (log) this.logAudit({ ...log, refund_id: record.refund.id, details: { ...(log.details ?? {}), receipt_no: record.refund.receipt_no } })
      this.addToOutbox(record.refund.id, 'refund', record, { dayId: record.refund.day_session_id })
      this.setMeta(key, String(seq + 1))
      return record
    })
  }

  getRefund(id: string): RefundRecord | null {
    const row = this.db.prepare("select payload from outbox where id = ? and kind = 'refund'").get(id) as { payload: string } | undefined
    return row ? (JSON.parse(row.payload) as RefundRecord) : null
  }

  findSale(receiptNo: string): SaleRecord | null {
    const row = this.db.prepare('select s.payload from sale_index i join sales s on s.id = i.sale_id where i.receipt_no = ? limit 1')
      .get(String(receiptNo)) as { payload: string } | undefined
    return row ? (JSON.parse(row.payload) as SaleRecord) : null
  }

  recentSales(limit: number): SaleRecord[] {
    const rows = this.db.prepare('select payload from sales order by rowid desc limit ?') // newest first, without reading every sale
      .all(Math.max(1, Math.min(50, Math.floor(limit)))) as Array<{ payload: string }>
    return rows.map((r) => JSON.parse(r.payload) as SaleRecord)
  }

  // Pence already refunded to a card on this till for one sale.
  cardRefundedHere(saleId: string, onlyUnsent: boolean): number {
    const rows = this.db.prepare(
      `select payload from outbox where kind = 'refund' and json_extract(payload, '$.refund.sale_id') = ?${onlyUnsent ? ' and synced_at is null' : ''}`,
    ).all(String(saleId)) as Array<{ payload: string }>
    return rows.map((r) => (JSON.parse(r.payload) as RefundRecord).refund).filter((r) => r.method === 'card').reduce((sum, r) => sum + Math.round(r.total * 100), 0)
  }

  // Quantities already refunded on this till for one sale: sale line id -> quantity.
  refundedHere(saleId: string, onlyUnsent: boolean): Refunded {
    const rows = this.db.prepare(
      `select payload from outbox where kind = 'refund' and json_extract(payload, '$.refund.sale_id') = ?${onlyUnsent ? ' and synced_at is null' : ''}`,
    ).all(String(saleId)) as Array<{ payload: string }>
    const out: Refunded = {}
    for (const row of rows) {
      for (const item of (JSON.parse(row.payload) as RefundRecord).items) {
        if (item.sale_item_id) out[item.sale_item_id] = (out[item.sale_item_id] ?? 0) + item.quantity
      }
    }
    return out
  }

  // Waiting records in the order they happened. Day openings can be asked for on their own:
  // they must reach the database before the sales that belong to them.
  // Trading days (openings and closings) are sent strictly in the order they happened, one at a time:
  // open day 1, close day 1, open day 2... The database allows a till one open day, so opening day 2
  // before day 1 has closed there is refused, and a closing sent before its own opening changes nothing.
  // So this is a queue: if the row at the front was refused in the last 5 minutes, everything behind it
  // waits too (unless `force`).
  pendingDays(force = false, now = new Date()): PendingOther[] {
    const rows = this.db.prepare("select id, kind, payload, last_error, last_tried_at from outbox where synced_at is null and kind in ('day_open', 'day_close') order by seq limit 50")
      .all() as Array<{ id: string; kind: PendingOther['kind']; payload: string; last_error: string | null; last_tried_at: string | null }>
    const first = rows[0]
    if (first && !force && first.last_error !== null && first.last_tried_at !== null) {
      const tried = first.last_tried_at
      const waitOver = tried <= new Date(now.getTime() - RETRY_REFUSED_MS).toISOString() || tried > now.toISOString()
      if (!waitOver) return []
    }
    return rows.map((r) => ({ id: r.id, kind: r.kind, record: JSON.parse(r.payload) }) as PendingOther)
  }

  // What this till knows about one trading day, for putting the database right: is it one of ours, and
  // if it is closed here, the closing to send.
  dayForRepair(dayId: string): { known: boolean; close: DayCloseRow | null } {
    const row = this.db.prepare('select payload from days where id = ?').get(String(dayId)) as { payload: string } | undefined
    if (!row) return { known: false, close: null }
    const day = JSON.parse(row.payload) as DayInfo
    if (!day.closedAt) return { known: true, close: null }
    return { known: true, close: { id: day.id, closed_at: day.closedAt, closed_by: day.closedBy, counted_cash: day.countedPence === null ? null : day.countedPence / 100, report: day.report! } }
  }

  // Refunds and log entries. Ordered like pendingSales: never-refused first, in the order they happened,
  // then refused ones. A refund or log entry is never offered while the sale it belongs to is still
  // waiting here, a log entry about a refund waits for that refund, and a refund waits for its trading
  // day's opening: the database would only turn them down. `onlyDays` = the trading-day queue instead.
  pendingOther(limit: number, onlyDays = false, force = false, now = new Date()): PendingOther[] {
    if (onlyDays) return this.pendingDays(force, now)
    const rows = this.db.prepare(`
      select o.id, o.kind, o.payload from outbox o
      where o.synced_at is null and o.kind not in ('day_open', 'day_close') and ${RETRY_RULE.replace(/last_/g, 'o.last_')}
        and not exists (select 1 from sales s where s.synced_at is null and s.id = case o.kind
          when 'refund' then json_extract(o.payload, '$.refund.sale_id') when 'audit' then json_extract(o.payload, '$.sale_id') end)
        and not (o.kind = 'audit' and exists (select 1 from outbox r where r.kind = 'refund' and r.synced_at is null and r.id = json_extract(o.payload, '$.refund_id')))
        and not (o.kind = 'refund' and exists (select 1 from outbox d where d.id = 'open:' || o.day_id and d.synced_at is null))
      order by (o.last_error is not null), case when o.last_error is null then o.seq end, o.last_tried_at, o.seq limit ?`)
      .all(force ? 1 : 0, new Date(now.getTime() - RETRY_REFUSED_MS).toISOString(), now.toISOString(), Math.max(1, Math.min(200, Math.floor(limit)))) as Array<{ id: string; kind: PendingOther['kind']; payload: string }>
    return rows.map((r) => ({ id: r.id, kind: r.kind, record: JSON.parse(r.payload) }) as PendingOther)
  }

  markOtherSynced(id: string): void {
    const now = new Date().toISOString()
    this.db.prepare('update outbox set synced_at = ?, last_error = null where id = ?').run(now, id)
    this.setMeta('last_sent_at', now)
  }

  markOtherRefused(id: string, reason: string): void {
    this.db.prepare('update outbox set attempts = attempts + 1, last_error = ?, last_tried_at = ? where id = ? and synced_at is null').run(String(reason).slice(0, 500), new Date().toISOString(), id)
  }

  // ---------- trading days ----------
  currentDay(): DayInfo | null {
    const row = this.db.prepare('select payload from days where closed_at is null order by z_number desc limit 1').get() as { payload: string } | undefined
    return row ? (JSON.parse(row.payload) as DayInfo) : null
  }

  openDay(input: { id: string; openedBy: string | null; floatPence: number; at: string }): DayInfo {
    return this.transaction(() => {
      const binding = this.binding()
      if (!binding) throw new Error('This till is not connected to a shop.')
      if (this.currentDay()) throw new Error('A day is already open on this till.')
      if (!Number.isInteger(input.floatPence) || input.floatPence < 0) throw new Error('The float must be an amount of money.')
      const key = `next_z:${binding.tillId}`
      const zNumber = Number(this.getMeta(key) ?? '1')
      const day: DayInfo = {
        id: String(input.id), zNumber, openedAt: String(input.at), openedBy: input.openedBy, floatPence: input.floatPence,
        closedAt: null, closedBy: null, countedPence: null, report: null,
      }
      this.db.prepare('insert into days (id, z_number, opened_at, payload) values (?, ?, ?, ?)').run(day.id, zNumber, day.openedAt, JSON.stringify(day))
      this.setMeta(key, String(zNumber + 1))
      const row: DayOpenRow = { id: day.id, org_id: binding.orgId, till_id: binding.tillId, z_number: zNumber, opened_at: day.openedAt, opened_by: day.openedBy, opening_float: day.floatPence / 100 }
      this.addToOutbox(`open:${day.id}`, 'day_open', row)
      return day
    })
  }

  // The Z report: fix the figures and close the day. A closed day can never be changed.
  // `log` is the Z report's own log entry, written in the same step: the day is never closed without it.
  closeDay(input: { id: string; closedBy: string | null; countedPence: number | null; at: string; report: Report }, log?: AuditRow): DayInfo {
    return this.transaction(() => {
      const open = this.currentDay()
      if (!open || open.id !== input.id) throw new Error('That day is not open on this till.')
      const day: DayInfo = { ...open, closedAt: String(input.at), closedBy: input.closedBy, countedPence: input.countedPence, report: input.report }
      this.db.prepare('update days set closed_at = ?, payload = ? where id = ? and closed_at is null').run(day.closedAt, JSON.stringify(day), day.id)
      const row: DayCloseRow = { id: day.id, closed_at: day.closedAt!, closed_by: day.closedBy, counted_cash: day.countedPence === null ? null : day.countedPence / 100, report: input.report }
      this.addToOutbox(`close:${day.id}`, 'day_close', row)
      if (log) this.logAudit(log, '')
      return day
    })
  }

  dayData(dayId: string): DayData {
    const row = this.db.prepare('select payload from days where id = ?').get(String(dayId)) as { payload: string } | undefined
    if (!row) throw new Error('That day is not on this till.')
    const day = JSON.parse(row.payload) as DayInfo
    const sales = (this.db.prepare('select s.payload from sale_index i join sales s on s.id = i.sale_id where i.day_id = ? order by i.receipt_seq').all(day.id) as Array<{ payload: string }>)
      .map((r) => JSON.parse(r.payload) as SaleRecord)
    const refunds = (this.db.prepare("select payload from outbox where kind = 'refund' and day_id = ? order by seq").all(day.id) as Array<{ payload: string }>)
      .map((r) => JSON.parse(r.payload) as RefundRecord)
    // Log entries belong to the day that was open when they were written.
    // (Entries written before v0.20.2 carry no day, so those are still placed by their time.)
    const audits = (this.db.prepare("select payload from outbox where kind = 'audit' and (day_id = ? or (day_id is null and at >= ? and at <= ?)) order by seq")
      .all(day.id, day.openedAt, day.closedAt ?? '9999') as Array<{ payload: string }>).map((r) => JSON.parse(r.payload) as AuditRow)
    return { day, sales, refunds, audits }
  }

  listDays(limit: number): DayInfo[] {
    const rows = this.db.prepare('select payload from days order by z_number desc limit ?').all(Math.max(1, Math.min(100, Math.floor(limit)))) as Array<{ payload: string }>
    return rows.map((r) => JSON.parse(r.payload) as DayInfo)
  }

  // The products this till has sold most of, best first (for the "Most sold" buttons).
  topProductIds(limit: number): string[] {
    const rows = this.db.prepare('select product_id from sold order by quantity desc, product_id limit ?')
      .all(Math.max(1, Math.min(100, Math.floor(limit)))) as Array<{ product_id: string }>
    return rows.map((r) => r.product_id)
  }

  // ---------- product buttons (a copy, so they work offline) ----------
  getButtons(): QuickButton[] {
    const raw = this.getMeta('buttons')
    return raw ? (JSON.parse(raw) as QuickButton[]) : []
  }

  setButtons(buttons: QuickButton[]): void {
    this.setMeta('buttons', JSON.stringify(buttons))
  }

  // ---------- pack barcodes (a copy, so they work offline) ----------
  getPacks(): Pack[] {
    const raw = this.getMeta('packs')
    return raw ? (JSON.parse(raw) as Pack[]) : []
  }

  setPacks(packs: Pack[]): void {
    this.setMeta('packs', JSON.stringify(packs))
  }

  // ---------- multi-buy offers (a copy, so they work offline) ----------
  getOffers(): Offer[] {
    const raw = this.getMeta('offers')
    return raw ? (JSON.parse(raw) as Offer[]) : []
  }

  setOffers(offers: Offer[]): void {
    this.setMeta('offers', JSON.stringify(offers))
  }

  // ---------- parked sales ----------
  getParked(): ParkedSale[] {
    const raw = this.getMeta('parked')
    return raw ? (JSON.parse(raw) as ParkedSale[]) : []
  }

  setParked(parked: ParkedSale[]): void {
    this.setMeta('parked', JSON.stringify(parked))
  }

  // ---------- backup ----------
  // A complete, tidy copy of this file as it is right now (SQLite's own "VACUUM INTO"), named for the
  // day. One per day: a second backup the same day replaces the first. The newest `keep` are kept.
  backup(folder: string, now = new Date(), keep = 14): string {
    mkdirSync(folder, { recursive: true })
    const file = join(folder, backupName(now))
    // Written under another name first: if the power goes half way, yesterday's good backup of the same
    // name is still there, and a half-written file is never mistaken for a backup.
    const part = `${file}.part`
    rmSync(part, { force: true })
    this.db.prepare('vacuum into ?').run(part)
    renameSync(part, file)
    thinBackups(folder, keep)
    return file
  }

  // After this file has been put back from a backup: move every number run well ahead. Sales made after
  // the backup may already be in the shop's records with the numbers this file would hand out next, and
  // the database refuses a receipt number it has seen. A gap in the numbers is harmless; a clash is not.
  afterRestore(): void {
    this.transaction(() => {
      const binding = this.binding()
      // All three number runs move, even one this file has never used (a backup made before the shop's
      // first refund would otherwise start refund numbers again from 1).
      const runs: Array<[string, number]> = binding ? [[`next_seq:${binding.tillId}`, 100_000], [`next_refund_seq:${binding.tillId}`, 10_000], [`next_z:${binding.tillId}`, 100]] : []
      for (const [key, jump] of runs) {
        const at = Number(this.getMeta(key) ?? '1')
        // A whole jump further on, then up to the next round number: at least `jump` clear of the backup.
        this.setMeta(key, String((Math.floor((at + jump) / jump) + 1) * jump + 1))
      }
      // Things that belonged to the old PC or to that moment: parked sales may since have been finished,
      // and the equipment on this PC has not been checked.
      this.db.exec("delete from meta where key in ('parked', 'equipment_check')")
      this.setMeta('restored_at', new Date().toISOString())
    })
  }

  // Have SQLite read every page and say whether the file is whole. Throws if it is not.
  check(): void {
    const rows = this.db.prepare('pragma integrity_check').all() as Array<Record<string, string>>
    const verdict = String(Object.values(rows[0] ?? {})[0] ?? '')
    if (verdict !== 'ok') throw new Error('the file is damaged')
  }

  // What a backup file holds, for showing before it is restored.
  summary(): { shop: string | null; till: string | null; sales: number; newest: string | null } {
    const binding = this.binding()
    const row = this.db.prepare('select count(*) as n, max(created_at) as newest from sales').get() as { n: number; newest: string | null }
    return { shop: binding?.orgName ?? null, till: binding?.tillName ?? null, sales: row.n, newest: row.newest }
  }

  close(): void {
    this.db.close()
  }
}
