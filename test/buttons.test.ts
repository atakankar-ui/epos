import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { LocalDb } from '../src/main/db'
import { buttonsOn, nextPosition, tabsOf, type QuickButton } from '../src/shared/buttons'
import { buildIndex, matchAll, toProduct, type Product } from '../src/shared/products'

const bread: Product = { id: 'p1', name: 'Bread roll', barcode: null, pricePence: 45, vatRate: 0 }
const mirror: Product = { id: 'p2', name: 'Daily Mirror', barcode: null, pricePence: 130, vatRate: 0 }
const vodka: Product = { id: 'p3', name: 'Smirnoff Vodka 70cl', barcode: '5', pricePence: 1699, vatRate: 0.2, minAge: 18 }
const buttons: QuickButton[] = [
  { id: 'b3', productId: 'p2', tab: 'Papers', colour: '#e2e8f0', position: 3 },
  { id: 'b1', productId: 'p1', tab: 'Bakery', colour: '#fef3c7', position: 1 },
  { id: 'b2', productId: 'gone', tab: 'Bakery', colour: '#fef3c7', position: 2 },
  { id: 'b4', productId: 'p3', tab: 'Bakery', colour: '#fee2e2', position: 4 },
]

describe('product buttons', () => {
  it('tabs come in the order the shop made them', () => {
    expect(tabsOf(buttons)).toEqual(['Bakery', 'Papers'])
    expect(tabsOf([])).toEqual([])
  })

  it('a tab lists its buttons in order, skipping any whose product has gone', () => {
    const products = new Map([bread, mirror, vodka].map((p) => [p.id, p]))
    expect(buttonsOn(buttons, 'Bakery', products).map((x) => [x.button.id, x.product.name])).toEqual([['b1', 'Bread roll'], ['b4', 'Smirnoff Vodka 70cl']])
    expect(buttonsOn(buttons, 'Papers', products)).toHaveLength(1)
    expect(buttonsOn(buttons, 'Nothing', products)).toEqual([])
  })

  it('a new button goes after all the others', () => {
    expect(nextPosition(buttons)).toBe(5)
    expect(nextPosition([])).toBe(1)
  })
})

describe('age-restricted products', () => {
  it('reads the age from the database row, and leaves it off everything else', () => {
    expect(toProduct({ id: 'x', name: 'Vodka', till_name: null, barcode: '1', retail_price: 16.99, vat_rate: 0.2, min_age: 18 }).minAge).toBe(18)
    expect('minAge' in toProduct({ id: 'x', name: 'Bread', till_name: null, barcode: '1', retail_price: 1, vat_rate: 0, min_age: null })).toBe(false)
    expect('minAge' in toProduct({ id: 'x', name: 'Bread', till_name: null, barcode: '1', retail_price: 1, vat_rate: 0 })).toBe(false) // a database with no age column yet
  })

  it('finds every product matching a word, for marking many at once', () => {
    const index = buildIndex([bread, mirror, vodka, { ...vodka, id: 'p4', name: 'Glens Vodka 35cl' }])
    expect(matchAll(index, 'vodka').map((p) => p.id)).toEqual(['p3', 'p4'])
    expect(matchAll(index, 'vodka 70cl').map((p) => p.id)).toEqual(['p3'])
    expect(matchAll(index, '  ')).toEqual([])
    expect(matchAll(index, 'vodka', 1)).toHaveLength(1)
  })

  it('the till\'s own storage keeps the age, and upgrades a till installed before age checks existed', () => {
    const dir = mkdtempSync(join(tmpdir(), 'till-db-'))
    const file = join(dir, 'till.sqlite')
    try {
      // An "old" till: a products table with no age column, and a product already in it.
      const old = new DatabaseSync(file)
      old.exec("create table products (id text primary key, name text not null, barcode text, price_pence integer, vat_rate real); insert into products values ('p1', 'Bread roll', null, 45, 0)")
      old.close()
      const db = new LocalDb(file)
      expect(db.getProducts()).toEqual([bread])
      db.upsertProduct(vodka)
      db.upsertProduct({ ...bread, minAge: 16 })
      expect(db.getProducts().map((p) => [p.id, p.minAge])).toEqual([['p1', 16], ['p3', 18]])
      db.replaceProducts([bread, vodka])
      expect(db.getProducts()).toEqual([bread, vodka])
      db.setButtons(buttons)
      expect(db.getButtons()).toEqual(buttons)
      db.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
