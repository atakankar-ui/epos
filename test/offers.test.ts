import { describe, expect, it } from 'vitest'
import { addProduct, discountAll, emptyBasket, lineTotalPence, overridePrice, setDiscount, setQty, totals, voidLine, type Basket } from '../src/shared/basket'
import { applyOffers, offerName, type Offer } from '../src/shared/offers'
import { buildSale, withReceipt } from '../src/shared/sale'
import { buildReceipt } from '../src/shared/receipt'
import { buildRefund } from '../src/shared/refund'
import { toText } from '../src/shared/escpos'
import type { Product } from '../src/shared/products'

const crisps: Product = { id: 'c1', name: 'Ready Salted', barcode: '1', pricePence: 95, vatRate: 0.2 }
const cheese: Product = { id: 'c2', name: 'Cheese & Onion', barcode: '2', pricePence: 95, vatRate: 0.2 }
const posh: Product = { id: 'c3', name: 'Posh Crisps', barcode: '3', pricePence: 150, vatRate: 0.2 }
const cola: Product = { id: 'p1', name: 'Cola', barcode: '9', pricePence: 149, vatRate: 0.2 }
const threeFor250: Offer = { id: 'o1', name: '3 for £2.50', quantity: 3, pricePence: 250, productIds: ['c1', 'c2', 'c3'] }
const bogof: Offer = { id: 'o2', name: '2 for £1.49', quantity: 2, pricePence: 149, productIds: ['p1'] }

function basket(...items: Array<[Product, number]>): Basket {
  let b = emptyBasket
  items.forEach(([p, qty], i) => { b = setQty(addProduct(b, p, `l${i}`).basket, `l${i}`, qty) })
  return b
}
const total = (b: Basket, offers = [threeFor250, bogof]) => totals(applyOffers(b, offers)).totalPence

describe('multi-buy offers', () => {
  it('names an offer the way a shelf label would', () => {
    expect([offerName(3, 250), offerName(2, 300), offerName(2, 149)]).toEqual(['3 for £2.50', '2 for £3', '2 for £1.49'])
  })

  it('3 for £2.50 on one product: nothing off for 2, a set for 3, leftovers at full price', () => {
    expect(total(basket([crisps, 2]))).toBe(190)
    expect(total(basket([crisps, 3]))).toBe(250)
    expect(total(basket([crisps, 4]))).toBe(250 + 95)
    expect(total(basket([crisps, 6]))).toBe(500)
    expect(total(basket([crisps, 7]))).toBe(500 + 95)
  })

  it('mix and match: different products in the group make up a set together', () => {
    const b = applyOffers(basket([crisps, 1], [cheese, 2]), [threeFor250])
    expect(totals(b)).toMatchObject({ totalPence: 250, offerPence: 35, discountPence: 35 })
    expect(b.lines.map((l) => l.offer)).toEqual([{ name: '3 for £2.50', pence: 13 }, { name: '3 for £2.50', pence: 22 }]) // 11 or 12p an item, adding up to exactly 35
    expect(b.lines.reduce((s, l) => s + lineTotalPence(l), 0)).toBe(250)
  })

  it('the dearest items go into the set first, so a mixed basket gets the best saving', () => {
    // 2 posh (150) + 2 plain (95): the set is posh, posh, plain = 395 -> 250; one plain left at 95
    expect(total(basket([crisps, 2], [posh, 2]))).toBe(250 + 95)
  })

  it('buy one get one free is "2 for the price of 1"', () => {
    expect(total(basket([cola, 2]))).toBe(149)
    expect(total(basket([cola, 3]))).toBe(298)
    expect(total(basket([cola, 4]))).toBe(298)
  })

  it('two different offers in one basket each apply to their own products', () => {
    expect(total(basket([crisps, 3], [cola, 2]))).toBe(250 + 149)
  })

  it('never makes anything dearer: a "set" that costs less at normal prices is left alone', () => {
    const cheap: Product = { ...crisps, id: 'c9', pricePence: 50 }
    expect(total(basket([cheap, 3]), [{ ...threeFor250, productIds: ['c9'] }])).toBe(150)
  })

  it('voided lines, misc items and lines with a manager\'s price change do not count', () => {
    expect(total(voidLine(basket([crisps, 2], [cheese, 1]), 'l1'))).toBe(190)
    expect(total(overridePrice(basket([crisps, 3]), 'l0', 50))).toBe(150)
  })

  it('is worked out fresh each time: taking an item away removes the saving', () => {
    const three = applyOffers(basket([crisps, 3]), [threeFor250])
    expect(totals(three).totalPence).toBe(250)
    const two = applyOffers(setQty(three, 'l0', 2), [threeFor250])
    expect(totals(two)).toMatchObject({ totalPence: 190, offerPence: 0 })
    expect(two.lines[0].offer).toBeUndefined()
    expect(totals(applyOffers(three, [])).totalPence).toBe(285) // the offer was switched off
  })

  it('a manager\'s discount comes off the offer price, not the shelf price', () => {
    const b = applyOffers(setDiscount(basket([crisps, 3]), 'l0', { kind: 'percent', value: 10 }), [threeFor250])
    expect(totals(b)).toMatchObject({ totalPence: 225, offerPence: 35, discountPence: 60 })
    const whole = applyOffers(discountAll(applyOffers(basket([crisps, 3], [cola, 1]), [threeFor250]), { kind: 'amount', pence: 99 }), [threeFor250])
    expect(totals(whole).totalPence).toBe(250 + 149 - 99)
  })

  it('the sale row, the receipt and a refund all carry the offer', () => {
    let n = 0
    const b = applyOffers(basket([crisps, 3], [cola, 1]), [threeFor250])
    const record = withReceipt(buildSale({ basket: b, orgId: 'o', tillId: 't', soldAt: new Date('2026-11-29T10:00:00Z'), tender: { method: 'cash', tenderedPence: 500 }, newId: () => `id-${++n}` }), 'T1', 1)
    expect(record.sale).toMatchObject({ total: 3.99, discount_total: 0.35 })
    expect(record.items[0]).toMatchObject({ quantity: 3, unit_price: 0.95, discount_amount: 0.35, line_total: 2.5, vat_amount: 0.42 })
    expect(record.offers).toEqual({ [record.items[0].id]: { name: '3 for £2.50', pence: 35 } })
    const text = toText(buildReceipt({ record, shop: { name: 'Shop', address: null, vatNumber: null, footer: null }, tillName: 'Till 1', timeZone: 'UTC' }), 32)
    expect(text).toContain('Ready Salted               £2.85\n  3 x £0.95\n  Offer 3 for £2.50       -£0.35')
    expect(text).not.toContain('  Discount')
    expect(text).toContain('You saved                  £0.35')
    // Refunding one of the three gives back a third of what was paid for them.
    const refund = buildRefund({ record, picks: { [record.items[0].id]: 1 }, already: {}, reason: 'Faulty', staffId: null, approvedBy: null, returnToStock: true, orgId: 'o', tillId: 't', at: new Date(), newId: () => `r-${++n}` })
    expect(refund.refund.total).toBe(0.83)
  })
})
