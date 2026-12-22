// The working till. Everything it needs to sell is on this PC: it opens and sells
// with no internet, and sends its sales when there is a connection.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { refreshProducts } from '../lib/connect'
import { pullShopDetails } from '../lib/shopDetails'
import { pullStaff } from '../lib/staff'
import { pullOffers } from '../lib/offers'
import { pullButtons } from '../lib/buttons'
import { addPack, pullPacks } from '../lib/packs'
import type { Pack } from '../../../shared/packs'
import type { UpdateState } from '../../../shared/updates'
import type { QuickButton } from '../../../shared/buttons'
import type { Offer } from '../../../shared/offers'
import { syncOnce, type SyncStatus } from '../lib/sync'
import { buildIndex, type Product, type ProductIndex } from '../../../shared/products'
import { fetchByBarcode } from '../lib/products'
import { buildSale, type Tender } from '../../../shared/sale'
import { buildLooseRefund } from '../../../shared/refund'
import { auditRow, type AuditAction } from '../../../shared/audit'
import { failureWords } from '../../../shared/hardware'
import { activeStaff, idleLockMs, managers, type Staff } from '../../../shared/staff'
import type { Basket } from '../../../shared/basket'
import type { Binding } from '../../../shared/local'
import { Selling } from './Selling'
import { Setup } from './Setup'
import { Refund } from './Refund'
import { Approval, StaffGate, type Answer, type Ask } from './Approval'
import { Reports, StartDay } from './Reports'
import { Receipts } from './Receipts'
import { addProduct, fixProduct, type ProductInput } from '../lib/productEdit'
import type { DayInfo } from '../../../shared/report'

const SYNC_EVERY_MS = 15_000
const PRODUCTS_EVERY_MS = 10 * 60_000

// What the selling and refund pages can ask the till to do.
export type TillTools = {
  staffId: string | null
  hasStaff: boolean // false until the first staff member is added in Setup
  // Ask for a reason and, for manager-only actions, a manager's PIN. null = cancelled.
  ask: (ask: Ask) => Promise<Answer | null>
  // Records were just saved on this PC by another route: count them as waiting and start sending.
  saved: (records: number) => void
  // Write one entry in the audit trail.
  log: (entry: {
    action: AuditAction; reason: string | null; approvedBy?: string | null
    saleId?: string | null; refundId?: string | null; amountPence?: number | null; details?: Record<string, unknown>
  }) => Promise<void>
}

