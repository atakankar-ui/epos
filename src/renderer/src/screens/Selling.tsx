import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  addMiscItem, addProduct, discountAll, emptyBasket, hasLiveLines, lineDiscountPence, lineOfferPence, lineTotalPence, MAX_QTY,
  overridePrice, refreshLine, setDiscount, setQty, totals, voidLine,
  type Basket, type LineDiscount,
} from '../../../shared/basket'
import { formatPence, formatRate, keyedPence } from '../../../shared/money'
import { findByBarcode, searchProducts, type Product, type ProductIndex } from '../../../shared/products'
import type { Tender as TenderType } from '../../../shared/sale'
import { Tender } from './Tender'
import { DISCOUNT_REASONS, NO_SALE_REASONS, OVERRIDE_REASONS, REFUND_REASONS, VOID_REASONS } from '../../../shared/audit'
import { MAX_PARKED, type ParkedSale } from '../../../shared/local'
import { applyOffers, type Offer } from '../../../shared/offers'
import { buttonsOn, tabsOf, type QuickButton } from '../../../shared/buttons'
import type { Answer } from './Approval'
import { ProductForm } from './ProductForm'
import { PackForm } from './PackForm'
import { buildPackIndex, findPack, type Pack } from '../../../shared/packs'
import { readScaleLabel, type ScaleFormat } from '../../../shared/scale'
import { CASH_LIFT_REASONS, CASH_MOVE_WORDS, cashSlip, MAX_CASHBACK_PENCE, PAID_OUT_REASONS, type CashMoveKind } from '../../../shared/cash'
import type { ProductInput } from '../lib/productEdit'
import type { TillTools } from './Till'
import { Dashboard } from './Dashboard'
import { flushScan, idleScan, SCAN_IDLE_MS, scanKey, type Scan } from '../../../shared/scanner'
import type { ScannerSettings } from '../../../shared/hardware'
import { shouldIdleLock, type AutoLockMode } from '../../../shared/staff'
import { customerView, type PayProgress } from '../../../shared/customerView'

type Message = { kind: 'info' | 'error'; text: string }

const KEYS = ['7', '8', '9', '4', '5', '6', '1', '2', '3', '0', '00', 'C']

// Each product button keeps the same soft colour every day, so staff learn where things are.
const TILE_COLOURS = ['#fef3c7', '#e0f2fe', '#dcfce7', '#fce7f3', '#ede9fe', '#fde8d0', '#fee2e2', '#e2e8f0', '#fef9c3', '#d1fae5']
function tileColour(name: string): string {
  let h = 0
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return TILE_COLOURS[h % TILE_COLOURS.length]
}
const MAX_ENTRY = 14 // the longest barcode a scanner sends

