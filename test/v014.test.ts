// v0.14.0: scale labels, pack barcodes, cash in and out of the drawer, cashback.
import { describe, expect, it } from 'vitest'
import { ean13CheckOk, isScaleItem, readScaleLabel } from '../src/shared/scale'
import { buildPackIndex, checkPack, findPack } from '../src/shared/packs'
import { buildIndex, type Product } from '../src/shared/products'
import { addProduct, emptyBasket, MAX_QTY, totals } from '../src/shared/basket'
import { buildSale, withReceipt } from '../src/shared/sale'
import { buildReport, reportLines, type DayInfo } from '../src/shared/report'
import { buildReceipt } from '../src/shared/receipt'
import { cashSlip } from '../src/shared/cash'
import { auditRow } from '../src/shared/audit'
import { toText } from '../src/shared/escpos'

// Makes a valid 13-digit barcode from its first 12 digits.
function ean(first12: string): string {
  let sum = 0
  for (let i = 0; i < 12; i++) sum += Number(first12[i]) * (i % 2 === 0 ? 1 : 3)
  return first12 + String((10 - (sum % 10)) % 10)
}

const cola: Product = { id: 'p-cola', name: 'Cola can', barcode: '5000112637922', pricePence: 95, vatRate: 0.2 }
const ham: Product = { id: 'p-ham', name: 'Deli ham', barcode: '0212345', pricePence: null, vatRate: 0 }
const cheese: Product = { id: 'p-cheese', name: 'Cheddar', barcode: '2054321', pricePence: null, vatRate: 0 }

describe('scale labels', () => {
  it('checks the last digit of a barcode', () => {
    expect(ean13CheckOk('5000112637922')).toBe(true)
    expect(ean13CheckOk('5000112637923')).toBe(false)
    expect(ean13CheckOk('123')).toBe(false)
  })

  it('reads the price from the last 4 digits', () => {
    const label = ean('021234500345') // item 0212345, price check digit 0, £3.45
    expect(readScaleLabel(label, 'price4')).toEqual({ item: '0212345', pricePence: 345 })
  })

  it('reads the price from the last 5 digits', () => {
    const label = ean('205432101250') // item 2054321, £12.50
    expect(readScaleLabel(label, 'price5')).toEqual({ item: '2054321', pricePence: 1250 })
  })

  it('accepts a label whose leading 0 the scanner dropped', () => {
    const label = ean('021234500345')
    expect(readScaleLabel(label.slice(1), 'price4')).toEqual({ item: '0212345', pricePence: 345 })
  })

  it('reads nothing when switched off, for ordinary barcodes, a wrong check digit or a zero price', () => {
    const label = ean('021234500345')
    expect(readScaleLabel(label, 'off')).toBeNull()
    expect(readScaleLabel('5000112637922', 'price4')).toBeNull()
    expect(readScaleLabel(label.slice(0, 12) + ((Number(label[12]) + 1) % 10), 'price4')).toBeNull()
    expect(readScaleLabel(ean('021234500000'), 'price4')).toBeNull()
  })

  it('finds the product by the 7 digits the label starts with', () => {
    const index = buildIndex([cola, ham, cheese])
    expect(isScaleItem('0212345')).toBe(true)
    expect(isScaleItem('5000112637922')).toBe(false)
    expect(index.byScaleItem.get(readScaleLabel(ean('021234500345'), 'price4')!.item)).toBe(ham)
    expect(index.byScaleItem.get(readScaleLabel(ean('205432101250'), 'price5')!.item)).toBe(cheese)
    expect(index.byScaleItem.size).toBe(2)
  })
})

describe('pack barcodes', () => {
  const byId = new Map([cola, ham].map((p) => [p.id, p]))
  const packs = buildPackIndex([{ id: 'k1', barcode: '05000112637939', productId: 'p-cola', quantity: 6 }, { id: 'k2', barcode: '111111', productId: 'gone', quantity: 4 }])

  it('finds the product and how many, whatever zeros the scanner adds', () => {
    expect(findPack(packs, '5000112637939', byId)).toMatchObject({ product: cola, pack: { quantity: 6 } })
    expect(findPack(packs, '05000112637939', byId)?.pack.quantity).toBe(6)
  })

  it('is nothing for an unknown barcode or a pack whose product was removed', () => {
    expect(findPack(packs, '999', byId)).toBeNull()
    expect(findPack(packs, '111111', byId)).toBeNull()
    expect(findPack(packs, '', byId)).toBeNull()
  })

  it('refuses a pack of one, or a barcode that is not digits', () => {
    expect(() => checkPack({ barcode: '5000112637939', quantity: 1 })).toThrow()
    expect(() => checkPack({ barcode: 'abc', quantity: 6 })).toThrow()
    expect(() => checkPack({ barcode: '5000112637939', quantity: 6 })).not.toThrow()
  })

  it('puts the whole pack in the basket as one line, and a second pack adds to it', () => {
    let { basket } = addProduct(emptyBasket, cola, 'l1', undefined, 6)
    expect(basket.lines).toHaveLength(1)
    expect(basket.lines[0].qty).toBe(6)
    expect(totals(basket).totalPence).toBe(570)
    basket = addProduct(basket, cola, 'l2', undefined, 6).basket
    expect(basket.lines).toHaveLength(1)
    expect(basket.lines[0].qty).toBe(12)
    expect(() => addProduct(emptyBasket, cola, 'l3', undefined, MAX_QTY + 1)).toThrow()
  })
})

