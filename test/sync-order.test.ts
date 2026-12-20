// Sync can never get stuck: refused records go to the back, good ones go first, and nothing is sent
// before the sale it belongs to.
import { startDay } from './helpers/day'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LocalDb, RETRY_REFUSED_MS } from '../src/main/db'
import { addProduct, emptyBasket } from '../src/shared/basket'
import { buildSale } from '../src/shared/sale'
import { auditRow } from '../src/shared/audit'
import type { RefundDraft } from '../src/shared/refund'
import type { Binding } from '../src/shared/local'

const binding: Binding = { orgId: 'org', orgName: 'Test Shop', userId: 'u', email: 'e', tillId: 'till', tillName: 'Till 1', receiptPrefix: 'T1' }
let dir: string, db: LocalDb, n = 0
const sell = () => db.saveSale(buildSale({
  basket: addProduct(emptyBasket, { id: 'p1', name: 'Cola', barcode: '111', pricePence: 149, vatRate: 0.2 }, 'l').basket,
  orgId: 'org', tillId: 'till', soldAt: new Date(), tender: { method: 'cash', tenderedPence: 149 }, newId: () => `id-${++n}`,
})).sale.id
const refund = (saleId: string | null): string => {
  const id = `refund-${++n}`
  const draft: RefundDraft = { originalReceiptNo: null, items: [], refund: { id, org_id: 'org', till_id: 'till', day_session_id: null, staff_id: null, approved_by: null, sale_id: saleId, method: 'cash', total: 1.49, vat_total: 0.25, reason: 'Faulty', refunded_at: new Date().toISOString() } }
  db.saveRefund(draft)
  return id
}
const audit = (more: { saleId?: string; refundId?: string } = {}): string => {
  const id = `audit-${++n}`
  db.logAudit(auditRow({ id, orgId: 'org', tillId: 'till', at: new Date(), staffId: null, action: 'no_sale', reason: 'x', ...more }))
  return id
}
const later = (ms: number) => new Date(Date.now() + ms)

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'till-sync-'))
  db = new LocalDb(join(dir, 'till.sqlite'))
  db.bind(binding); startDay(db)
})
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }) })

describe('the order things are sent in', () => {
  it('60 refused sales then 5 good ones: the 5 good ones are in the first batch', () => {
    const refused = Array.from({ length: 60 }, sell)
    for (const id of refused) db.markRefused(id, 'new row violates row-level security policy')
    const good = Array.from({ length: 5 }, sell)
    // The ordinary round, seconds after the refusals: only the good ones are offered at all.
    expect(db.pendingSales(50).map((s) => s.id)).toEqual(good)
    // "Send and update now", or 5 minutes later: the good ones are still first, then refused ones.
    for (const batch of [db.pendingSales(50, true), db.pendingSales(50, false, later(RETRY_REFUSED_MS + 1000))]) {
      expect(batch).toHaveLength(50)
      expect(batch.slice(0, 5).map((s) => s.id)).toEqual(good)
      expect(batch.slice(5).every((s) => refused.includes(s.id))).toBe(true)
    }
    expect(db.getState()).toMatchObject({ waiting: 65, refused: 60 })
  })

  it('refused sales take turns: the one tried longest ago goes first', async () => {
    const a = sell(), b = sell(), c = sell()
    db.markRefused(a, 'no'); await new Promise((r) => setTimeout(r, 5))
    db.markRefused(b, 'no'); await new Promise((r) => setTimeout(r, 5))
    db.markRefused(c, 'no'); await new Promise((r) => setTimeout(r, 5))
    db.markRefused(a, 'no again') // a has just been tried a second time
    expect(db.pendingSales(10, true).map((s) => s.id)).toEqual([b, c, a])
  })

  it('a refused sale is not offered again for 5 minutes', () => {
    const a = sell()
    db.markRefused(a, 'no')
    expect(db.pendingSales(10)).toHaveLength(0)
    expect(db.pendingSales(10, false, later(RETRY_REFUSED_MS - 5000))).toHaveLength(0)
    expect(db.pendingSales(10, false, later(RETRY_REFUSED_MS + 1000)).map((s) => s.id)).toEqual([a])
  })

  it('a refund or log entry is never sent before its own sale', () => {
    const sale = sell()
    const r = refund(sale), loose = refund(null)
    const aboutSale = audit({ saleId: sale }), aboutRefund = audit({ saleId: sale, refundId: r }), plain = audit()
    const ids = () => db.pendingOther(100).map((o) => o.id)
    expect(ids()).toEqual([loose, plain]) // everything tied to the unsent sale waits
    db.markRefused(sale, 'no')
    expect(ids()).toEqual([loose, plain]) // still waits, however long the sale is refused
    expect(db.pendingOther(100, false, true).map((o) => o.id)).toEqual([loose, plain])
    db.markSynced(sale)
    expect(ids()).toEqual([r, loose, aboutSale, plain]) // the log entry about the refund waits for the refund
    db.markOtherSynced(r)
    expect(ids()).toEqual([loose, aboutSale, aboutRefund, plain])
  })

  it('refused refunds and log entries go to the back too, and are counted', () => {
    const a = audit(), b = audit(), c = audit()
    db.markOtherRefused(a, 'no')
    expect(db.pendingOther(100).map((o) => o.id)).toEqual([b, c])
    expect(db.pendingOther(100, false, true).map((o) => o.id)).toEqual([b, c, a])
    expect(db.pendingOther(100, false, false, later(RETRY_REFUSED_MS + 1000)).map((o) => o.id)).toEqual([b, c, a])
    expect(db.getState()).toMatchObject({ waiting: 3, refused: 1, lastRefusal: 'no' })
    db.markOtherSynced(a)
    expect(db.getState()).toMatchObject({ waiting: 2, refused: 0 })
  })

  it('day openings still go on their own, first', () => {
    db.closeDay({ id: 'test-day', closedBy: null, countedPence: null, at: new Date().toISOString(), report: {} as never })
    db.markOtherSynced('close:test-day')
    db.openDay({ id: 'day-1', openedBy: null, floatPence: 0, at: new Date().toISOString() })
    const a = audit()
    expect(db.pendingOther(10, true).map((o) => o.kind)).toEqual(['day_open'])
    expect(db.pendingOther(10).map((o) => o.id)).toEqual([a])
  })

  it('a till from before v0.20.0 gains the new columns without losing anything', () => {
    const a = sell()
    db.close()
    db = new LocalDb(join(dir, 'till.sqlite')) // opening again must not try to add the columns twice
    expect(db.pendingSales(10).map((s) => s.id)).toEqual([a])
  })
})
