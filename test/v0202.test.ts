// v0.20.2: the rest of the audit of 18 Dec 2026.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LocalDb, thinBackups } from '../src/main/db'
import { addProduct, emptyBasket, setDiscount, vatInside } from '../src/shared/basket'
import { buildSale, withReceipt, type SaleRecord } from '../src/shared/sale'
import { buildRefund, cardRefundLimitPence, refundPence, refundTotalPence } from '../src/shared/refund'
import { auditRow } from '../src/shared/audit'
import { parsePrinterAddress, validHardware } from '../src/shared/hardware'
import { idleScan, scanKey } from '../src/shared/scanner'
import type { Binding } from '../src/shared/local'
import { startDay } from './helpers/day'

const binding: Binding = { orgId: 'org', orgName: 'Test Shop', userId: 'u', email: 'e', tillId: 'till', tillName: 'Till 1', receiptPrefix: 'T1' }
let n = 0
const newId = () => `id-${++n}`
const cola = { id: 'p1', name: 'Cola', barcode: '111', pricePence: 149, vatRate: 0.2 }
const draft = (tender: Parameters<typeof buildSale>[0]['tender'] = { method: 'cash', tenderedPence: 5000 }, qty = 1, cashbackPence = 0) => {
  let basket = emptyBasket
  for (let i = 0; i < qty; i++) basket = addProduct(basket, cola, 'l').basket
  return buildSale({ basket, orgId: 'org', tillId: 'till', soldAt: new Date(), tender, newId, cashbackPence })
}
const log = (action: 'refund' | 'cashback' | 'z_report' | 'no_sale', tillId = 'till', at = new Date()) => auditRow({ id: newId(), orgId: 'org', tillId, at, staffId: null, action, reason: null })

describe('refund sums: the running total is rounded, not each part', () => {
  const line = { line_total: 10, quantity: 3, vat_rate: 0.2 } // 3 for £10.00, as a multi-buy leaves it

  it('3 for £10.00 refunded one at a time gives back exactly £10.00, VAT included', () => {
    const parts = [0, 1, 2].map((before) => refundPence(line, before, 1))
    expect(parts.map((p) => p.gross)).toEqual([333, 334, 333])
    expect(parts.reduce((s, p) => s + p.gross, 0)).toBe(1000)
    expect(parts.reduce((s, p) => s + p.vat, 0)).toBe(vatInside(1000, 0.2))
    expect(refundPence(line, 0, 3)).toEqual({ gross: 1000, vat: vatInside(1000, 0.2) })
    expect(refundPence(line, 1, 2).gross).toBe(667)
  })

  it('however a line is split, the parts add up to what was paid: 2,000 random lines', () => {
    let seed = 7
    const rand = (max: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % max }
    for (let i = 0; i < 2000; i++) {
      const quantity = 1 + rand(12), pence = 1 + rand(5000)
      const item = { line_total: pence / 100, quantity, vat_rate: [0, 0.05, 0.2][rand(3)] }
      let before = 0, gross = 0, vat = 0
      while (before < quantity) {
        const qty = 1 + rand(quantity - before)
        const part = refundPence(item, before, qty)
        expect(part.gross).toBeGreaterThanOrEqual(0)
        gross += part.gross; vat += part.vat; before += qty
      }
      expect(gross).toBe(pence)
      expect(vat).toBe(vatInside(pence, item.vat_rate))
    }
  })

  it('the total on the refund page is the total that is saved', () => {
    // 3 colas with 50p off the line: £3.97 for 3, which does not divide by 3.
    let basket = emptyBasket
    for (let i = 0; i < 3; i++) basket = addProduct(basket, cola, 'l').basket
    basket = setDiscount(basket, 'l', { kind: 'amount', pence: 50 })
    const record = withReceipt(buildSale({ basket, orgId: 'org', tillId: 'till', soldAt: new Date(), tender: { method: 'cash', tenderedPence: 1000 }, newId }), 'T1', 1)
    const itemId = record.items[0].id
    let already = 0, given = 0
    for (const qty of [1, 1, 1]) {
      const shown = refundTotalPence(record, { [itemId]: qty }, { [itemId]: already })
      const saved = buildRefund({ record, picks: { [itemId]: qty }, already: { [itemId]: already }, reason: 'x', staffId: null, approvedBy: null, returnToStock: true, orgId: 'org', tillId: 'till', at: new Date(), newId })
      expect(Math.round(saved.refund.total * 100)).toBe(shown)
      given += shown; already += qty
    }
    expect(given).toBe(397)
  })

  it('a card refund is limited to what was paid by card and not yet refunded to it', () => {
    const split = withReceipt(draft([{ method: 'cash', tenderedPence: 100, amountPence: 100 }, { method: 'card', tenderedPence: 198, amountPence: 198 }] as never, 2), 'T1', 1) as SaleRecord
    expect(cardRefundLimitPence(split, 0)).toBe(198)
    expect(cardRefundLimitPence(split, 149)).toBe(49)
    expect(cardRefundLimitPence(split, 500)).toBe(0)
    expect(cardRefundLimitPence(withReceipt(draft(), 'T1', 2), 0)).toBe(0) // a cash sale: nothing can go to a card
  })
})