let n = 0
const newId = () => `id-${++n}`
const day: DayInfo = { id: 'day-1', zNumber: 4, openedAt: '2026-12-07T08:00:00.000Z', openedBy: null, floatPence: 5000, closedAt: null, closedBy: null, countedPence: null, report: null }
const basket = addProduct(emptyBasket, cola, 'l1', undefined, 2).basket // £1.90
const sale = (tender: Parameters<typeof buildSale>[0]['tender'], cashbackPence?: number) =>
  withReceipt(buildSale({ basket, orgId: 'org', tillId: 'till', soldAt: new Date('2026-12-07T10:00:00Z'), tender, newId, cashbackPence }), 'T1', ++n)
const audit = (action: 'paid_out' | 'cash_lift', amountPence: number) =>
  auditRow({ id: newId(), orgId: 'org', tillId: 'till', at: new Date('2026-12-07T11:00:00Z'), staffId: null, action, reason: 'Window cleaner', amountPence })

describe('cashback', () => {
  it('is kept with a card sale, and the payment is still exactly the sale total', () => {
    const record = sale({ method: 'card' }, 1000)
    expect(record.cashbackPence).toBe(1000)
    expect(record.payments).toHaveLength(1)
    expect(record.payments[0].amount).toBe(1.9)
    expect(record.sale.total).toBe(1.9)
  })

  it('is refused on a sale with any cash in it', () => {
    expect(() => sale({ method: 'cash', tenderedPence: 500 }, 1000)).toThrow(/wholly by card/)
    expect(() => sale([{ method: 'cash', tenderedPence: 100, amountPence: 100 }, { method: 'card', amountPence: 90 }], 1000)).toThrow(/wholly by card/)
  })

  it('shows on the receipt with what the card machine took', () => {
    const text = toText(buildReceipt({ record: sale({ method: 'card' }, 1000), shop: { name: 'Shop', address: null, vatNumber: null, footer: null }, tillName: 'Till 1', timeZone: 'Europe/London' }), 42)
    expect(text).toMatch(/Cashback\s+£10\.00/)
    expect(text).toMatch(/Taken on card\s+£11\.90/)
  })
})

describe('the day report with cash moved in and out', () => {
  const sales = [sale({ method: 'cash', tenderedPence: 500 }), sale({ method: 'card' }, 1000), sale({ method: 'card' })]
  const audits = [audit('paid_out', 1500), audit('paid_out', 250), audit('cash_lift', 2000)]
  const report = buildReport({ kind: 'Z', day, tillName: 'Till 1', sales, refunds: [], audits, at: new Date('2026-12-07T18:00:00Z'), countedPence: 440, cardMachinePence: 1380 })

  it('takes paid outs, lifts and cashback off what should be in the drawer', () => {
    // float 5000 + cash sale 190 - paid out 1750 - lift 2000 - cashback 1000
    expect(report.drawer.expectedPence).toBe(440)
    expect(report.drawer.differencePence).toBe(0)
    expect(report.cashMoves).toEqual({ paidOut: { count: 2, pence: 1750 }, lifts: { count: 1, pence: 2000 }, cashback: { count: 1, pence: 1000 } })
    expect(report.drawer).toMatchObject({ paidOutPence: 1750, liftsPence: 2000, cashbackPence: 1000 })
  })

  it('leaves the takings alone: none of it is a sale', () => {
    expect(report.sales.totalPence).toBe(570)
    expect(report.payments).toEqual({ cashPence: 190, cardPence: 380 })
  })

  it('expects the card machine to have taken the cashback too', () => {
    expect(report.cardCheck).toEqual({ tillPence: 1380, machinePence: 1380, differencePence: 0 })
  })

  it('prints each of them', () => {
    const text = toText(reportLines(report, { name: 'Shop', address: null, vatNumber: null, footer: null }, 'Europe/London'), 48)
    expect(text).toMatch(/Paid out \(2\)\s+-£17\.50/)
    expect(text).toMatch(/Lifted to the safe \(1\)\s+-£20\.00/)
    expect(text).toMatch(/Cashback given \(1\)\s+-£10\.00/)
    expect(text).toMatch(/Cashback on cards\s+£10\.00/)
    expect(text).toMatch(/Exactly right/)
  })

  it('a day with none of them prints as before', () => {
    const plain = buildReport({ kind: 'X', day, tillName: 'Till 1', sales: [sales[0]], refunds: [], audits: [], at: new Date('2026-12-07T12:00:00Z') })
    expect(plain.drawer.expectedPence).toBe(5190)
    expect(toText(reportLines(plain, { name: 'Shop', address: null, vatNumber: null, footer: null }), 48)).not.toMatch(/Paid out|Lifted|Cashback/)
  })
})

describe('the slip for the drawer', () => {
  it('says what was taken and why', () => {
    const text = toText(cashSlip({ kind: 'paid_out', amountPence: 1500, reason: 'Window cleaner', shopName: 'Shop', tillName: 'Till 1', by: null, at: new Date('2026-12-07T11:00:00Z'), timeZone: 'Europe/London' }), 42)
    expect(text).toMatch(/PAID OUT/)
    expect(text).toMatch(/£15\.00/)
    expect(text).toMatch(/For: Window cleaner/)
  })
})
