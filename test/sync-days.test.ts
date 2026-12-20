// (Not in the main type check: it pulls in screen-side code, which is checked with the screens.)
// The real sender (lib/sync.ts) and the real till storage, against a stand-in for the shop database that
// keeps the database's own rules: one open day per till, a sale needs its day, a line needs its product,
// and changing a row that is not there is not an error. These are the situations in which, before
// v0.20.1, a till could stop sending for good.
import { startDay } from './helpers/day'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LocalDb } from '../src/main/db'
import { addProduct, emptyBasket } from '../src/shared/basket'
import { buildSale } from '../src/shared/sale'
import { buildReport } from '../src/shared/report'
import type { Binding } from '../src/shared/local'

type Row = Record<string, unknown> & { id: string }
const server = {
  mode: 'ok' as 'ok' | 'offline' | 'unwell' | 'other-shop',
  days: new Map<string, Row>(), sales: new Map<string, Row>(), sale_items: new Map<string, Row>(), payments: new Map<string, Row>(),
  refunds: new Map<string, Row>(), refund_items: new Map<string, Row>(), audit_log: new Map<string, Row>(), products: new Set<string>(['p1']),
  requests: 0,
}
const refuse = (message: string, status = 409) => ({ data: null, error: { message, code: '23000' }, status })

function run(q: { table: string; op: string; body: unknown; filters: Array<[string, string, unknown]>; single: boolean }) {
  server.requests++
  if (server.mode === 'offline') return { data: null, error: { message: 'TypeError: Failed to fetch' }, status: 0 }
  if (server.mode === 'unwell') return { data: null, error: { message: 'upstream connect error' }, status: 503 }
  const hidden = server.mode === 'other-shop' // the sign-in is acting in another shop: this shop's rows are invisible
  const table = (q.table === 'day_sessions' ? server.days : (server as unknown as Record<string, Map<string, Row>>)[q.table])
  const match = (row: Row) => q.filters.every(([col, how, value]) => (how === 'in' ? (value as unknown[]).includes(row[col]) : how === 'is' ? (row[col] ?? null) === value : row[col] === value))
  if (q.table === 'products') return { data: [...server.products].filter((id) => (q.filters[0][2] as string[]).includes(id)).map((id) => ({ id })), error: null, status: 200 }
  if (q.table === 'tills') return { data: [], error: null, status: 200 }
  if (q.op === 'upsert') {
    if (hidden) return refuse('new row violates row-level security policy', 403)
    for (const row of q.body as Row[]) {
      if (table.has(row.id)) continue
      if (q.table === 'day_sessions' && [...server.days.values()].some((d) => d.till_id === row.till_id && !d.closed_at)) return refuse('duplicate key value violates unique constraint "day_sessions_one_open_idx"')
      if (q.table === 'sales' && row.day_session_id && !server.days.has(row.day_session_id as string)) return refuse('insert or update on table "sales" violates foreign key constraint "sales_day_session_id_org_id_fkey"')
      if ((q.table === 'sale_items' || q.table === 'payments') && !server.sales.has(row.sale_id as string)) return refuse('violates foreign key constraint "sale_fkey"')
      if (q.table === 'sale_items' && row.product_id && !server.products.has(row.product_id as string)) return refuse('insert or update on table "sale_items" violates foreign key constraint "sale_items_product_id_fkey"')
      table.set(row.id, { ...row })
    }
    return { data: null, error: null, status: 201 }
  }
  const rows = hidden ? [] : [...table.values()].filter(match)
  if (q.op === 'update') { for (const row of rows) Object.assign(row, q.body); return { data: rows.map((r) => ({ id: r.id })), error: null, status: 200 } }
  return { data: q.single ? rows[0] ?? null : rows, error: null, status: 200 }
}

vi.mock('../src/renderer/src/lib/supabase', () => ({
  supabase: {
    auth: { getSession: async () => ({ data: { session: {} } }) },
    from(table: string) {
      const q = { table, op: 'select', body: null as unknown, filters: [] as Array<[string, string, unknown]>, single: false }
      const api: Record<string, unknown> = {
        upsert: (rows: unknown) => { q.op = 'upsert'; q.body = rows; return api },
        update: (body: unknown) => { q.op = 'update'; q.body = body; return api },
        select: () => api, limit: () => api,
        eq: (c: string, v: unknown) => { q.filters.push([c, 'eq', v]); return api },
        is: (c: string, v: unknown) => { q.filters.push([c, 'is', v]); return api },
        in: (c: string, v: unknown) => { q.filters.push([c, 'in', v]); return api },
        maybeSingle: () => { q.single = true; return api },
        then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve().then(() => run(q)).then(ok, bad),
      }
      return api
    },
  },
}))
const { syncOnce, classify } = await import('../src/renderer/src/lib/sync')