describe("the till's own storage", () => {
  let dir: string, db: LocalDb
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'till-0202-')); db = new LocalDb(join(dir, 'till.sqlite')); db.bind(binding) })
  afterEach(() => { try { db.close() } catch { /* closed in the test */ } rmSync(dir, { recursive: true, force: true }) })
  const outbox = () => db.pendingOther(50, false, true)

  it('refuses a sale or a refund while no day is open', () => {
    expect(() => db.saveSale(draft())).toThrow(/No day is open/)
    startDay(db)
    const sale = db.saveSale(draft())
    const refund = () => db.saveRefund(buildRefund({ record: sale, picks: { [sale.items[0].id]: 1 }, already: {}, reason: 'x', staffId: null, approvedBy: null, returnToStock: true, orgId: 'org', tillId: 'till', at: new Date(), newId }))
    db.closeDay({ id: 'test-day', closedBy: null, countedPence: null, at: new Date().toISOString(), report: {} as never })
    expect(refund).toThrow(/No day is open/)
    expect(() => db.saveSale(draft())).toThrow(/No day is open/)
  })

  it('a refund and its log entry are saved together, or not at all', () => {
    startDay(db)
    const sale = db.saveSale(draft())
    db.markSynced(sale.sale.id)
    const make = () => buildRefund({ record: sale, picks: { [sale.items[0].id]: 1 }, already: {}, reason: 'Faulty', staffId: null, approvedBy: null, returnToStock: true, orgId: 'org', tillId: 'till', at: new Date(), newId })
    // A log entry the storage will not take (it names another till): the refund must not be saved either.
    expect(() => db.saveRefund(make(), log('refund', 'someone-elses-till'))).toThrow(/different till/)
    expect(outbox()).toEqual([])
    expect(db.refundedHere(sale.sale.id, false)).toEqual({})
    const saved = db.saveRefund(make(), log('refund'))
    expect(saved.refund.receipt_no).toBe('T1-R000001') // the failed try used up no number
    expect(outbox().map((r) => r.kind)).toEqual(['refund']) // the entry is sent once its refund has gone
    db.markOtherSynced(saved.refund.id)
    const rows = outbox()
    expect(rows.map((r) => r.kind)).toEqual(['audit'])
    const entry = rows[0].record as unknown as { refund_id: string; details: { receipt_no: string } }
    expect(entry.refund_id).toBe(saved.refund.id)
    expect(entry.details.receipt_no).toBe('T1-R000001')
  })

  it('a sale with cashback and its log entry are saved together, or not at all', () => {
    startDay(db)
    expect(() => db.saveSale(draft({ method: 'card' }, 1, 1000), [log('cashback', 'someone-elses-till')])).toThrow(/different till/)
    expect(db.pendingSales(10)).toEqual([])
    const sale = db.saveSale(draft({ method: 'card' }, 1, 1000), [log('cashback')])
    expect(sale.sale.receipt_no).toBe('T1-000001')
    const entry = outbox()[0]?.record as unknown as { sale_id: string; details: { receipt_no: string } } | undefined
    expect(entry).toBeUndefined() // it waits for its sale to be sent first
    db.markSynced(sale.sale.id)
    const sent = outbox()[0].record as unknown as { sale_id: string; details: { receipt_no: string } }
    expect(sent.sale_id).toBe(sale.sale.id)
    expect(sent.details.receipt_no).toBe('T1-000001')
  })

  it('log entries belong to the day that was open, whatever the PC clock said', () => {
    db.openDay({ id: 'd1', openedBy: null, floatPence: 0, at: '2026-12-20T08:00:00.000Z' })
    db.logAudit(log('no_sale', 'till', new Date('2019-01-01T00:00:00Z'))) // the clock was years out
    db.closeDay({ id: 'd1', closedBy: null, countedPence: null, at: '2026-12-20T18:00:00.000Z', report: {} as never }, log('z_report', 'till', new Date('2026-12-20T18:00:00Z')))
    db.openDay({ id: 'd2', openedBy: null, floatPence: 0, at: '2026-12-21T08:00:00.000Z' })
    db.logAudit(log('no_sale', 'till', new Date('2026-12-20T12:00:00Z'))) // stamped inside day 1's hours, but done in day 2
    expect(db.dayData('d1').audits.map((a) => a.action)).toEqual(['no_sale'])
    expect(db.dayData('d2').audits.map((a) => a.action)).toEqual(['no_sale'])
    expect(db.dayData('d1').audits[0].occurred_at).toMatch(/^2019/)
  })

  it('closing the day and its log entry are one step', () => {
    db.openDay({ id: 'd1', openedBy: null, floatPence: 0, at: new Date().toISOString() })
    expect(() => db.closeDay({ id: 'd1', closedBy: null, countedPence: null, at: new Date().toISOString(), report: {} as never }, log('z_report', 'someone-elses-till'))).toThrow()
    expect(db.currentDay()?.id).toBe('d1') // still open: the Z did not half-happen
    db.closeDay({ id: 'd1', closedBy: null, countedPence: null, at: new Date().toISOString(), report: {} as never }, log('z_report'))
    expect(db.currentDay()).toBeNull()
  })

  it('the latest sales come newest first', () => {
    startDay(db)
    const made = [1, 2, 3, 4, 5].map(() => db.saveSale(draft()).sale.receipt_no)
    expect(db.recentSales(3).map((s) => s.sale.receipt_no)).toEqual([made[4], made[3], made[2]])
  })

  it('sales the index has never heard of (a roll back to an old version and forward again) are put in at start-up', () => {
    startDay(db)
    const a = db.saveSale(draft()), b = db.saveSale(draft())
    db.close()
    const raw = new DatabaseSync(join(dir, 'till.sqlite'))
    raw.prepare('delete from sale_index where sale_id = ?').run(b.sale.id) // as an old version would have left it
    raw.close()
    db = new LocalDb(join(dir, 'till.sqlite'))
    expect(db.findSale(b.sale.receipt_no)?.sale.id).toBe(b.sale.id)
    expect(db.findSale(a.sale.receipt_no)?.sale.id).toBe(a.sale.id)
    expect(db.dayData('test-day').sales).toHaveLength(2)
  })

  it('a backup is only ever a finished file, and old ones are thinned out', () => {
    startDay(db)
    db.saveSale(draft())
    const folder = join(dir, 'backups')
    const file = db.backup(folder)
    expect(readdirSync(folder)).toEqual([file.split(/[\\/]/).pop()])
    const copy = new LocalDb(file, { readOnly: true })
    expect(copy.summary().sales).toBe(1)
    copy.close()
    // A second place (a USB stick) that has filled up with a month of copies, plus someone's own file.
    const stick = join(dir, 'stick')
    mkdirSync(stick)
    const names = Array.from({ length: 30 }, (_, i) => `till-2026-11-${String(i + 1).padStart(2, '0')}.sqlite`)
    for (const name of [...names, 'holiday-photos.zip', 'till-2026-11-05.sqlite.part']) writeFileSync(join(stick, name), 'x')
    thinBackups(stick)
    const left = readdirSync(stick).sort()
    expect(left.filter((f) => /^till-\d{4}-\d\d-\d\d\.sqlite$/.test(f))).toEqual(names.slice(16))
    expect(left).toContain('holiday-photos.zip') // nothing that is not a backup is ever touched
    expect(existsSync(join(stick, 'till-2026-11-05.sqlite.part'))).toBe(true)
  })
})

