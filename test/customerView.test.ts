// What the customer sees: the pure view function and the 2 x 20 formatter.
import { describe, expect, it } from 'vitest'
import { addMiscItem, addProduct, emptyBasket, setQty, voidLine, type Basket } from '../src/shared/basket'
import { cleanView, customerView, lineDisplayBytes, lineDisplayRows, type CustomerView, type SellingState } from '../src/shared/customerView'
import type { Product } from '../src/shared/products'

const cola: Product = { id: 'p1', name: 'COLA 500ML', barcode: '111', pricePence: 149, vatRate: 0.2 }
const long: Product = { id: 'p2', name: 'Extra Mature Cheddar Cheese Farmhouse 350g', barcode: '222', pricePence: 123456, vatRate: 0 }
const state = (basket: Basket, more: Partial<SellingState> = {}): SellingState => ({ shopName: 'Corner Shop', basket, focusId: null, paying: null, thanks: false, ...more })

describe('what the customer sees', () => {
  it('idle: the shop name and Welcome', () => {
    expect(customerView(state(emptyBasket))).toEqual({ kind: 'idle', shopName: 'Corner Shop' })
  })

  it('an item: the line just added, its quantity and price, and the running total', () => {
    let { basket, lineId } = addProduct(emptyBasket, cola, 'a')
    basket = setQty(basket, lineId, 3)
    basket = addMiscItem(basket, 250, 'b')
    expect(customerView(state(basket, { focusId: 'a' }))).toEqual({
      kind: 'item', shopName: 'Corner Shop', itemCount: 4, totalPence: 697,
      line: { name: 'COLA 500ML', qty: 3, pence: 447 },
      lines: [{ name: 'COLA 500ML', qty: 3, pence: 447 }, { name: 'Misc item', qty: 1, pence: 250 }],
    })
  })

  it('a voided line shows the new total and no line', () => {
    let { basket } = addProduct(emptyBasket, cola, 'a')
    basket = addMiscItem(basket, 250, 'b')
    basket = voidLine(basket, 'b')
    const view = customerView(state(basket, { focusId: 'b' }))
    expect(view).toMatchObject({ kind: 'item', line: null, totalPence: 149, lines: [{ name: 'COLA 500ML' }] })
  })

  it('voiding everything goes back to Welcome', () => {
    const basket = voidLine(addProduct(emptyBasket, cola, 'a').basket, 'a')
    expect(customerView(state(basket))).toEqual({ kind: 'idle', shopName: 'Corner Shop' })
  })

  it('only the last 5 lines are listed', () => {
    let basket = emptyBasket
    for (let i = 1; i <= 8; i++) basket = addMiscItem(basket, i * 100, `l${i}`)
    const view = customerView(state(basket, { focusId: 'l8' }))
    expect(view.kind === 'item' && view.lines.map((l) => l.pence)).toEqual([400, 500, 600, 700, 800])
  })

  it('paying: the total, then the cash given and the change', () => {
    const basket = addProduct(emptyBasket, cola, 'a').basket
    expect(customerView(state(basket, { paying: { method: null, givenPence: null, changePence: null, paid: false } }))).toMatchObject({ kind: 'total', totalPence: 149, givenPence: null, changePence: null, paid: false })
    expect(customerView(state(basket, { paying: { method: 'cash', givenPence: 500, changePence: 351, paid: true } }))).toMatchObject({ kind: 'total', totalPence: 149, method: 'cash', givenPence: 500, changePence: 351, paid: true })
  })

  it('after the sale: thanks, whatever else is going on', () => {
    expect(customerView(state(emptyBasket, { thanks: true }))).toEqual({ kind: 'thanks', shopName: 'Corner Shop' })
  })

  it('never carries cashback, staff names or refund details: the view has no place for them', () => {
    const keys = new Set<string>()
    const basket = addProduct(emptyBasket, cola, 'a').basket
    for (const v of [customerView(state(basket, { focusId: 'a' })), customerView(state(basket, { paying: { method: 'card', givenPence: null, changePence: null, paid: true } }))]) Object.keys(v).forEach((k) => keys.add(k))
    expect([...keys].sort()).toEqual(['changePence', 'givenPence', 'itemCount', 'kind', 'line', 'lines', 'method', 'paid', 'shopName', 'totalPence'])
  })

  it('what arrives from the screen is cleaned before it is drawn', () => {
    expect(cleanView(null)).toEqual({ kind: 'idle', shopName: '' })
    expect(cleanView({ kind: 'item', shopName: 'A\nB', line: { name: 'x'.repeat(200), qty: 'lots', pence: 1.5 }, lines: 'no', itemCount: 2, totalPence: 300, staff: 'Amy' }))
      .toEqual({ kind: 'item', shopName: 'A B', line: { name: 'x'.repeat(80), qty: 1, pence: 0 }, lines: [], itemCount: 2, totalPence: 300 })
    expect(cleanView({ kind: 'total', totalPence: 100, method: 'cheque', givenPence: '5', changePence: 20, paid: 1 })).toMatchObject({ method: null, givenPence: null, changePence: 20, paid: false })
  })
})