const binding: Binding = { orgId: 'org', orgName: 'Test Shop', userId: 'u', email: 'e', tillId: 'till', tillName: 'Till 1', receiptPrefix: 'T1' }
let dir: string, db: LocalDb, n = 0, clock = Date.UTC(2026, 11, 1, 8)
const now = () => new Date(clock)

// The screen's bridge to the till's storage, with a clock the test can move (5-minute retries).
function bridge(d: LocalDb) {
  ;(globalThis as unknown as { window: unknown }).window = { till: { local: {
    pendingOther: async (limit: number, onlyDays?: boolean, force?: boolean) => d.pendingOther(limit, !!onlyDays, !!force, now()),
    pendingSales: async (limit: number, force?: boolean) => d.pendingSales(limit, !!force, now()),
    markSynced: async (id: string) => d.markSynced(id), markRefused: async (id: string, why: string) => d.markRefused(id, why),
    markOtherSynced: async (id: string) => d.markOtherSynced(id), markOtherRefused: async (id: string, why: string) => d.markOtherRefused(id, why),
    dayForRepair: async (id: string) => d.dayForRepair(id), getState: async () => d.getState(),
  } } }
}
const sell = (product = 'p1') => db.saveSale(buildSale({ basket: addProduct(emptyBasket, { id: product, name: 'Cola', barcode: '111', pricePence: 149, vatRate: 0.2 }, 'l').basket, orgId: 'org', tillId: 'till', soldAt: now(), tender: { method: 'cash', tenderedPence: 149 }, newId: () => `id-${++n}` })).sale.id
const open = (id: string) => db.openDay({ id, openedBy: null, floatPence: 0, at: now().toISOString() })
const z = (id: string) => db.closeDay({ id, closedBy: null, countedPence: null, at: now().toISOString(), report: buildReport({ kind: 'Z', tillName: 'Till 1', ...db.dayData(id), at: now() }) })
// Rounds over a long while: every 5-minute retry gets its turn.
async function rounds(count: number, force = false) { let last = await syncOnce(binding, force); for (let i = 1; i < count; i++) { clock += 6 * 60_000; last = await syncOnce(binding, force) } return last }
const dayStates = () => [...server.days.values()].map((d) => `${d.id} ${d.closed_at ? 'closed' : 'OPEN'}${d.report ? ' with report' : ''}`)

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'till-syncdays-'))
  db = new LocalDb(join(dir, 'till.sqlite'))
  db.bind(binding)
  bridge(db)
  server.mode = 'ok'; server.requests = 0; server.products = new Set(['p1'])
  for (const t of [server.days, server.sales, server.sale_items, server.payments, server.refunds, server.refund_items, server.audit_log]) t.clear()
})
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }) })