describe('equipment settings', () => {
  it("the printer's address box takes what people paste", () => {
    expect(parsePrinterAddress('192.168.1.50')).toEqual({ host: '192.168.1.50', port: 9100 })
    expect(parsePrinterAddress(' 192.168.1.50:9101 ')).toEqual({ host: '192.168.1.50', port: 9101 })
    expect(parsePrinterAddress('192.168.1.50:')).toEqual({ host: '192.168.1.50', port: 9100 })
    expect(parsePrinterAddress('http://192.168.1.50/status')).toEqual({ host: '192.168.1.50', port: 9100 })
    expect(parsePrinterAddress('printer one!')).toEqual({ host: 'printerone', port: 9100 })
    for (const typed of ['192.168.1.50:', '192.168.1.50:91', 'a:b:c', ':', 'x y']) {
      // Whatever is typed, the printer choice stays "network": it is never thrown away.
      expect(validHardware({ printer: { kind: 'network', ...parsePrinterAddress(typed) } }).printer.kind).toBe('network')
    }
  })

  it('a short code that ends in Tab at scanner speed counts as Enter; a Tab on its own does not', () => {
    let state = idleScan, t = 1000
    for (const key of ['4', '0', '1', '1']) { const step = scanKey(state, { key, t }); state = step.state; t += 10; expect(step.action).toBe('pass') }
    expect(scanKey(state, { key: 'Tab', t }).endsShort).toBe(true)
    expect(scanKey(idleScan, { key: 'Tab', t: 5000 }).endsShort).toBeUndefined()
    // Typed by hand (slow), then Tab: not a scanner.
    let slow = idleScan
    for (const [i, key] of ['4', '0', '1', '1'].entries()) slow = scanKey(slow, { key, t: 9000 + i * 300 }).state
    expect(scanKey(slow, { key: 'Tab', t: 10_500 }).endsShort).toBeUndefined()
  })
})