describe('the two-line display: 2 rows of 20', () => {
  const rows = (view: CustomerView, pound = '£') => lineDisplayRows(view, 20, pound)
  const item = (basket: Basket, focusId: string) => customerView(state(basket, { focusId }))

  it('every row is exactly 20 characters, whatever is in it', () => {
    const big = addProduct(emptyBasket, long, 'a').basket
    const views: CustomerView[] = [
      { kind: 'idle', shopName: 'A Very Long Shop Name Indeed Ltd' }, { kind: 'thanks', shopName: 'Corner Shop' }, { kind: 'identify' },
      item(big, 'a'), customerView(state(big, { paying: { method: 'cash', givenPence: 200000, changePence: 76544, paid: true } })),
    ]
    for (const v of views) for (const pound of ['£', 'GBP']) for (const r of rows(v, pound)) expect(r).toHaveLength(20)
  })

  it('an item: the name cut to fit with the price whole, then the total', () => {
    const basket = addProduct(emptyBasket, cola, 'a').basket
    expect(rows(item(basket, 'a'))).toEqual(['COLA 500ML     £1.49', 'TOTAL          £1.49'])
    expect(rows(item(setQty(basket, 'a', 3), 'a'))).toEqual(['3x COLA 500ML  £4.47', 'TOTAL          £4.47'])
    expect(rows(item(addProduct(emptyBasket, long, 'a').basket, 'a'))).toEqual(['Extra Matur £1234.56', 'TOTAL       £1234.56'])
    expect(rows(item(addProduct(emptyBasket, long, 'a').basket, 'a'), 'GBP')).toEqual(['Extra Mat GBP1234.56', 'TOTAL     GBP1234.56'])
  })

  it('paying: TOTAL and CHANGE', () => {
    const basket = addProduct(emptyBasket, cola, 'a').basket
    expect(rows(customerView(state(basket, { paying: { method: 'cash', givenPence: 500, changePence: 351, paid: true } })))).toEqual(['TOTAL          £1.49', 'CHANGE         £3.51'])
    expect(rows(customerView(state(basket, { paying: { method: 'cash', givenPence: 100, changePence: null, paid: false } })))).toEqual(['TOTAL          £1.49', 'CASH           £1.00'])
    expect(rows(customerView(state(basket, { paying: { method: 'card', givenPence: null, changePence: null, paid: false } })))[1].trim()).toBe('Card')
  })

  it('idle and thanks are centred; accents and odd letters never reach the display', () => {
    expect(rows({ kind: 'idle', shopName: 'Café Żabka 🍺' })).toEqual(['    Cafe Zabka ?    ', '      Welcome       '])
    expect(rows({ kind: 'thanks', shopName: 'Corner Shop' })).toEqual(['     Thank you      ', '    Corner Shop     '])
  })

  it('the bytes: clear, then 40 plain characters, with the pound sign as the display knows it', () => {
    const view = item(addProduct(emptyBasket, cola, 'a').basket, 'a')
    const epson = lineDisplayBytes(view, 'escpos')
    expect(epson).toHaveLength(41)
    expect(epson[0]).toBe(0x0c)
    expect([...epson].filter((b) => b === 0x9c)).toHaveLength(2)
    expect([...epson].every((b) => b === 0x0c || b === 0x9c || (b >= 0x20 && b <= 0x7e))).toBe(true)
    const cd = lineDisplayBytes(view, 'cd5220')
    expect(cd).toHaveLength(41)
    expect(Buffer.from(cd.slice(1)).toString('latin1')).toBe('COLA 500ML   GBP1.49TOTAL        GBP1.49')
  })
})