describe('a till that could stop sending for good', () => {
  it('two end-of-day reports with no internet: everything arrives, every day is closed', async () => {
    server.mode = 'offline'
    open('d1'); sell(); z('d1')
    open('d2'); sell(); z('d2')
    open('d3'); const today = sell()
    expect((await syncOnce(binding)).link).toBe('offline')
    server.mode = 'ok'
    const status = await syncOnce(binding) // one round is enough: nothing is refused on the way
    expect(status).toMatchObject({ link: 'online', waiting: 0, refused: 0 })
    expect(dayStates()).toEqual(['d1 closed with report', 'd2 closed with report', 'd3 OPEN'])
    expect(server.sales.size).toBe(3)
    expect(server.sales.has(today)).toBe(true)
  })

  it('the ordinary case, one Z offline then the next morning: nothing is ever shown as refused', async () => {
    server.mode = 'offline'
    open('d1'); sell(); z('d1'); open('d2'); sell()
    await syncOnce(binding)
    server.mode = 'ok'
    expect(await syncOnce(binding)).toMatchObject({ waiting: 0, refused: 0 })
  })

  it('a Z report while the sign-in is working in another shop is kept and sent later, not thrown away', async () => {
    open('d1'); sell(); await syncOnce(binding)
    server.mode = 'other-shop'
    z('d1')
    const during = await syncOnce(binding)
    expect(during.waiting).toBeGreaterThan(0) // before v0.20.1 this said 0: the closing had been "sent" into thin air
    expect(dayStates()).toEqual(['d1 OPEN'])
    server.mode = 'ok'
    open('d2'); sell()
    expect(await rounds(3)).toMatchObject({ waiting: 0, refused: 0 })
    expect(dayStates()).toEqual(['d1 closed with report', 'd2 OPEN'])
  })

  it('a till already stuck by the old fault heals itself: the lost closing is sent again', async () => {
    // What v0.20.0 could leave behind: day 1 open in the database, though the till closed it and marked the closing as sent.
    open('d1'); sell(); await syncOnce(binding)
    z('d1'); db.markOtherSynced('close:d1')
    open('d2'); const sale = sell()
    expect(await rounds(2)).toMatchObject({ waiting: 0, refused: 0 })
    expect(dayStates()).toEqual(['d1 closed with report', 'd2 OPEN'])
    expect(server.sales.has(sale)).toBe(true)
  })

  it('after a backup is put back on a new PC, the dead PC\'s open day is closed and the till sends again', async () => {
    open('d1'); sell(); z('d1'); await syncOnce(binding)
    const backup = db.backup(join(dir, 'backups'))
    open('lost'); sell(); await syncOnce(binding) // the next morning, on the PC that then dies
    expect(dayStates()).toEqual(['d1 closed with report', 'lost OPEN'])
    db.close()
    db = new LocalDb(backup); db.afterRestore(); bridge(db)
    open('d3'); const sale = sell()
    expect(await rounds(2)).toMatchObject({ waiting: 0, refused: 0 })
    expect(dayStates()).toEqual(['d1 closed with report', 'lost closed', 'd3 OPEN'])
    expect(server.sales.has(sale)).toBe(true)
  })

  it('never closes a day that is still open on this till', async () => {
    open('d1'); await syncOnce(binding)
    sell(); await rounds(3, true)
    expect(dayStates()).toEqual(['d1 OPEN'])
  })
})

describe('other ways a record could get stuck', () => {
  it('a sale of a product since deleted in Retail Aid arrives whole, with the line kept by name', async () => {
    open('d1'); const gone = sell('p-deleted'); const fine = sell()
    expect(await syncOnce(binding)).toMatchObject({ waiting: 0, refused: 0 })
    const lines = [...server.sale_items.values()]
    expect(lines.filter((l) => l.sale_id === gone).map((l) => [l.product_id, l.name])).toEqual([[null, 'Cola']])
    expect(lines.filter((l) => l.sale_id === fine).map((l) => l.product_id)).toEqual(['p1'])
    expect(server.payments.size).toBe(2)
  })

  it('a server that is unwell marks nothing as refused and stops after one request', async () => {
    open('d1'); for (let i = 0; i < 20; i++) sell()
    server.mode = 'unwell'
    expect(await syncOnce(binding)).toMatchObject({ link: 'offline', waiting: 21, refused: 0 })
    expect(server.requests).toBe(1)
    server.mode = 'ok'
    expect(await syncOnce(binding)).toMatchObject({ link: 'online', waiting: 0, refused: 0 })
  })

  it('tells "try later" from "the database said no"', () => {
    for (const status of [500, 502, 503, 504, 408, 429]) expect(classify({ message: 'x' }, status).kind).toBe('offline')
    expect(classify({ message: 'TypeError: Failed to fetch' }, 0).kind).toBe('offline')
    expect(classify({ message: 'The request timed out' }, 0).kind).toBe('offline')
    expect(classify({ message: 'JWT expired', code: 'PGRST301' }, 401).kind).toBe('signin')
    expect(classify({ message: 'new row violates row-level security policy' }, 403).kind).toBe('refused')
    expect(classify({ message: 'duplicate key value' }, 409).kind).toBe('refused')
  })

  it('a refused record whose "last tried" time is in the future (the clock was put back) is tried again', () => {
    startDay(db)
    const id = sell()
    db.markRefused(id, 'no')
    expect(db.pendingSales(10, false, new Date(Date.now() - 24 * 3_600_000)).map((s) => s.id)).toEqual([id])
  })

  it('the trading-day queue waits as a whole behind a refused day, for 5 minutes at a time', () => {
    open('d1'); z('d1'); open('d2')
    expect(db.pendingDays().map((d) => d.id)).toEqual(['open:d1', 'close:d1', 'open:d2'])
    db.markOtherRefused('open:d1', 'no')
    expect(db.pendingDays()).toEqual([])
    expect(db.pendingDays(true)).toHaveLength(3)
    expect(db.pendingDays(false, new Date(Date.now() + 6 * 60_000))).toHaveLength(3)
  })
})