// ---------- v0.20.3 ----------
import { typedPrice } from '../src/shared/money'
import { tidyName } from '../src/shared/lookup'
import { barcodeForms } from '../src/shared/products'
import { lookUpName } from '../src/main/lookup'

describe('v0.20.3: adding a product at the till', () => {
  it('the price box takes pence like the keypad, or pounds when typed with a point', () => {
    expect(typedPrice('175')).toBe(175)
    expect(typedPrice('1.75')).toBe(175)
    expect(typedPrice('£1.5')).toBe(150)
    expect(typedPrice('99')).toBe(99)
    expect(typedPrice('17500')).toBe(17500)
    for (const bad of ['', '0', 'abc', '1,75', '-5', '1.999', '1.7.5']) expect(typedPrice(bad)).toBeNull()
  })

  it('a looked-up name is one tidy line, with the brand and size when the name lacks them', () => {
    expect(tidyName('Energy Drink', 'Red Bull', '250 ml')).toBe('Red Bull Energy Drink 250 ml')
    expect(tidyName('Red Bull Energy Drink 250ml', 'Red Bull', '250 ml')).toBe('Red Bull Energy Drink 250ml')
    expect(tidyName('  Crisps\n\tReady   Salted ', 'Walkers, PepsiCo')).toBe('Walkers Crisps Ready Salted')
    expect(tidyName('', 'Brand')).toBe('')
    expect(tidyName(undefined)).toBe('')
    expect(tidyName('x'.repeat(200)).length).toBe(80)
  })

  it('a barcode is asked for in the ways it may have been saved', () => {
    expect(barcodeForms('90493317')).toEqual(['90493317', '000090493317', '0000090493317', '00000090493317'])
    expect(barcodeForms('0012345678905')).toContain('12345678905')
    expect(barcodeForms('0012345678905')).toContain('012345678905')
    expect(barcodeForms('ABC-1')).toEqual(['ABC-1'])
    expect(barcodeForms('  ')).toEqual([])
  })

  it('only a real barcode is ever looked up, and a miss is just "nothing found"', async () => {
    process.env.TILL_FAKE_LOOKUP = '50123456=Fizzy Orange 330ml'
    try {
      expect(await lookUpName('50123456', null)).toEqual({ name: 'Fizzy Orange 330ml', source: 'UPCitemdb' })
      expect(await lookUpName('50123457', null)).toBeNull()
      for (const bad of ['', '123', 'abc123456', '50123456/../x', '5012 3456', '123456789012345']) expect(await lookUpName(bad, 'token')).toBeNull()
    } finally { delete process.env.TILL_FAKE_LOOKUP }
  })
})