export function Selling({ index, offers, buttons, packs, onSavePack, tillName, onPay, onLooseRefund, onSaveProduct, onFindProduct, onFindName, onReceipts, online, tillId, tools, blocked, idlePage, onRefund, onReports, onLock, onSetup, menu, setMenu, dayId, who, seeFigures, waiting }: {
  index: ProductIndex
  offers: Offer[] // the shop's multi-buy offers
  buttons: QuickButton[] // the shop's own product buttons
  packs: Pack[] // barcodes on cases and multi-packs that sell as several of one product
  onSavePack: (barcode: string, productId: string, quantity: number) => Promise<Pack>
  tillName: string
  // Saves the sale on this PC and returns its receipt number.
  onPay: (basket: Basket, tender: TenderType | TenderType[], saleId?: string, cashbackPence?: number, cashbackApprovedBy?: string | null) => Promise<{ receiptNo: string; saleId: string }>
  // Refunds what is in the basket, in cash, with no receipt.
  onLooseRefund: (basket: Basket, answer: Answer) => Promise<{ receiptNo: string; refundId: string; totalPence: number; equipment: Promise<string | null> }>
  // Adds a product to the shop's list (productId null) or corrects one. Returns it as saved.
  onSaveProduct: (productId: string | null, input: ProductInput) => Promise<Product>
  onFindProduct?: (barcode: string) => Promise<Product | null> // ask the shop's records for one barcode this till does not know
  onFindName?: (barcode: string) => Promise<{ name: string; source: string } | null>
  onReceipts: () => void
  online: boolean
  tillId: string
  tools: TillTools
  blocked: boolean // another page (refund, manager approval) is on top
  idlePage?: boolean // what is in the way is only a page someone may have walked away from (Reports, Receipts, a refund)
  onRefund: () => void
  onReports: () => void
  onLock?: () => void
  onSetup: () => void
  menu: boolean // the Dashboard button lives in the top bar
  dayId: string // the open trading day, for the dashboard's figures
  who: string | null
  seeFigures: boolean // today's takings on the dashboard: managers only once staff exist
  waiting: number
  setMenu: (open: boolean) => void
}) {
  // The basket and which line is selected change together, so they live together.
  const [sale, setSale] = useState<{ basket: Basket; selectedId: string | null }>({ basket: emptyBasket, selectedId: null })
  // Offers are worked out fresh from what is in the basket, every time it changes.
  // The offers in force are fixed while the payment page is open: a fresh offer list arriving from the
  // shop's records half way through paying must not change a total the customer has already been told.
  const [paying, setPaying] = useState<'cash' | 'card' | null>(null)
  const offersNow = useRef(offers)
  if (!paying) offersNow.current = offers
  const offersUsed = offersNow.current
  const basket = useMemo(() => applyOffers(sale.basket, offersUsed), [offersUsed, sale.basket])
  const selectedId = sale.selectedId
  const setSelectedId = (id: string | null) => setSale((current) => ({ ...current, selectedId: id }))
  const [entry, setEntry] = useState('') // digits typed or scanned so far
  const [message, setMessage] = useState<Message | null>(null)
  const [needsPrice, setNeedsPrice] = useState<Product | null>(null) // scanned, but has no price
  const [query, setQuery] = useState('')
  // Which tab of product buttons is showing: one of the shop's own ("tab:Bakery"), or a built-in one.
  const [tab, setTab] = useState<string>('auto')
  const [ageOk, setAgeOk] = useState(false) // the age check has been passed for this sale
  const [ageAsk, setAgeAsk] = useState<{ product: Product; keyedPrice?: number; qty: number } | null>(null)
  const [topIds, setTopIds] = useState<string[]>([])
  const [cardOn, setCardOn] = useState(true)
  const [discounting, setDiscounting] = useState<'line' | 'sale' | null>(null)
  const [parked, setParked] = useState<ParkedSale[]>([])
  const [showParked, setShowParked] = useState(false)
  const [unknown, setUnknown] = useState<string | null>(null) // a scanned barcode the shop has no product for
  const [adding, setAdding] = useState<string | null>(null) // the barcode a new product is being added for
  const [fixing, setFixing] = useState<Product | null>(null)
  const [packing, setPacking] = useState<string | null>(null) // the barcode being saved as a pack
  const [scale, setScale] = useState<ScaleFormat>('off')
  const [cashback, setCashback] = useState(0) // pence to hand over on top of this card sale
  const cashbackBy = useRef<string | null>(null) // the manager who allowed it
  const [scanner, setScanner] = useState<ScannerSettings>({ stripPrefix: '', stripSuffix: '' })
  const [autoLock, setAutoLock] = useState<AutoLockMode>('off')
  // The scan recogniser's memory, and what the keypad and search box held when a burst of keys began.
  const scanState = useRef(idleScan)
  const beforeBurst = useRef({ entry: '', query: '' })
  const scanTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const entryRef = useRef('')
  const queryRef = useRef('')
  entryRef.current = entry
  queryRef.current = query
  const pendingQty = useRef(1) // how many to add once the price being asked for is typed
  const pendingPrice = useRef<number | undefined>(undefined) // the price on a scale label whose product is being added
  const listRef = useRef<HTMLUListElement>(null)

  // The customer display: what it shows is worked out from the sale, in one place (shared/customerView.ts).
  const [shopName, setShopName] = useState('')
  const [progress, setProgress] = useState<PayProgress | null>(null)
  const [thanks, setThanks] = useState(false)
  const view = useMemo(() => customerView({ shopName, basket, focusId: selectedId, paying: paying ? progress ?? { method: paying === 'card' ? 'card' : null, givenPence: null, changePence: null, paid: false } : null, thanks }), [basket, paying, progress, selectedId, shopName, thanks])
  const viewKey = JSON.stringify(view)
  useEffect(() => {
    // Fire and forget: a display that is unplugged or slow can never get in the way of the sale.
    try { void window.till.display.show(JSON.parse(viewKey)).catch(() => undefined) } catch { /* no display, no problem */ }
  }, [viewKey])
  useEffect(() => {
    void window.till.hardware.getShopDetails().then((d) => setShopName(d.name), () => undefined)
    // Leaving the selling screen (lock, Setup, end of day) puts the display back to "Welcome".
    return () => { try { void window.till.hardware.getShopDetails().then((d) => window.till.display.show({ kind: 'idle', shopName: d.name })).catch(() => undefined) } catch { /* nothing to do */ } }
  }, [])
  useEffect(() => {
    if (!thanks) return
    const timer = setTimeout(() => setThanks(false), 6000)
    return () => clearTimeout(timer)
  }, [thanks])
  // Scanning the next customer's first item ends the thank-you at once.
  useEffect(() => { if (sale.basket.lines.length > 0) setThanks(false) }, [sale.basket.lines.length])

  const sums = useMemo(() => totals(basket), [basket])
  const typedPence = keyedPence(entry)
  const selected = basket.lines.find((l) => l.id === selectedId && !l.voided) ?? null
  const results = useMemo(() => (tab === 'search' ? searchProducts(index, query) : []), [index, query, tab])
  // Items with a price but no barcode: the ones a cashier cannot scan.
  const noBarcode = useMemo(() => index.all.filter((p) => !p.barcode && p.pricePence !== null).sort((a, b) => a.name.localeCompare(b.name)).slice(0, 60), [index])
  const topSold = useMemo(() => {
    const byId = new Map(index.all.map((p) => [p.id, p]))
    return topIds.map((id) => byId.get(id)).filter((p): p is Product => !!p)
  }, [index, topIds])

  useEffect(() => {
    void window.till.local.topProductIds(24).then(setTopIds)
    void window.till.hardware.getConfig().then((c) => { setCardOn(c.card !== 'off'); setScanner(c.scanner); setAutoLock(c.autoLock) })
    void window.till.local.getParked().then(setParked)
    void window.till.local.getScale().then(setScale)
  }, [])

  const productsById = useMemo(() => new Map(index.all.map((p) => [p.id, p])), [index])
  const packIndex = useMemo(() => buildPackIndex(packs), [packs])

  const say = (kind: Message['kind'], text: string) => setMessage({ kind, text })

  const sell = useCallback((product: Product, keyedPrice?: number, ageChecked = false, qty = 1) => {
    // Alcohol, tobacco and the like: ask once per sale, before the item goes in the basket.
    if (product.minAge && !ageOk && !ageChecked) {
      setAgeAsk({ product, keyedPrice, qty })
      setEntry('')
      return
    }
    if (product.pricePence === null && keyedPrice === undefined) {
      pendingQty.current = qty
      setNeedsPrice(product)
      setEntry('')
      say('info', `${product.name} has no price. Type the price in pence and press Enter.`)
      return
    }
    const newLineId = crypto.randomUUID()
    setSale((current) => {
      const added = addProduct(current.basket, product, newLineId, keyedPrice, qty)
      return { basket: added.basket, selectedId: added.lineId }
    })
    setNeedsPrice(null)
    setEntry('')
    setMessage(null)
  }, [ageOk])

  // A new sale starts with no age check done.
  const empty = sale.basket.lines.length === 0
  useEffect(() => { if (empty) { setAgeOk(false); setCashback(0) } }, [empty])

  function ageAnswer(old: boolean) {
    const asked = ageAsk
    setAgeAsk(null)
    if (!asked) return
    if (old) {
      setAgeOk(true)
      sell(asked.product, asked.keyedPrice, true, asked.qty)
    } else {
      // Log first, then say so: the message must never claim a log entry that was not written.
      void logged({ action: 'age_refused', reason: 'No proof of age', details: { name: asked.product.name, min_age: asked.product.minAge, product_id: asked.product.id } })
        .then((ok) => { if (ok) say('error', `Not sold: ${asked.product.name}. The refusal has been logged.`) })
    }
  }

  // The newest `sell`, for an answer that arrives a moment later (the basket may have changed meanwhile).
  const sellRef = useRef(sell)
  sellRef.current = sell

  // Find what a barcode stands for and put it in the basket: a product, then a pack, then a scale label.
  const lookup = useCallback((code: string) => {
    const product = findByBarcode(index, code)
    if (product) return sell(product)
    // The barcode on a case or multi-pack: several of a product the shop already has.
    const pack = findPack(packIndex, code, productsById)
    if (pack) {
      sell(pack.product, undefined, false, pack.pack.quantity)
      if (pack.product.pricePence !== null) say('info', `Pack of ${pack.pack.quantity}: ${pack.product.name}.`)
      return
    }
    // A label from the shop's own scale: the price is inside the barcode.
    const label = readScaleLabel(code, scale)
    const weighed = label ? index.byScaleItem.get(label.item) : undefined
    if (label && weighed) return sell(weighed, label.pricePence)
    const notFound = () => {
      say('error', label ? `No product yet for scale label ${label.item}.` : `No product with barcode ${code}.`)
      setUnknown(code) // offer to add it
    }
    setEntry('')
    // Not in this till's copy. It may have been added on a phone since the last refresh: ask the shop's
    // records for this one barcode before saying it is unknown. (Offline, or no answer in 3 seconds:
    // straight to the usual box.)
    if (label || !onFindProduct || !online) return notFound()
    say('info', `Checking the shop's records for ${code}…`)
    void onFindProduct(code).then((found) => {
      if (!found) return notFound()
      // The answer can arrive after the cashier has moved on (the payment page, a pop-up): the basket
      // must not change behind that, so the item is not added and the cashier is told to scan it again.
      if (live.current.elsewhere) return say('error', `${found.name} is in the shop's records now, but it was not added to this sale. Scan it again.`)
      setMessage(null)
      sellRef.current(found)
    }, notFound)
  }, [index, online, onFindProduct, packIndex, productsById, scale, sell])

  // Enter (from the keyboard or the on-screen key).
  const enter = useCallback(() => {
    if (needsPrice) {
      const price = keyedPence(entry)
      if (!price) return say('error', 'Type the price in pence first, for example 149 for £1.49.')
      return sell(needsPrice, price, false, pendingQty.current)
    }
    if (!entry) return
    lookup(entry)
  }, [entry, lookup, needsPrice, sell])

  // A whole barcode from the scanner, wherever the keyboard focus was.
  const scanned = useCallback((scan: Scan) => {
    if (!scan.valid) return say('error', `The scanner sent something the till cannot read: ${scan.raw.slice(0, 40)}. Scan it again. If it keeps happening, run the Scanner check in Setup.`)
    if (needsPrice) return say('error', `${needsPrice.name} is waiting for its price. Type the price and press Enter, or press Clear, then scan again.`)
    lookup(scan.code)
  }, [lookup, needsPrice])

  const press = useCallback((key: string) => {
    if (key === 'C') {
      setEntry('')
      setNeedsPrice(null)
      setMessage(null)
      return
    }
    setEntry((current) => (current + key).slice(0, MAX_ENTRY))
  }, [])

  // A barcode scanner behaves like a keyboard: it types the code very fast, then Enter or Tab.
  // Every key goes through the scan recogniser (shared/scanner.ts). Slow keys are typing, handled as
  // always. A fast burst is a scan wherever the focus is, the search box included: its characters are
  // taken back out of the keypad and the search box, Tab does not move the focus, and the item goes in
  // the basket.
  // What the key handler needs, always the newest: the handler itself is set up once, so that a re-render
  // in the middle of a scan (the keypad being cleared, say) can never cancel the timer that finishes a scan
  // from a scanner that sends no Enter.
  const live = useRef({ elsewhere: false, enter, press, scanned })
  live.current = { elsewhere: !!(paying || blocked || menu || discounting || showParked || unknown || adding || fixing || packing || ageAsk), enter, press, scanned }
  useEffect(() => {
    const takeBack = () => { setEntry(beforeBurst.current.entry); setQuery(beforeBurst.current.query) }
    const stopTimer = () => { if (scanTimer.current) { clearTimeout(scanTimer.current); scanTimer.current = null } }
    function onKey(event: KeyboardEvent) {
      if (live.current.elsewhere) { scanState.current = idleScan; stopTimer(); return } // another page has the keyboard; a scan must not add items now
      if (event.ctrlKey || event.altKey || event.metaKey) return
      // A key held down repeats faster than a person types, but it is not a scanner.
      const step = event.repeat ? { state: idleScan, action: 'pass' as const, before: undefined, begins: false, confirmed: false, scan: undefined, endsShort: false } : scanKey(scanState.current, { key: event.key, t: event.timeStamp }, scanner)
      scanState.current = step.state
      if (step.before) live.current.scanned(step.before)
      if (step.action === 'hold') {
        event.preventDefault()
        if (step.confirmed) takeBack()
        // A scanner that sends no Enter: the scan is finished by a short silence.
        stopTimer()
        scanTimer.current = setTimeout(() => {
          scanTimer.current = null
          const done = flushScan(scanState.current, performance.now(), scanner)
          scanState.current = done.state
          if (done.scan && !live.current.elsewhere) live.current.scanned(done.scan)
        }, SCAN_IDLE_MS + 20)
        return
      }
      if (step.action === 'scan') {
        event.preventDefault() // the Enter or Tab that ended it does nothing else
        stopTimer()
        live.current.scanned(step.scan!)
        return
      }
      if (step.begins) beforeBurst.current = { entry: entryRef.current, query: queryRef.current }
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return // typing in the search box
      if (/^\d$/.test(event.key)) live.current.press(event.key)
      else if (event.key === 'Enter' || (event.key === 'Tab' && step.endsShort)) { event.preventDefault(); live.current.enter() }
      else if (event.key === 'Backspace') setEntry((current) => current.slice(0, -1))
      else if (event.key === 'Escape') live.current.press('C')
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey); stopTimer() }
  }, [scanner])

  // Auto-lock when nothing has happened for a while. Never with items in the basket, while taking payment
  // or with any other page open: only an idle, empty selling screen locks.
  const lastActivity = useRef(Date.now())
  const lockState = useRef({ basketLines: 0, paying: false, overlay: false })
  // The Dashboard, Reports, Receipts and a refund page left open do not stop the lock (they show takings);
  // a question waiting for an answer, or anything to do with the basket, does.
  lockState.current = { basketLines: sale.basket.lines.length, paying: !!paying, overlay: !!((blocked && !idlePage) || discounting || showParked || unknown || adding || fixing || packing || ageAsk) }
  useEffect(() => {
    if (!onLock || (autoLock !== 'idle_2' && autoLock !== 'idle_5')) return
    const touch = () => { lastActivity.current = Date.now() }
    touch()
    for (const name of ['keydown', 'pointerdown', 'touchstart'] as const) window.addEventListener(name, touch, true)
    const timer = setInterval(() => {
      if (shouldIdleLock({ mode: autoLock, idleMs: Date.now() - lastActivity.current, ...lockState.current })) onLock()
    }, 5000)
    return () => { clearInterval(timer); for (const name of ['keydown', 'pointerdown', 'touchstart'] as const) window.removeEventListener(name, touch, true) }
  }, [autoLock, onLock])

  // Keep the newest or selected line in view.
  useEffect(() => {
    listRef.current?.querySelector('.line.selected')?.scrollIntoView({ block: 'nearest' })
  }, [selectedId, basket])

  async function changeQty(qty: number) {
    if (!selected) return say('error', 'Tap a line in the basket first.')
    if (!Number.isInteger(qty) || qty < 1 || qty > MAX_QTY) {
      return say('error', `Quantity must be between 1 and ${MAX_QTY}.`)
    }
    const line = selected
    const lineId = line.id
    // A manager who allowed a lower price or a discount allowed it for the quantity on the line then.
    // Selling more at that price is a new decision: it needs a manager again, and its own log entry.
    const reduced = line.originalUnitPence !== undefined && line.originalUnitPence > line.unitPence
    if (qty > line.qty && (reduced || line.discount)) {
      const answer = await tools.ask({ title: `Sell ${qty} x ${line.name} at the reduced price (was ${line.qty})?`, manager: true, reasons: [] })
      if (!answer) return
      if (!(await logged({
        action: reduced ? 'price_override' : 'discount', reason: 'Quantity raised on a reduced line', approvedBy: answer.approvedBy, amountPence: reduced ? line.unitPence : null,
        details: { name: line.name, quantity_from: line.qty, quantity_to: qty, product_id: line.productId, ...(reduced ? { from: line.originalUnitPence! / 100, to: line.unitPence / 100 } : { discount: line.discount }) },
      }))) return
    }
    // Taking some off a line is a void of those items: it needs a reason and goes in the log, like any void.
    if (qty < line.qty) {
      const removed = line.qty - qty
      const answer = await tools.ask({ title: `Take ${removed} x ${line.name} off the sale?`, manager: false, reasons: VOID_REASONS })
      if (!answer) return
      if (!(await logged({
        action: 'void_line', reason: answer.reason, amountPence: line.unitPence * removed,
        details: { name: line.name, quantity: removed, of: line.qty, barcode: line.barcode, product_id: line.productId },
      }))) return
    }
    setSale((current) => ({ ...current, basket: setQty(current.basket, lineId, qty) }))
    setEntry('')
    setMessage(null)
  }

  function qtyFromEntry() {
    if (!entry) return say('error', 'Type the quantity on the keypad, then press Qty.')
    void changeQty(Number(entry))
  }

  // The log entry is written first. If it cannot be written, the action does not happen.
  async function logged(entry: Parameters<TillTools['log']>[0]): Promise<boolean> {
    try {
      await tools.log(entry)
      return true
    } catch (err) {
      say('error', `Not done: it could not be written to the log (${(err as Error).message}).`)
      return false
    }
  }

  async function voidSelected() {
    if (!selected) return say('error', 'Tap a line in the basket first.')
    const line = selected
    const answer = await tools.ask({ title: `Void ${line.name}?`, manager: false, reasons: VOID_REASONS })
    if (!answer) return
    if (!(await logged({
      action: 'void_line', reason: answer.reason, amountPence: lineTotalPence(line), // what the customer would have paid, offers and discounts off
      details: { name: line.name, quantity: line.qty, barcode: line.barcode, product_id: line.productId },
    }))) return
    setSale((current) => ({ basket: voidLine(current.basket, line.id), selectedId: null }))
    say('info', `Voided: ${line.name}.`)
  }

  // Manager only: sell the selected line at a different price.
  async function changePrice() {
    if (!selected) return say('error', 'Tap a line in the basket first.')
    const price = keyedPence(entry)
    if (price === null) return say('error', 'Type the new price in pence on the keypad, then press Price. For example 99 for £0.99.')
    const line = selected
    const answer = await tools.ask({ title: `Change ${line.name} from ${formatPence(line.unitPence)} to ${formatPence(price)}?`, manager: true, reasons: OVERRIDE_REASONS })
    if (!answer) return
    if (!(await logged({
      action: 'price_override', reason: answer.reason, approvedBy: answer.approvedBy, amountPence: price,
      details: { name: line.name, from: line.unitPence / 100, to: price / 100, quantity: line.qty, product_id: line.productId },
    }))) return
    setSale((current) => ({ ...current, basket: overridePrice(current.basket, line.id, price) }))
    setEntry('')
    say('info', `Price changed: ${line.name} now ${formatPence(price)}.`)
  }

  // Manager only: money off the selected line or the whole sale (null = take the discount off again).
  async function applyDiscount(scope: 'line' | 'sale', discount: LineDiscount | null) {
    setDiscounting(null)
    const line = selected
    if (scope === 'line' && !line) return say('error', 'Tap a line in the basket first.')
    const next = scope === 'line' ? setDiscount(basket, line!.id, discount) : discountAll(basket, discount)
    const off = totals(next).discountPence
    const what = scope === 'line' ? line!.name : 'the whole sale'
    const how = !discount ? 'Remove the discount' : discount.kind === 'percent' ? `${discount.value}% off` : `${formatPence(discount.pence)} off`
    const answer = await tools.ask({ title: `${how}: ${what}?`, manager: true, reasons: discount ? DISCOUNT_REASONS : [] })
    if (!answer) return
    if (!(await logged({
      action: 'discount', reason: answer.reason || (discount ? null : 'Discount removed'), approvedBy: answer.approvedBy, amountPence: off,
      details: { scope, name: scope === 'line' ? line!.name : null, discount, total_before: sums.totalPence, total_after: totals(next).totalPence },
    }))) return
    setSale((current) => ({ ...current, basket: next }))
    setEntry('')
    say('info', discount ? `Discount applied: ${how} ${what}.` : 'Discount removed.')
  }

  // Changing the shop's product list needs a manager once staff exist.
  const mayEditProducts = async (title: string) => !tools.hasStaff || (await tools.ask({ title, manager: true, reasons: [] })) !== null

  // A scale label is saved under the 7 digits every label for that item starts with, and sold at this label's price.
  const unknownLabel = unknown ? readScaleLabel(unknown, scale) : null

  async function startAdding() {
    const barcode = unknown
    const label = unknownLabel
    setUnknown(null)
    if (!barcode || !(await mayEditProducts('Add a new product'))) return
    pendingPrice.current = label?.pricePence
    setAdding(label ? label.item : barcode)
  }

  async function startPacking() {
    const barcode = unknown
    setUnknown(null)
    if (barcode && (await mayEditProducts('Save a pack barcode'))) setPacking(barcode)
  }

  // Manager only: cash leaves the drawer for something that is not a sale (paid out), or goes to the safe (lift).
  async function cashMove(kind: CashMoveKind) {
    setMenu(false)
    const amount = keyedPence(entry)
    const words = CASH_MOVE_WORDS[kind]
    if (!amount) return say('error', `Type the amount in pence on the keypad first, then choose it on the Dashboard. For example 2000 for ${formatPence(2000)}.`)
    const answer = await tools.ask({ title: `${kind === 'paid_out' ? 'Pay out' : 'Lift'} ${formatPence(amount)} from the drawer?`, manager: true, reasons: kind === 'paid_out' ? PAID_OUT_REASONS : CASH_LIFT_REASONS })
    if (!answer) return
    if (!(await logged({ action: kind, reason: answer.reason, approvedBy: answer.approvedBy, amountPence: amount }))) return
    setEntry('')
    const hw = window.till.hardware
    const opened = await hw.openDrawer()
    // A slip to leave in the drawer in place of the cash, when there is a printer.
    if ((await hw.getConfig()).printer.kind !== 'none') {
      const shop = await hw.getShopDetails()
      void hw.printLines(cashSlip({ kind, amountPence: amount, reason: answer.reason, shopName: shop.name, tillName, by: null, at: new Date() }))
    }
    say(opened.ok ? 'info' : 'error', `${words.done}: ${formatPence(amount)}. This has been logged${opened.ok ? '.' : `, but the drawer did not open: ${opened.message}`}`)
  }

  // Cashback: the customer pays extra on their card and is handed that much from the drawer.
  // It is cash leaving the drawer, so like a paid out it needs a manager.
  async function setCashbackFromEntry() {
    setMenu(false)
    if (cashback > 0) { setCashback(0); cashbackBy.current = null; return say('info', 'Cashback removed from this sale.') }
    const amount = keyedPence(entry)
    if (!cardOn) return say('error', 'Card payments are switched off for this till, so there is no cashback.')
    if (!hasLiveLines(basket)) return say('error', 'Cashback goes with a sale. Scan the items first.')
    if (!amount) return say('error', 'Type the cashback amount in pence on the keypad first, then choose Cashback on the Dashboard. For example 1000 for £10.00.')
    if (amount > MAX_CASHBACK_PENCE) return say('error', `Cashback can be at most ${formatPence(MAX_CASHBACK_PENCE)}.`)
    const answer = await tools.ask({ title: `Give ${formatPence(amount)} cashback from the drawer?`, manager: true, reasons: [] })
    if (!answer) return
    cashbackBy.current = answer.approvedBy
    setCashback(amount)
    setEntry('')
    say('info', `Cashback ${formatPence(amount)} added. Press Card: the card machine takes ${formatPence(sums.totalPence + amount)}.`)
  }

  async function startFixing() {
    setMenu(false)
    const product = selected?.productId ? index.all.find((p) => p.id === selected.productId) : undefined
    if (!product) return say('error', 'Tap a product line in the basket first, then choose this again.')
    if (await mayEditProducts(`Change ${product.name}`)) setFixing(product)
  }

  // Put this sale to one side and serve the next customer.
  async function park() {
    if (!hasLiveLines(basket)) return say('error', 'There is nothing in the basket to park.')
    if (parked.length >= MAX_PARKED) return say('error', `${MAX_PARKED} sales are parked already. Bring one back and finish it before parking another.`)
    const next = [...parked, { id: crypto.randomUUID(), basket, parkedAt: new Date().toISOString(), staffId: tools.staffId }]
    await window.till.local.setParked(next)
    setParked(next)
    setSale({ basket: emptyBasket, selectedId: null })
    setEntry('')
    setNeedsPrice(null)
    say('info', `Sale parked (${formatPence(sums.totalPence)}). Press Parked to bring it back.`)
  }

  async function resume(sale: ParkedSale) {
    setShowParked(false)
    if (basket.lines.length > 0) return say('error', 'Finish, park or void the current sale first.')
    const next = parked.filter((p) => p.id !== sale.id)
    await window.till.local.setParked(next)
    setParked(next)
    setSale({ basket: sale.basket, selectedId: null })
    say('info', 'Parked sale brought back.')
  }

  // Manager only: the returned goods have been scanned into the basket; give the money back in cash.
  async function refundNoReceipt() {
    setMenu(false)
    if (!hasLiveLines(basket)) return say('error', 'Scan the items being returned first, then choose this again.')
    const answer = await tools.ask({ title: `Refund ${formatPence(sums.totalPence)} in cash with no receipt?`, manager: true, reasons: REFUND_REASONS })
    if (!answer) return
    try {
      const done = await onLooseRefund(basket, answer)
      setSale({ basket: emptyBasket, selectedId: null })
      setEntry('')
      say('info', `Refunded ${formatPence(done.totalPence)} in cash with no receipt. Slip ${done.receiptNo}.`)
      void done.equipment.then((problem) => { if (problem) say('error', `Refund ${done.receiptNo} of ${formatPence(done.totalPence)} is saved, but ${problem}`) })
    } catch (err) {
      say('error', `The refund was NOT saved: ${(err as Error).message.replace(/^Error invoking remote method '[^']+': Error: /, '')}`)
    }
  }

  // Manager only: open the drawer with no sale.
  async function noSale() {
    setMenu(false)
    const answer = await tools.ask({ title: 'Open the drawer with no sale?', manager: true, reasons: NO_SALE_REASONS })
    if (!answer) return
    if (!(await logged({ action: 'no_sale', reason: answer.reason, approvedBy: answer.approvedBy }))) return
    const result = await window.till.hardware.openDrawer()
    say(result.ok ? 'info' : 'error', result.ok ? 'Drawer opened. This has been logged.' : `Logged, but the drawer did not open: ${result.message}`)
  }

  function misc() {
    const price = keyedPence(entry)
    if (!price) return say('error', 'Type the price in pence, then press Misc item. For example 149 for £1.49.')
    const id = crypto.randomUUID()
    setSale((current) => ({ basket: addMiscItem(current.basket, price, id), selectedId: id }))
    setEntry('')
    setMessage(null)
  }

  async function voidSale() {
    if (basket.lines.length === 0) return
    const answer = await tools.ask({ title: 'Void the whole sale?', manager: false, reasons: VOID_REASONS })
    if (!answer) return
    if (!(await logged({
      action: 'void_sale', reason: answer.reason, amountPence: sums.totalPence,
      details: { items: basket.lines.filter((l) => !l.voided).map((l) => ({ name: l.name, quantity: l.qty })) },
    }))) return
    setSale({ basket: emptyBasket, selectedId: null })
    setEntry('')
    setNeedsPrice(null)
    say('info', 'Sale voided. Ready for the next customer.')
  }

  // A barcode scanned while the change page was still up is the next customer's first item. It waits here
  // until the basket is empty and the age check has been reset, then goes through the normal look-up.
  const [nextScan, setNextScan] = useState<string | null>(null)
  useEffect(() => {
    if (!nextScan || paying || sale.basket.lines.length > 0 || ageOk) return
    setNextScan(null)
    lookup(nextScan)
  }, [ageOk, lookup, nextScan, paying, sale.basket.lines.length])

  function saleFinished(done: { receiptNo: string; method: 'cash' | 'card'; changePence: number; summary: string }, scanned?: string) {
    const how = done.summary.includes('+') ? `(${done.summary})${done.changePence > 0 ? `, ${formatPence(done.changePence)} change` : ''}`
      : done.method === 'card' ? 'card' : done.changePence > 0 ? `cash, ${formatPence(done.changePence)} change` : 'cash'
    say('info', `Sale saved: ${formatPence(sums.totalPence)} ${how}${cashback > 0 ? `, plus ${formatPence(cashback)} cashback` : ''}. Receipt ${done.receiptNo}.`)
    setSale({ basket: emptyBasket, selectedId: null })
    setEntry('')
    setNeedsPrice(null)
    setPaying(null)
    setProgress(null)
    setThanks(true)
    scanState.current = idleScan // nothing half-scanned is carried into the next customer's sale
    if (scanned) setNextScan(scanned)
    void window.till.local.topProductIds(24).then(setTopIds)
    if (autoLock === 'after_sale') onLock?.() // back to "Who is using the till?" for the next customer
  }

  const entryText = needsPrice
    ? entry ? formatPence(Number(entry)) : 'Price?'
    : entry

  // The shop's own tabs come first. Until it has made some, "No barcode" stands in for them.
  const ownTabs = useMemo(() => tabsOf(buttons), [buttons])
  const shown = tab.startsWith('tab:') && !ownTabs.includes(tab.slice(4)) ? 'auto' : tab
  const current = shown === 'auto' ? (ownTabs.length ? `tab:${ownTabs[0]}` : 'nobarcode') : shown
  const tiles: Array<{ product: Product; colour: string }> = current.startsWith('tab:')
    ? buttonsOn(buttons, current.slice(4), productsById).map(({ button, product }) => ({ product, colour: button.colour }))
    : (current === 'search' ? results : current === 'top' ? topSold : noBarcode).map((product) => ({ product, colour: tileColour(product.name) }))
  const status = message?.text ?? (basket.lines.length === 0 ? 'Ready for the next customer' : `Sale in progress · ${basket.lines.length} ${basket.lines.length === 1 ? 'line' : 'lines'}`)

  return (
    <div className="sell">
      <section className="basket" aria-label="Basket">
        <header className={`message ${message?.kind ?? ''}`} role="status">{status}</header>
        {basket.lines.length === 0 ? (
          <div className="basket-empty">
            <p className="big">Scan an item to start</p>
            <p className="muted">or tap a button, or type a price and press Misc item</p>
          </div>
        ) : (
          <ul className="lines" ref={listRef}>
            {basket.lines.map((line) => (
              <li key={line.id}>
                <button
                  className={`line${line.id === selectedId && !line.voided ? ' selected' : ''}${line.voided ? ' voided' : ''}`}
                  onClick={() => !line.voided && setSelectedId(line.id)}
                  disabled={line.voided}
                >
                  <span className="qty">{line.qty}</span>
                  <span className="name">
                    {line.name}
                    <small>
                      {line.voided ? 'VOID · ' : ''}
                      {formatPence(line.unitPence)} each{line.originalUnitPence !== undefined && ` (was ${formatPence(line.originalUnitPence)})`} · VAT {formatRate(line.vatRate)}
                    </small>
                    {(lineOfferPence(line) > 0 || lineDiscountPence(line) > 0) && (
                      <small className="off">
                        {lineOfferPence(line) > 0 && `${line.offer?.name}, saves ${formatPence(lineOfferPence(line))}`}
                        {lineOfferPence(line) > 0 && lineDiscountPence(line) > 0 && ' · '}
                        {lineDiscountPence(line) > 0 && `${line.discount?.kind === 'percent' ? `${line.discount.value}% off, ` : 'Discount, '}saves ${formatPence(lineDiscountPence(line))}`}
                      </small>
                    )}
                  </span>
                  <span className="amount">{formatPence(line.voided ? line.unitPence * line.qty : lineTotalPence(line))}</span>
                </button>
              </li>
            ))}
          </ul>
        )}

        <footer className="totals">
          <div className="vat">
            {sums.byRate.map((r) => (
              <span key={r.rate}>
                VAT {formatRate(r.rate)}: {formatPence(r.vatPence)} <small>on {formatPence(r.grossPence)}</small>
              </span>
            ))}
          </div>
          <div className="total">
            <span>{sums.itemCount} {sums.itemCount === 1 ? 'item' : 'items'}{sums.discountPence > 0 && <b className="off" data-testid="saved"> · saved {formatPence(sums.discountPence)}</b>}</span>
            <strong data-testid="total">{formatPence(sums.totalPence)}</strong>
          </div>
          {cashback > 0 && <div className="total cashback" data-testid="cashback"><span>+ cashback {formatPence(cashback)}</span><span>Card takes {formatPence(sums.totalPence + cashback)}</span></div>}
        </footer>
      </section>

      <section className="picker" aria-label="Products">
        <div className="tabs">
          {ownTabs.map((name) => <button key={name} className={current === `tab:${name}` ? 'tab on' : 'tab'} onClick={() => setTab(`tab:${name}`)}>{name}</button>)}
          {ownTabs.length === 0 && <button className={current === 'nobarcode' ? 'tab on' : 'tab'} onClick={() => setTab('nobarcode')}>No barcode</button>}
          <button className={current === 'top' ? 'tab on' : 'tab'} onClick={() => setTab('top')}>Most sold</button>
          <button className={current === 'search' ? 'tab on' : 'tab'} onClick={() => { setTab('search'); setQuery('') }}>Search</button>
        </div>
        {current === 'search' && (
          <input
            className="search-box" autoFocus placeholder="Type part of the name" value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && setTab('auto')}
          />
        )}
        <div className="tiles">
          {tiles.map(({ product, colour }) => (
            <button key={product.id} className="tile" style={{ background: colour }} onClick={() => sell(product)}>
              <span>{product.name}</span>
              <em>{product.pricePence === null ? 'Ask price' : formatPence(product.pricePence)}</em>
            </button>
          ))}
        </div>
        {tiles.length === 0 && (
          <p className="muted none">
            {current === 'search' ? (query.trim() ? `Nothing found for "${query.trim()}".` : `${index.all.length.toLocaleString('en-GB')} products to search.`)
              : current === 'top' ? 'The products this till sells most will appear here.'
                : current.startsWith('tab:') ? 'No buttons on this tab.'
                : 'Products that have a price but no barcode (bread, papers, bags) appear here. Add them in Retail Aid.'}
          </p>
        )}
      </section>

      <section className="pad" aria-label="Keypad">
        <div className={`entry${needsPrice ? ' price' : ''}`}><small>{needsPrice ? 'Price' : 'Scan or type'}</small><b data-testid="entry">{entryText || '\u00a0'}</b></div>
        <div className="keys">
          {KEYS.map((key) => (
            <button key={key} className={key === 'C' ? 'key clear' : 'key'} onClick={() => press(key)}>{key === 'C' ? 'Clear' : key}</button>
          ))}
        </div>
        <div className="misc-row">
          <button className="misc" onClick={misc}>Misc item</button>
          <button className="key enter" onClick={enter}>Enter</button>
        </div>

        <div className="actions">
          <button onClick={() => selected && void changeQty(selected.qty - 1)} disabled={!selected || selected.qty <= 1}>− 1</button>
          <button onClick={() => selected && void changeQty(selected.qty + 1)} disabled={!selected || selected.qty >= MAX_QTY}>+ 1</button>
          <button onClick={qtyFromEntry} disabled={!selected}>Qty</button>
          <button onClick={() => void changePrice()} disabled={!selected}>Price</button>
          <button onClick={() => setDiscounting(selected ? 'line' : 'sale')} disabled={!hasLiveLines(basket)}>Discount</button>
          <button onClick={() => void park()} disabled={!hasLiveLines(basket)}>Park</button>
          <button className="danger" onClick={() => void voidSelected()} disabled={!selected}>Void line</button>
          <button className="danger" onClick={() => void voidSale()} disabled={basket.lines.length === 0}>Void sale</button>
          <button onClick={() => setShowParked(true)} disabled={parked.length === 0} data-testid="parked">Parked{parked.length > 0 ? ` (${parked.length})` : ''}</button>
        </div>

        <div className="pays">
          <button className="pay by-cash" onClick={() => (cashback > 0 ? say('error', 'This sale has cashback, so it is paid by card. To take cash instead, remove the cashback on the Dashboard.') : setPaying('cash'))} disabled={!hasLiveLines(basket)}>
            <span>Cash</span><small>{hasLiveLines(basket) ? formatPence(sums.totalPence) : '\u00a0'}</small>
          </button>
          {cardOn && (
            <button className="pay by-card" onClick={() => setPaying('card')} disabled={!hasLiveLines(basket)}>
              <span>Card</span><small>{hasLiveLines(basket) ? formatPence(sums.totalPence + cashback) : '\u00a0'}</small>
            </button>
          )}
        </div>
      </section>

      {paying && (
        <Tender
          totalPence={sums.totalPence} start={paying} online={online} tillId={tillId} cashbackPence={cashback}
          complete={(tender, saleId) => onPay(basket, tender, saleId, cashback, cashbackBy.current)}
          onLateFailure={(text) => say('error', text)}
          onProgress={setProgress}
          onBack={() => { setPaying(null); setProgress(null); if (cashback > 0) say('error', 'Card not taken, so nothing was saved. The cashback is still on this sale.') }} onFinished={saleFinished}
        />
      )}

      {ageAsk && (
        <div className="overlay" role="dialog" aria-label="Age check">
          <div className="tender done">
            <p className="muted big">Age check</p>
            <p className="change age" data-testid="age">{ageAsk.product.minAge}+</p>
            <p className="big">{ageAsk.product.name}</p>
            <p className="muted">If the customer looks under 25, ask for photo ID before selling.</p>
            {/* Buttons only: a scan or the Enter key must never pass an age check. */}
            <button className="primary next" onClick={() => ageAnswer(true)}>Old enough: sell it</button>
            <button className="danger next" onClick={() => ageAnswer(false)}>No proof of age: do not sell</button>
          </div>
        </div>
      )}

      {unknown && (
        <div className="overlay" role="dialog" aria-label="Unknown barcode">
          <div className="tender approval">
            <h2>{unknownLabel ? `No product yet for scale label ${unknownLabel.item}` : `No product with barcode ${unknown}`}</h2>
            <p className="muted">{unknownLabel
              ? `This is a label from the shop's scale, priced ${formatPence(unknownLabel.pricePence)}. Add the product once and every label for it will scan from here on, each at its own price.`
              : 'Add it now and it will scan from here on, on every till. Or, to sell it just this once: cancel, type the price and press Misc item.'}</p>
            <button className="primary take" onClick={() => void startAdding()}>Add it as a new product</button>
            {!unknownLabel && <button onClick={() => void startPacking()}>It is a pack of a product I already sell</button>}
            <button onClick={() => setUnknown(null)}>Cancel</button>
          </div>
        </div>
      )}

      {adding && (
        <ProductForm
          title="New product" barcode={adding} online={online} onCancel={() => setAdding(null)}
          startPence={pendingPrice.current} findName={onFindName}
          note={pendingPrice.current ? 'A scale-label product. Every label carries its own price, so the price here is only what the till charges if it is sold without a label.' : undefined}
          onSave={async (input) => { const product = await onSaveProduct(null, input); setAdding(null); sell(product, pendingPrice.current) }}
        />
      )}

      {packing && (
        <PackForm
          barcode={packing} index={index} online={online} onCancel={() => setPacking(null)}
          onSave={async (product, quantity) => {
            if (findByBarcode(index, packing)) throw new Error('That barcode already belongs to a product.')
            await onSavePack(packing, product.id, quantity)
            setPacking(null)
            sell(product, undefined, false, quantity)
          }}
        />
      )}

      {fixing && (
        <ProductForm
          title={`Change ${fixing.name}`} barcode={fixing.barcode} product={fixing} online={online} onCancel={() => setFixing(null)}
          onSave={async (input) => {
            const product = await onSaveProduct(fixing.id, input)
            setSale((current) => ({ ...current, basket: current.basket.lines.reduce((b, l) => refreshLine(b, l.id, product), current.basket) }))
            setFixing(null)
            say('info', `${product.name} updated: ${formatPence(product.pricePence ?? 0)}. Every till and Retail Aid now show this.`)
          }}
        />
      )}

      {discounting && (
        <div className="overlay" role="dialog" aria-label="Discount">
          <div className="tender approval">
            <h2>Discount</h2>
            <div className="split">
              <button className={discounting === 'line' ? 'tab on' : 'tab'} onClick={() => setDiscounting('line')} disabled={!selected}>{selected ? `This line: ${selected.name}` : 'Tap a line first'}</button>
              <button className={discounting === 'sale' ? 'tab on' : 'tab'} onClick={() => setDiscounting('sale')}>The whole sale</button>
            </div>
            <div className="quick">
              {[5, 10, 20, 50].map((value) => <button key={value} onClick={() => void applyDiscount(discounting, { kind: 'percent', value })}>{value}%</button>)}
            </div>
            {keyedPence(entry) ? (
              <div className="split">
                {Number(entry) <= 100 && <button onClick={() => void applyDiscount(discounting, { kind: 'percent', value: Number(entry) })}>{Number(entry)}% off</button>}
                <button onClick={() => void applyDiscount(discounting, { kind: 'amount', pence: Number(entry) })}>{formatPence(Number(entry))} off</button>
              </div>
            ) : <p className="muted">For any other amount: close this, type the number on the keypad, then press Discount again.</p>}
            {(discounting === 'line' ? !!selected?.discount : basket.lines.some((l) => !l.voided && l.discount)) && <button className="danger" onClick={() => void applyDiscount(discounting, null)}>Remove the discount</button>}
            <button onClick={() => setDiscounting(null)}>Cancel</button>
          </div>
        </div>
      )}

      {showParked && (
        <div className="overlay" role="dialog" aria-label="Parked sales">
          <div className="tender approval">
            <h2>Parked sales</h2>
            <ul className="results">
              {parked.map((sale) => (
                <li key={sale.id}><button onClick={() => void resume(sale)}>
                  <span className="name">{sale.basket.lines.filter((l) => !l.voided).map((l) => l.name).slice(0, 3).join(', ')}
                    <small>Parked at {new Date(sale.parkedAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })} · {totals(sale.basket).itemCount} items</small></span>
                  <span className="amount">{formatPence(totals(sale.basket).totalPence)}</span>
                </button></li>
              ))}
            </ul>
            <button onClick={() => setShowParked(false)}>Close</button>
          </div>
        </div>
      )}

      {menu && (
        <Dashboard
          dayId={dayId} tillName={tillName} who={who} seeFigures={seeFigures} waiting={waiting} parked={parked.length}
          onClose={() => setMenu(false)} onSetup={() => { setMenu(false); onSetup() }}
          groups={[
            { name: 'Refunds and receipts', actions: [
              { id: 'refund', title: 'Refund', hint: 'The customer has the receipt', onPress: () => { setMenu(false); onRefund() } },
              { id: 'loose-refund', title: 'Refund, no receipt', hint: hasLiveLines(basket) ? `Refund the ${sums.itemCount} ${sums.itemCount === 1 ? 'item' : 'items'} in the basket: ${formatPence(sums.totalPence)}` : 'Scan the returned items first, then press this', onPress: () => void refundNoReceipt() },
              { id: 'receipts', title: 'Receipts', hint: 'Print a copy or a gift receipt', onPress: () => { setMenu(false); onReceipts() } },
            ] },
            { name: 'Cash drawer', actions: [
              { id: 'drawer', title: 'Open drawer', hint: 'No sale. Needs a manager', onPress: () => void noSale() },
              { id: 'paid-out', title: `Paid out${typedPence ? `: ${formatPence(typedPence)}` : ''}`, hint: typedPence ? 'Cash from the drawer to pay for something' : 'Type the amount on the keypad first', onPress: () => void cashMove('paid_out') },
              { id: 'cash-lift', title: `Cash lift${typedPence ? `: ${formatPence(typedPence)}` : ''}`, hint: typedPence ? 'Cash from the drawer to the safe' : 'Type the amount on the keypad first', onPress: () => void cashMove('cash_lift') },
              ...(cardOn ? [{ id: 'cashback', title: cashback > 0 ? `Remove the cashback (${formatPence(cashback)})` : `Cashback${typedPence ? `: ${formatPence(typedPence)}` : ''}`, hint: cashback > 0 ? 'Take it off this sale' : typedPence ? 'Cash handed over on a card sale' : 'Scan the items, type the amount, then press this', onPress: setCashbackFromEntry }] : []),
            ] },
            { name: 'Day and till', actions: [
              { id: 'reports', title: 'Reports', hint: 'X report (so far) and Z report (end of day)', onPress: () => { setMenu(false); if (basket.lines.length > 0) say('error', 'Finish or void this sale before running a report.'); else onReports() } },
              { id: 'fix', title: 'Fix a product', hint: selected?.productId ? `Change the name, price or VAT of ${selected.name}` : 'Tap its line in the basket first', onPress: () => void startFixing() },
              ...(onLock ? [{ id: 'lock', title: 'Lock the till', hint: 'Back to "Who is using the till?"', onPress: () => { setMenu(false); if (basket.lines.length > 0) say('error', 'Finish or void this sale before locking the till.'); else onLock() } }] : []),
            ] },
          ]}
        />
      )}
    </div>
  )
}