export function Till({ binding, onDisconnected }: { binding: Binding; onDisconnected: () => void }) {
  const [index, setIndex] = useState<ProductIndex | null>(null)
  const [status, setStatus] = useState<SyncStatus>({ link: 'offline', waiting: 0, refused: 0, lastRefusal: null })
  const [productsAt, setProductsAt] = useState<string | null>(null)
  const [wrongShop, setWrongShop] = useState(false)
  const [setup, setSetup] = useState(false)
  const [startCheck, setStartCheck] = useState(false) // Setup was opened to run the equipment check
  const [equipmentChecked, setEquipmentChecked] = useState<boolean | undefined>(undefined)
  const [staff, setStaff] = useState<Staff[]>([])
  const [offers, setOffers] = useState<Offer[]>([])
  const [buttons, setButtons] = useState<QuickButton[]>([])
  const [packs, setPacks] = useState<Pack[]>([])
  const [update, setUpdate] = useState<UpdateState | null>(null)
  const [current, setCurrent] = useState<Staff | null>(null)
  const [asking, setAsking] = useState<{ ask: Ask; resolve: (a: Answer | null) => void } | null>(null)
  const [refunding, setRefunding] = useState(false)
  const [reporting, setReporting] = useState(false)
  const [menu, setMenu] = useState(false)
  const [receipts, setReceipts] = useState(false)
  const [day, setDay] = useState<DayInfo | null | undefined>(undefined) // undefined = not read yet
  const syncRef = useRef<(forceProducts?: boolean) => Promise<void>>(async () => undefined)
  const lastProducts = useRef(0)

  const loadLocal = useCallback(async () => {
    const [products, state, people, openDay, deals] = await Promise.all([window.till.local.getProducts(), window.till.local.getState(), window.till.local.getStaff(), window.till.local.currentDay(), window.till.local.getOffers()])
    setOffers(deals)
    setButtons(await window.till.local.getButtons())
    setPacks(await window.till.local.getPacks())
    setDay(openDay)
    setIndex(buildIndex(products))
    setProductsAt(state.productsSyncedAt)
    setStaff(people)
  }, [])

  // One round: send waiting sales, and now and then fetch fresh prices, staff and receipt details.
  const round = useCallback(async (forceProducts: boolean) => {
    try {
      const next = await syncOnce(binding, forceProducts)
      setStatus(next)
      if (next.link === 'online' && (forceProducts || Date.now() - lastProducts.current > PRODUCTS_EVERY_MS)) {
        lastProducts.current = Date.now()
        const ok = await refreshProducts(binding)
        setWrongShop(!ok)
        if (ok) {
          await pullShopDetails(binding)
          await pullStaff(binding)
          await pullOffers(binding).catch(() => undefined) // a shop whose database has no offers yet simply has none
          await pullButtons(binding).catch(() => undefined) // likewise for product buttons
          await pullPacks(binding).catch(() => undefined) // and pack barcodes
          await loadLocal()
        }
      }
    } catch {
      // A failed round changes nothing on this PC; the next round tries again.
    }
  }, [binding, loadLocal])

  // Rounds never overlap. A call that arrives while one is running waits for it and then gets a round
  // of its own, so whoever asked (Setup saving a button, say) is only told "done" once what they changed
  // has really been fetched. Before v0.20.0 such a call returned at once, and the till could show the
  // old button order for a moment.
  const running = useRef<Promise<void> | null>(null)
  const queued = useRef<{ promise: Promise<void>; force: boolean } | null>(null)
  const sync = useCallback((forceProducts = false): Promise<void> => {
    if (!running.current) {
      const mine: Promise<void> = round(forceProducts).finally(() => { if (running.current === mine) running.current = null })
      running.current = mine
      return mine
    }
    if (queued.current) {
      if (forceProducts) queued.current.force = true
      return queued.current.promise
    }
    const next = { force: forceProducts, promise: Promise.resolve() }
    next.promise = running.current.then(() => { queued.current = null; return syncRef.current(next.force) })
    queued.current = next
    return next.promise
  }, [round])
  syncRef.current = sync

  useEffect(() => {
    void loadLocal().then(() => sync())
    const timer = setInterval(() => void sync(), SYNC_EVERY_MS)
    const kick = () => void sync()
    window.addEventListener('online', kick)
    window.addEventListener('offline', kick)
    return () => {
      clearInterval(timer)
      window.removeEventListener('online', kick)
      window.removeEventListener('offline', kick)
    }
  }, [loadLocal, sync])

  // Has the equipment check ever been finished on this PC? Asked at the start and after each visit to Setup.
  useEffect(() => {
    if (!setup) void window.till.equipment.get().then((check) => setEquipmentChecked(check.completedAt !== null), () => undefined)
  }, [setup])

  // Has a newer version of the till been downloaded? Asked once a minute; it never interrupts a sale.
  useEffect(() => {
    const read = () => void window.till.updates.status().then(setUpdate, () => undefined)
    read()
    const timer = setInterval(read, 60_000)
    return () => clearInterval(timer)
  }, [])

  // Someone who has been removed (or whose PIN changed elsewhere) is signed out.
  useEffect(() => {
    // ...and so is someone whose role changed: a manager made a cashier must not stay a manager until they lock.
    if (current && !activeStaff(staff).some((s) => s.id === current.id && s.pinHash === current.pinHash && s.role === current.role)) setCurrent(null)
  }, [current, staff])

  const tools = useMemo<TillTools>(() => ({
    staffId: current?.id ?? null,
    hasStaff: activeStaff(staff).length > 0,
    ask: (ask) => new Promise((resolve) => setAsking({ ask, resolve })),
    saved: (records) => { setStatus((s) => ({ ...s, waiting: s.waiting + records })); void sync() },
    log: async (entry) => {
      await window.till.local.logAudit(auditRow({
        id: crypto.randomUUID(), orgId: binding.orgId, tillId: binding.tillId, at: new Date(), staffId: current?.id ?? null, ...entry,
      }))
      setStatus((s) => ({ ...s, waiting: s.waiting + 1 }))
      void sync()
    },
  }), [binding, current, staff, sync])

  // Setup can change the printer, switch cards off, add managers and disconnect the till, so once the
  // shop has a manager, opening it needs a manager's PIN and is written to the log first.
  const [notice, setNotice] = useState<string | null>(null)
  const openSetup = useCallback(async (forCheck = false) => {
    setNotice(null)
    if (managers(staff).length > 0) {
      const answer = await tools.ask({ title: 'Open Setup', manager: true, reasons: [] })
      if (!answer) return
      try {
        await tools.log({ action: 'setup_opened', reason: null, approvedBy: answer.approvedBy })
      } catch (err) {
        return setNotice(`Setup was not opened: it could not be written to the log (${(err as Error).message}).`)
      }
    }
    setMenu(false)
    setStartCheck(forCheck)
    setSetup(true)
  }, [staff, tools])

  // Auto-lock away from the selling screen. The selling screen has its own (it knows about the basket);
  // this one covers a till left on Setup, Reports, Receipts, a refund or the Start the day page. Nothing
  // unsaved is lost: those pages save as they go. Either way, locking shuts whatever page was open.
  const lockNow = useCallback(() => {
    setSetup(false); setStartCheck(false); setRefunding(false); setReporting(false); setReceipts(false); setMenu(false)
    setCurrent(null)
  }, [])
  const [lockAfter, setLockAfter] = useState<number | null>(null)
  useEffect(() => { if (!setup) void window.till.hardware.getConfig().then((c) => setLockAfter(idleLockMs(c.autoLock)), () => undefined) }, [setup])
  const away = useRef(false)
  away.current = !!current && !asking && (setup || !day) // with a day open and Setup shut, the selling screen is up and locks itself
  useEffect(() => {
    if (lockAfter === null) return
    let last = Date.now()
    const touch = () => { last = Date.now() }
    for (const name of ['keydown', 'pointerdown', 'touchstart'] as const) window.addEventListener(name, touch, true)
    const timer = setInterval(() => {
      if (!away.current) { last = Date.now(); return }
      if (Date.now() - last < lockAfter) return
      lockNow()
    }, 5000)
    return () => { clearInterval(timer); for (const name of ['keydown', 'pointerdown', 'touchstart'] as const) window.removeEventListener(name, touch, true) }
  }, [lockAfter, lockNow])

  // Save the sale on this PC first. Only then is it "done"; sending happens after.
  const completeSale = useCallback(async (basket: Basket, tender: Tender | Tender[], saleId?: string, cashbackPence = 0, cashbackApprovedBy: string | null = null) => {
    const draft = buildSale({
      basket, orgId: binding.orgId, tillId: binding.tillId, staffId: current?.id ?? null, soldAt: new Date(),
      tender, saleId, newId: () => crypto.randomUUID(), cashbackPence,
    })
    // A sale with cashback and its log entry are saved in one step on the till: never one without the other.
    const logs = cashbackPence > 0 ? [auditRow({
      id: crypto.randomUUID(), orgId: binding.orgId, tillId: binding.tillId, at: new Date(), staffId: current?.id ?? null,
      action: 'cashback', reason: null, approvedBy: cashbackApprovedBy, saleId: draft.sale.id, amountPence: cashbackPence,
    })] : []
    const saved = await window.till.local.saveSale(draft, logs)
    setStatus((s) => ({ ...s, waiting: s.waiting + 1 + logs.length }))
    void sync()
    return saved
  }, [binding, current, sync])

  // A pack barcode added at the till: save it for the whole shop, then into this till's own copy.
  const savePack = useCallback(async (barcode: string, productId: string, quantity: number) => {
    const pack = await addPack(binding, { barcode, productId, quantity })
    const next = [...packs.filter((p) => p.id !== pack.id), pack]
    await window.till.local.setPacks(next)
    setPacks(next)
    return pack
  }, [binding, packs])

  // A refund with no receipt: the returned goods are in the basket; pay out in cash and log it.
  const looseRefund = useCallback(async (basket: Basket, answer: Answer) => {
    const draft = buildLooseRefund({
      basket, reason: answer.reason, staffId: current?.id ?? null, approvedBy: answer.approvedBy, returnToStock: true,
      orgId: binding.orgId, tillId: binding.tillId, at: new Date(), newId: () => crypto.randomUUID(),
    })
    const totalPence = Math.round(draft.refund.total * 100)
    const saved = await window.till.local.saveRefund(draft, auditRow({
      id: crypto.randomUUID(), orgId: binding.orgId, tillId: binding.tillId, at: new Date(), staffId: current?.id ?? null,
      action: 'refund', reason: answer.reason, approvedBy: answer.approvedBy, refundId: draft.refund.id, amountPence: totalPence,
      details: { no_receipt: true, method: 'cash', items: draft.items.map((i) => ({ name: i.name, quantity: i.quantity })) },
    }))
    setStatus((s) => ({ ...s, waiting: s.waiting + 2 }))
    void sync()
    // The drawer and the slip come after the save and can never undo it; a failure is told to the cashier.
    const equipment = window.till.hardware.afterRefund(saved.refundId).then((r) => (r.ok ? null : failureWords(r)), () => 'the drawer and the slip could not be reached.')
    return { receiptNo: saved.receiptNo, refundId: saved.refundId, totalPence, equipment }
  }, [binding, current, sync])

  // A product added or corrected at the till: save it for the whole shop, then into this till's own copy.
  const saveProduct = useCallback(async (productId: string | null, input: ProductInput) => {
    // It changes what every till and phone in the shop charges, so it goes in the log first, like a price change.
    await tools.log({
      action: 'product_change', reason: null, amountPence: input.pricePence,
      details: { product_id: productId, new_product: !productId, name: input.name, barcode: input.barcode, vat_rate: input.vatRate, ...(input.minAge !== undefined ? { min_age: input.minAge } : {}) },
    })
    const product = productId ? await fixProduct(binding, productId, input) : await addProduct(binding, input)
    await window.till.local.upsertProduct(product)
    setIndex((current) => buildIndex([...(current?.all ?? []).filter((p) => p.id !== product.id), product]))
    return product
  }, [binding, tools])

  // A barcode this till's copy does not know: ask the shop's records for just that one (a product added
  // on a phone a minute ago). Found = it joins this till's copy at once. It gives up after 3 seconds, so
  // a slow connection only ever costs the cashier a moment before the usual "unknown barcode" box.
  const online = status.link === 'online' && !wrongShop
  const findProduct = useCallback(async (code: string): Promise<Product | null> => {
    if (!online) return null
    try {
      const product = await Promise.race([fetchByBarcode(binding.orgId, code), new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000))])
      if (!product) return null
      await window.till.local.upsertProduct(product)
      setIndex((current) => buildIndex([...(current?.all ?? []).filter((p) => p.id !== product.id), product]))
      return product
    } catch {
      return null
    }
  }, [binding, online])

  // What the outside product lists call a new barcode, if the shop uses them (Retail Aid's own switch).
  const findName = useCallback(async (barcode: string) => {
    if (!online) return null
    const { data: org } = await supabase.from('orgs').select('external_lookup').eq('id', binding.orgId).maybeSingle()
    if (org && (org as { external_lookup?: boolean }).external_lookup === false) return null
    const { data } = await supabase.auth.getSession()
    return window.till.lookup.name(barcode, data.session?.access_token ?? null)
  }, [binding, online])

  if (setup) {
    return (
      <Setup
        binding={binding} status={status} productsAt={productsAt} wrongShop={wrongShop} staff={staff} offers={offers} buttons={buttons} packs={packs} index={index}
        startCheck={startCheck} onBack={() => { setSetup(false); setStartCheck(false) }} onSync={() => sync(true)} onDisconnected={onDisconnected}
      />
    )
  }

  const isTest = /test/i.test(binding.orgName)
  const linkText = { online: 'Online', offline: 'Offline', signin: 'Sign-in needed' }[status.link]
  const locked = activeStaff(staff).length > 0 && !current
  const selling = !!index && !locked && !!day // the selling screen is showing

  return (
    <div className="till">
      <header className="topbar">
        <strong>{binding.orgName}</strong>
        <span className="muted">{binding.tillName}</span>
        {isTest && <span className="test-pill">TEST SHOP</span>}
        {current && <span className="who" data-testid="who">{current.name}</span>}
        <span className="grow" />
        {status.waiting > 0 && (
          <span className={`waiting${status.refused > 0 ? ' bad' : ''}`} data-testid="waiting">
            {status.waiting} waiting to send
          </span>
        )}
        <span className={`link ${status.link}`} data-testid="link"><i />{linkText}</span>
        {selling
          ? <button className="small-btn" onClick={() => setMenu(true)}>Dashboard</button>
          : <button className="small-btn" onClick={() => void openSetup()}>Setup</button>}
      </header>

      {notice && <p className="error top-notice" role="alert">{notice}</p>}
      {!index ? (
        <main className="centre muted"><p className="big">Opening…</p></main>
      ) : locked ? (
        <StaffGate staff={staff} onSignedIn={setCurrent} />
      ) : !day ? (
        <StartDay tools={tools} onStarted={(d) => { setDay(d); setStatus((s) => ({ ...s, waiting: s.waiting + 1 })); void sync() }} onReports={() => setReporting(true)} update={update} equipmentChecked={equipmentChecked} onEquipment={() => void openSetup(true)} />
      ) : (
        <Selling
          index={index} offers={offers} buttons={buttons} packs={packs} onSavePack={savePack} tillName={binding.tillName} onPay={completeSale} onLooseRefund={looseRefund} onSaveProduct={saveProduct} onFindProduct={findProduct} onFindName={findName} onReceipts={() => setReceipts(true)} online={status.link === 'online'} tillId={binding.tillId}
          tools={tools} blocked={!!asking || refunding || reporting || receipts} idlePage={!asking && (refunding || reporting || receipts)}
          onRefund={() => setRefunding(true)} onReports={() => setReporting(true)}
          onSetup={() => void openSetup()} dayId={day.id} who={current?.name ?? null} seeFigures={!current || current.role === 'manager'} waiting={status.waiting} menu={menu} setMenu={setMenu} onLock={current ? lockNow : undefined}
        />
      )}

      {refunding && <Refund binding={binding} online={status.link === 'online'} tools={tools} onClose={() => setRefunding(false)} />}
      {receipts && <Receipts binding={binding} seeFigures={!current || current.role === 'manager'} onClose={() => setReceipts(false)} />}
      {reporting && (
        <Reports
          binding={binding} day={day ?? null} tools={tools} seeFigures={!current || current.role === 'manager'} onClose={() => setReporting(false)}
          onClosed={() => { setDay(null); setStatus((s) => ({ ...s, waiting: s.waiting + 1 })); void sync() }}
        />
      )}
      {asking && (
        <Approval
          ask={asking.ask} staff={staff} current={current}
          onDone={(answer) => { asking.resolve(answer); setAsking(null) }}
        />
      )}
    </div>
  )
}

export async function signOutQuietly(): Promise<void> {
  // "local" = forget the sign-in on this PC even if the server cannot be reached.
  await supabase.auth.signOut({ scope: 'local' })
}
