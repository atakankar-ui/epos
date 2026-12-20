// v0.20.1: fixes from the ten-area audit that are not covered by the sync and scanner tests.
import { startDay } from './helpers/day'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { blockedKey } from '../src/shared/keys'
import { LocalDb } from '../src/main/db'
import { addProduct, emptyBasket } from '../src/shared/basket'
import { buildSale } from '../src/shared/sale'
import type { Binding } from '../src/shared/local'

describe('keys that do nothing on an installed till', () => {
  it('blocks the developer tools, reload, close, quit, zoom and print', () => {
    for (const key of ['I', 'i', 'J', 'r', 'R', 'w', 'q', 'p', 'u', '+', '=', '-', '0']) expect(blockedKey({ key, control: true })).toBe(true)
    expect(blockedKey({ key: 'I', control: true, shift: true })).toBe(true)
    expect(blockedKey({ key: 'F12' })).toBe(true)
    expect(blockedKey({ key: 'F5' })).toBe(true)
    expect(blockedKey({ key: 'r', meta: true })).toBe(true)
  })

  it('leaves selling keys, full screen and Alt+F4 alone', () => {
    for (const key of ['0', '5', 'r', 'Enter', 'Tab', 'Backspace', 'Escape', 'F11', 'a']) expect(blockedKey({ key })).toBe(false)
    expect(blockedKey({ key: 'F4', alt: true })).toBe(false)
  })
})

describe('wrong PIN tries are remembered per person', () => {
  const store = new Map<string, string>()
  beforeEach(() => {
    store.clear()
    ;(globalThis as unknown as { localStorage: unknown }).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) }
  })

  it('five wrong tries lock that person for 30 seconds, and closing the pad does not reset the count', async () => {
    const { noteWrongPin, readPinTries, clearPinTries, lockMs, lockWait } = await import('../src/renderer/src/lib/pinTries')
    const now = 1_000_000
    for (let i = 1; i <= 4; i++) expect(noteWrongPin('amy', now).lockedUntil).toBe(0)
    expect(readPinTries('amy')).toEqual({ wrong: 4, lockedUntil: 0 }) // "the pad was closed and opened again": still 4
    expect(noteWrongPin('amy', now).lockedUntil).toBe(now + 30_000)
    expect(readPinTries('bob')).toEqual({ wrong: 0, lockedUntil: 0 }) // someone else is not locked
    for (let i = 6; i <= 9; i++) noteWrongPin('amy', now)
    expect(noteWrongPin('amy', now).lockedUntil).toBe(now + 60_000) // each further five doubles the wait
    expect([5, 10, 15, 20, 25, 30, 500].map(lockMs)).toEqual([30_000, 60_000, 120_000, 240_000, 480_000, 900_000, 900_000])
    expect(lockMs(7)).toBe(0)
    clearPinTries('amy') // the right PIN
    expect(readPinTries('amy')).toEqual({ wrong: 0, lockedUntil: 0 })
    expect(lockWait(30_000)).toBe('30 seconds')
    expect(lockWait(240_000)).toBe('4 minutes')
  })

  it('10,000 four-digit guesses would take weeks, not minutes', async () => {
    const { lockMs } = await import('../src/renderer/src/lib/pinTries')
    let total = 0
    for (let wrong = 1; wrong <= 10_000; wrong++) total += lockMs(wrong)
    expect(total / 86_400_000).toBeGreaterThan(20) // days of waiting alone
  })
})

describe('a damaged file, and putting a backup back', () => {
  const binding: Binding = { orgId: 'org', orgName: 'Test Shop', userId: 'u', email: 'e', tillId: 'till', tillName: 'Till 1', receiptPrefix: 'T1' }
  let dir: string, n = 0
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'till-0201-')) })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))
  const sale = (db: LocalDb) => db.saveSale(buildSale({ basket: addProduct(emptyBasket, { id: 'p1', name: 'Cola', barcode: '111', pricePence: 149, vatRate: 0.2 }, 'l').basket, orgId: 'org', tillId: 'till', soldAt: new Date(), tender: { method: 'cash', tenderedPence: 149 }, newId: () => `id-${++n}` }))

  it('a file that is not a database at all is refused, and is not left locked', () => {
    const junk = join(dir, 'junk.sqlite')
    writeFileSync(junk, 'this is not a database, as after a bad disk or a power cut')
    expect(() => new LocalDb(junk)).toThrow()
    rmSync(junk) // throws on Windows if the file were still held open
  })

  it('one unreadable sale does not stop the till from starting', () => {
    const file = join(dir, 'till.sqlite')
    let db = new LocalDb(file); db.bind(binding); startDay(db)
    const good = sale(db); const bad = sale(db)
    db.close()
    const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite')
    const raw = new DatabaseSync(file)
    raw.prepare("update sales set payload = '{\"sale\": ' where id = ?").run(bad.sale.id)
    raw.prepare("delete from meta where key = 'fast_columns'").run() // as on the first start of the new version
    raw.close()
    db = new LocalDb(file)
    expect(db.findSale(good.sale.receipt_no)?.sale.id).toBe(good.sale.id)
    expect(db.findSale(bad.sale.receipt_no)).toBeNull()
    expect(db.getState().waiting).toBe(2) // both are still in the file
    db.close()
  })

  it('a whole file passes the check; a file cut short does not open or does not pass', () => {
    const file = join(dir, 'till.sqlite')
    const db = new LocalDb(file); db.bind(binding); startDay(db)
    for (let i = 0; i < 40; i++) sale(db)
    expect(() => db.check()).not.toThrow()
    const backup = db.backup(join(dir, 'backups'))
    db.close()
    const cut = join(dir, 'cut.sqlite')
    copyFileSync(backup, cut)
    const bytes = require('node:fs').readFileSync(cut) as Buffer
    writeFileSync(cut, bytes.subarray(0, Math.floor(bytes.length * 0.6)))
    expect(() => { const d = new LocalDb(cut); try { d.check() } finally { d.close() } }).toThrow()
    rmSync(cut) // and the till has let go of the damaged file: on Windows a file still held open cannot be moved aside
  }, 30_000)

  it('after a restore every number run is well clear, even one never used, and stale things are cleared', () => {
    const file = join(dir, 'till.sqlite')
    const db = new LocalDb(file); db.bind(binding); startDay(db)
    sale(db)
    db.setParked([{ id: 'x', basket: emptyBasket, parkedAt: new Date().toISOString(), staffId: null }])
    db.setMeta('equipment_check', '{"completedAt":"2026-12-01T10:00:00Z","answers":{}}')
    db.setMeta('next_seq:till', '99990') // just under a round number: the old rule moved this by only 11
    db.afterRestore()
    expect(db.getMeta('next_seq:till')).toBe('200001')
    expect(db.getMeta('next_refund_seq:till')).toBe('20001') // never used before the restore, still moved
    expect(db.getMeta('next_z:till')).toBe('201')
    expect(db.getParked()).toEqual([])
    expect(db.getMeta('equipment_check')).toBeNull()
    expect(sale(db).sale.receipt_no).toBe('T1-200001')
    db.close()
  })
})
