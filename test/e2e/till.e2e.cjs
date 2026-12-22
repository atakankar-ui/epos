// Drives the real app like a cashier, with a stand-in for the shared database.
// Cloud sessions only (needs Playwright and, on Linux, xvfb):  npm run e2e   (optional: a folder for screenshots)
const { _electron: electron } = require('playwright')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const assert = require('node:assert/strict')

const dir = path.resolve(__dirname, '../..')
const shots = process.argv[2]
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'till-e2e-')) // fresh, empty till PC each run
const desktop = fs.mkdtempSync(path.join(os.tmpdir(), 'till-desktop-')) // where the equipment report is saved
const printJobs = fs.mkdtempSync(path.join(os.tmpdir(), 'till-jobs-')) // the stand-in printer: each job lands here as a file
const jobs = () => fs.readdirSync(printJobs).sort().map((f) => fs.readFileSync(path.join(printJobs, f)))
const KICK = Buffer.from([0x1b, 0x70, 0x00, 0x19, 0xfa])

// ---------- the stand-in database ----------
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
const uid = '11111111-1111-4111-8111-111111111111', org = '22222222-2222-4222-8222-222222222222'
const exp = Math.floor(Date.now() / 1000) + 3600
const jwt = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: uid, role: 'authenticated', exp })}.sig`
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': 'content-range' }
const json = (route, body, status = 200) => route.fulfill({ status, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify(body) })

const products = [
  { id: 'a1', name: 'Coca-Cola Original 500ml', till_name: 'COLA 500ML', barcode: '5000112637922', retail_price: 1.49, vat_rate: 0.2 },
  { id: 'a2', name: 'White Bread 800g', till_name: null, barcode: '0012345678905', retail_price: 1.2, vat_rate: 0 },
  { id: 'a3', name: 'New Biscuits', till_name: null, barcode: '222', retail_price: null, vat_rate: 0.2 },
  { id: 'a4', name: 'Fan Heater 2kW', till_name: null, barcode: '333', retail_price: 21, vat_rate: 0.05 },
  { id: 'a5', name: 'Mystery Tin', till_name: null, barcode: '444', retail_price: 0.99, vat_rate: null },
  { id: 'a6', name: 'Bread roll', till_name: null, barcode: null, retail_price: 0.45, vat_rate: 0 },
  { id: 'a7', name: 'Daily Mirror', till_name: null, barcode: null, retail_price: 1.3, vat_rate: 0 },
  { id: 'a8', name: 'Smirnoff Vodka 70cl', till_name: null, barcode: '555', retail_price: 16.99, vat_rate: 0.2, min_age: null },
  { id: 'a9', name: 'Glens Vodka 35cl', till_name: null, barcode: '556', retail_price: 9.99, vat_rate: 0.2, min_age: null },
  { id: 'a10', name: 'Six Digit', till_name: null, barcode: '654321', retail_price: 2, vat_rate: 0 },
]
for (let i = products.length; i < 2304; i++) products.push({ id: `f${String(i).padStart(5, '0')}`, name: `Filler product ${i}`, till_name: null, barcode: String(9000000000000 + i), retail_price: 1, vat_rate: null })

const server = {
  offline: false,
  actingOrg: org,
  refuseSales: false, // the database says no (as it would if the row rules rejected the sale)
  failItemsOnce: false, // the connection drops half-way through one sale
  tills: [{ id: 'old-till', name: 'Till 1', receipt_prefix: 'T1' }], // the shop already has a Till 1
  rows: { sales: new Map(), sale_items: new Map(), payments: new Map(), refunds: new Map(), refund_items: new Map(), audit_log: new Map(), day_sessions: new Map() },
  staff: [],
  posts: 0,
  shopSettings: [],
  productWrites: [],
  offers: [], // multi-buy offers, each with its offer_products
  buttons: [], // the shop's product buttons
  packs: [], // pack barcodes
}

function handle(route) {
  const req = route.request(), url = new URL(req.url()), p = url.pathname
  if (server.offline) return route.abort('internetdisconnected')
  if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
  if (p.startsWith('/auth/v1/token')) return json(route, { access_token: jwt, token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: 'r', user: { id: uid, email: 'owner@example.com', aud: 'authenticated', role: 'authenticated' } })
  if (p.startsWith('/auth/v1/')) return route.fulfill({ status: 204, headers: cors })
  if (p === '/rest/v1/rpc/current_org') return json(route, server.actingOrg)
  if (p === '/rest/v1/orgs') return json(route, { id: org, name: 'Corner Test Shop' })
  if (p === '/rest/v1/memberships') return json(route, { role: server.role ?? 'buyer' })
  if (p === '/rest/v1/products' && req.method() === 'PATCH' && (url.searchParams.get('id') ?? '').startsWith('in.')) { // many products marked for an age check at once
    const ids = url.searchParams.get('id').slice(4, -1).split(','), body = req.postDataJSON(), hit = products.filter((x) => ids.includes(x.id))
    hit.forEach((x) => Object.assign(x, body))
    return json(route, hit.map((x) => ({ id: x.id })))
  }
  if (p === '/rest/v1/products' && (req.method() === 'POST' || req.method() === 'PATCH')) { // a product added or corrected at the till
    const body = req.postDataJSON(), rate = { 20: 0.2, 5: 0.05, Z: 0 }[body.vat_code]
    let row
    if (req.method() === 'POST') { row = { id: `new-${products.length}`, till_name: null, ...body, vat_rate: rate }; products.push(row) }
    else { row = products.find((x) => `eq.${x.id}` === url.searchParams.get('id')); Object.assign(row, body, { vat_rate: rate }) }
    server.productWrites.push({ method: req.method(), ...body })
    return json(route, [row], req.method() === 'POST' ? 201 : 200)
  }
  if (p === '/rest/v1/products') {
    if (req.method() === 'HEAD') return route.fulfill({ status: 200, headers: { ...cors, 'content-range': `*/${products.length}` }, body: '' })
    // The till asks page by page: "the next 1,000 after this id" (v0.20.2), as the real database answers it.
    const after = (url.searchParams.get('id') ?? '').replace(/^gt\./, ''), limit = Number(url.searchParams.get('limit') ?? 1000)
    const sorted = [...products].sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0))
    // "one of these barcodes" (v0.20.3: a barcode the till does not know is asked for on its own)
    const wanted = (url.searchParams.get('barcode') ?? '').startsWith('in.(') ? url.searchParams.get('barcode').slice(4, -1).split(',').map((b) => b.replace(/"/g, '')) : null
    if (wanted) { server.barcodeAsks = (server.barcodeAsks ?? 0) + 1; return json(route, sorted.filter((x) => wanted.includes(x.barcode)).slice(0, limit)) }
    return json(route, sorted.filter((x) => !after || x.id > after).slice(0, limit))
  }
  if (p === '/rest/v1/tills') {
    if (req.method() === 'POST') {
      const till = { id: '33333333-3333-4333-8333-333333333333', ...req.postDataJSON() }
      server.tills.push(till)
      return json(route, till, 201)
    }
    return json(route, server.tills)
  }
  if (p === '/rest/v1/quick_buttons') {
    const id = (url.searchParams.get('id') ?? '').replace('eq.', '')
    if (req.method() === 'POST') { const row = { id: `button-${server.buttons.length + 1}`, ...req.postDataJSON() }; server.buttons.push(row); return json(route, [{ id: row.id }], 201) }
    if (req.method() === 'DELETE') { server.buttons = server.buttons.filter((b) => b.id !== id); return json(route, [{ id }]) }
    if (req.method() === 'PATCH') { Object.assign(server.buttons.find((b) => b.id === id), req.postDataJSON()); return json(route, [{ id }]) }
    return json(route, [...server.buttons].sort((a, b) => a.position - b.position))
  }
  if (p === '/rest/v1/pack_barcodes') {
    if (req.method() === 'POST') { const row = { id: `pack-${server.packs.length + 1}`, ...req.postDataJSON() }; server.packs.push(row); return json(route, [row], 201) }
    if (req.method() === 'DELETE') { const id = url.searchParams.get('id').replace('eq.', ''); server.packs = server.packs.filter((k) => k.id !== id); return json(route, [{ id }]) }
    return json(route, server.packs)
  }
  if (p === '/rest/v1/offers') {
    if (req.method() === 'POST') { const row = { id: `offer-${server.offers.length + 1}`, offer_products: [], ...req.postDataJSON() }; server.offers.push(row); return json(route, [{ id: row.id }], 201) }
    if (req.method() === 'DELETE') { const id = url.searchParams.get('id').replace('eq.', ''); server.offers = server.offers.filter((o) => o.id !== id); return json(route, [{ id }]) }
    return json(route, server.offers)
  }
  if (p === '/rest/v1/offer_products' && req.method() === 'POST') {
    for (const link of [].concat(req.postDataJSON())) server.offers.find((o) => o.id === link.offer_id).offer_products.push({ product_id: link.product_id })
    return route.fulfill({ status: 201, headers: cors, body: '' })
  }
  if (p === '/rest/v1/shop_settings') {
    if (req.method() === 'POST') { server.shopSettings = [req.postDataJSON()]; return json(route, [{ org_id: org }], 201) }
    return json(route, server.shopSettings)
  }
  if (p === '/rest/v1/staff') {
    if (req.method() === 'POST') { const row = { id: `staff-${server.staff.length + 1}`, active: true, ...req.postDataJSON() }; server.staff.push(row); return json(route, [{ id: row.id }], 201) }
    if (req.method() === 'PATCH') { const row = server.staff.find((r) => `eq.${r.id}` === url.searchParams.get('id')); Object.assign(row, req.postDataJSON()); return json(route, [{ id: row.id }]) }
    return json(route, server.staff)
  }
  const table = p.replace('/rest/v1/', '')
  if (server.rows[table] && req.method() === 'GET') {
    // "column = value" filters are honoured, as the real database does (the refund page asks for one sale's card refunds).
    const wanted = [...url.searchParams.entries()].filter(([k, v]) => k !== 'select' && v.startsWith('eq.')).map(([k, v]) => [k, v.slice(3)])
    return json(route, [...server.rows[table].values()].filter((row) => wanted.every(([k, v]) => String(row[k]) === v)))
  }
  if (table === 'day_sessions' && req.method() === 'PATCH') { // close a day: only one that is still open, as the real rule says
    const row = server.rows.day_sessions.get(url.searchParams.get('id').replace('eq.', ''))
    if (row && !row.closed_at) Object.assign(row, req.postDataJSON())
    return route.fulfill({ status: 204, headers: cors })
  }
  if (server.rows[table] && req.method() === 'POST') {
    server.posts++
    if (table === 'sales' && server.refuseSales) return json(route, { code: '42501', message: 'new row violates row-level security policy for table "sales"' }, 403)
    if (table === 'sale_items' && server.failItemsOnce) { server.failItemsOnce = false; return route.abort('connectionreset') }
    for (const row of [].concat(req.postDataJSON())) if (!server.rows[table].has(row.id)) server.rows[table].set(row.id, row) // duplicates ignored, like the real one
    return route.fulfill({ status: 201, headers: cors, body: '' })
  }
  return json(route, [])
}

// ---------- driving the app ----------
let app, win
const errors = []
async function launch() {
  app = await electron.launch({ executablePath: path.join(dir, 'node_modules/electron/dist/electron'), args: ['--no-sandbox', `--user-data-dir=${profile}`, ...(process.env.TILL_SHOT_SCALE ? [`--force-device-scale-factor=${process.env.TILL_SHOT_SCALE}`] : []), dir], cwd: dir, env: { ...process.env, TILL_PRINT_TO_FILE: printJobs, TILL_FAKE_UPDATE: '0.15.0', TILL_FAKE_PORTS: 'COM3,COM7', TILL_FAKE_DISPLAY: '1', TILL_FAKE_LOOKUP: '50123456=Fizzy Orange 330ml', TILL_REPORT_DIR: desktop, TILL_PICK_FOLDER: path.join(desktop, 'usb'), TILL_PICK_FILE: path.join(desktop, 'restore-me.sqlite') } })
  win = await app.firstWindow()
  win.on('pageerror', (e) => errors.push(e.message))
  await win.route('https://gobbuzoypsfbrkayfuod.supabase.co/**', handle)
}
const total = () => win.textContent('[data-testid=total]')
const message = async () => (await win.textContent('.message')).trim()
const lines = async () => (await win.locator('.line').allInnerTexts()).map((t) => t.replace(/\s+/g, ' '))
const scan = async (code) => { await win.keyboard.type(code); await win.keyboard.press('Enter') }
const jobsAre = async (n) => { for (let i = 0; i < 80 && jobs().length < n; i++) await win.waitForTimeout(50); assert.equal(jobs().length, n, 'print jobs') }
const step = (name) => console.log('ok  ' + name)
const shot = async (name) => { if (shots) await win.screenshot({ path: path.join(shots, name + '.png') }) }
const linkIs = (text) => win.waitForFunction((t) => document.querySelector('[data-testid=link]')?.textContent === t, text, { timeout: 10000 })
const waitingIs = (n, timeout = 10000) => win.waitForFunction((n) => (document.querySelector('[data-testid=waiting]')?.textContent ?? '0').startsWith(String(n)), n, { timeout })
const setNet = async (online) => { server.offline = !online; await win.evaluate((e) => window.dispatchEvent(new Event(e)), online ? 'online' : 'offline') }
const because = async (reason) => { await win.click(`.approval >> text="${reason}"`); await win.waitForSelector('.approval', { state: 'detached' }); await win.waitForTimeout(250) } // the log entry is written, then the screen changes
const audits = (action) => [...server.rows.audit_log.values()].filter((a) => a.action === action)
const pin = async (digits) => { await win.keyboard.type(digits, { delay: 45 }); await win.keyboard.press('Enter') } // typed at a person's speed: the PIN pad ignores anything arriving as fast as a scanner
const openSetup = async () => { await win.click('.topbar >> text=Dashboard'); await win.click('[data-testid=dash-setup]') }
const totalIs = (t) => win.waitForFunction((t) => document.querySelector('[data-testid=total]')?.textContent === t, t, { timeout: 10000 })
const saved = () => win.waitForFunction(() => document.querySelector('.message')?.textContent.includes('Sale saved'))
const alertText = async () => (await win.textContent('.tender [role=alert]')).trim()
const sellCola = async () => { await scan('5000112637922'); await win.click('.pay.by-cash'); await win.click('.quick >> text=Exact'); await win.click('text=Next customer'); await saved(); return message() }

;(async () => {
  // ----- first start: sign in, connect, download -----
  await launch()
  await win.fill('input[type=email]', 'owner@example.com')
  await win.fill('input[type=password]', 'x')
  server.role = 'staff'
  await win.click('button[type=submit]')
  await win.waitForSelector('[data-testid=connect-staff]'); assert.match(await win.textContent('[data-testid=connect-staff]'), /This is a Staff login\. A till has to be connected with a Buyer login/); assert.equal(await win.locator('[data-testid=connect-yes]').count(), 0); assert.deepEqual(server.tills.map((t) => t.receipt_prefix), ['T1']); await shot('connect-staff')
  server.role = 'buyer'; await win.click('text=Check again'); step('a Staff login cannot connect a till: it is told to use a Buyer login, and nothing is registered')
  await win.waitForSelector('[data-testid=connect-shop]'); assert.match(await win.textContent('[data-testid=connect-shop]'), /Connect this PC to Corner Test Shop\?/); assert.deepEqual(server.tills.map((t) => t.receipt_prefix), ['T1'])
  await win.waitForSelector('text=This is a test shop'); await shot('connect'); step('after sign-in the till says which shop it is about to join and registers nothing until that is confirmed')
  await win.click('[data-testid=connect-yes]')
  await win.waitForSelector('text=Start the day', { timeout: 20000 })
  await scan('5000112637922'); await win.waitForSelector('[data-testid=scan-ignored]'); assert.equal(await win.textContent('[data-testid=money]'), '£0.00'); assert.equal(server.rows.day_sessions.size, 0); assert.equal(await win.locator('.sell').count(), 0)
  step('a barcode scanned on the Start the day page is not a float and does not start the day')
  await win.keyboard.type('150000', { delay: 45 }); await win.click('button:has-text("Start the day")'); await win.waitForSelector('text=/is a very large float/'); assert.equal(server.rows.day_sessions.size, 0); await win.click('.keys >> text="C"'); step('a float over £1,000 is questioned before the day opens')
  await win.waitForSelector('[data-testid=equipment-note]'); await shot('start-day'); step('first start: the Start the day page says the equipment has not been checked yet (it does not stop the day starting)')
  await win.keyboard.type('5000'); assert.equal(await win.textContent('[data-testid=money]'), '£50.00'); await win.keyboard.press('Enter') // Enter starts the day
  await win.waitForSelector('.sell')
  assert.match(await win.textContent('.topbar'), /Corner Test Shop.*Till 2.*TEST SHOP/); await waitingIs(0)
  const day1 = [...server.rows.day_sessions.values()][0]
  assert.deepEqual({ ...day1, id: 0, opened_at: 0 }, { id: 0, org_id: org, till_id: '33333333-3333-4333-8333-333333333333', z_number: 1, opened_at: 0, opened_by: null, opening_float: 50 }); step('start the day with a £50 float: the trading day is opened and sent')
  assert.deepEqual(server.tills.map((t) => t.receipt_prefix), ['T1', 'T2']); step('first start: registered as Till 2 (Till 1 was taken) and downloaded the products')
  await linkIs('Online'); step('shows Online')

  // ----- the selling screen (Phase 2) -----
  await scan('5000112637922')
  assert.equal(await total(), '£1.49'); assert.match((await lines())[0], /^1 COLA 500ML £1\.49 each · VAT 20% £1\.49$/); step('scan adds the item, using the till name')
  await scan('5000112637922'); assert.equal((await lines()).length, 1); assert.equal(await total(), '£2.98'); step('second scan raises quantity to 2')
  await scan('12345678905'); assert.equal(await total(), '£4.18'); step('barcode found without its leading zeros')
  await scan('7777'); await win.waitForSelector('.approval >> text=No product with barcode 7777'); assert.equal(await message(), 'No product with barcode 7777.'); await win.click('.approval button:has-text("Cancel")'); await win.waitForSelector('.approval', { state: 'detached' }); await win.waitForTimeout(150); step('unknown barcode is refused with a clear message')
  await scan('222'); assert.match(await message(), /New Biscuits has no price/)
  await scan('250'); assert.equal(await total(), '£6.68'); step('item with no price asks for one, then sells at £2.50')
  await win.keyboard.type('5'); await win.click('.actions >> text=Qty'); assert.equal(await total(), '£16.68'); step('typed quantity applied to the selected line')
  await win.click('.actions >> text=+ 1'); assert.equal(await total(), '£19.18')
  await win.click('.actions >> text=− 1'); await because('Scanned by mistake'); assert.equal(await total(), '£16.68'); step('+1 and −1 buttons: taking one off asks why and is logged, like any void')
  await win.click('.line >> text=White Bread'); await win.click('text=Void line')
  await scan('5000112637922'); assert.equal(await total(), '£16.68') // a scan while the reason box is open adds nothing
  await because('Scanned by mistake')
  assert.equal(await total(), '£15.48'); assert.equal(await win.locator('.line.voided').count(), 1); step('void line: struck through, taken off the total')
  await win.click('.tabs >> text=Search'); await win.fill('.search-box', 'heat fan'); assert.equal(await win.locator('.tile').count(), 1)
  await win.keyboard.type('12'); await win.fill('.search-box', 'heater'); await win.click('.tile'); await win.click('.tabs >> text=No barcode')
  assert.equal(await total(), '£36.48'); assert.equal((await win.textContent('[data-testid=entry]')).trim(), ''); step('search by name and tap to add')
  await scan('444'); for (const k of ['9', '9']) await win.click(`.keys >> text="${k}"`); await win.click('.misc')
  assert.equal(await total(), '£38.46')
  const vat = (await win.locator('.totals .vat span').allInnerTexts()).map((t) => t.replace(/\s+/g, ' '))
  assert.deepEqual(vat, ['VAT 20%: £2.58 on £15.48', 'VAT 5%: £1.00 on £21.00', 'VAT 0%: £0.00 on £1.98']); step('VAT breakdown by rate is right'); await shot('basket')
  await win.click('text=Void sale'); await win.click('.approval >> text=Cancel'); assert.equal(await total(), '£38.46')
  await win.click('text=Void sale'); await because('Customer changed their mind'); assert.equal(await total(), '£0.00'); step('void sale asks why first, then clears the basket')
  assert.equal(server.rows.sales.size, 0); step('a voided sale sends nothing')

  // ----- the product buttons and the Card button on the selling screen -----
  assert.deepEqual(await win.locator('.tile span').allInnerTexts(), ['Bread roll', 'Daily Mirror'])
  await win.click('.tile >> text=Bread roll'); await win.click('.tile >> text=Bread roll'); await win.click('.tile >> text=Daily Mirror')
  assert.equal(await total(), '£2.20'); assert.match((await lines())[0], /^2 Bread roll/); step('No barcode tab: one tap sells bread and papers')
  await shot('selling')
  await win.click('.pay.by-card'); assert.equal(await win.textContent('[data-testid=card-amount]'), '£2.20'); step('Card on the selling screen goes straight to the card-machine step')
  await win.click('text=No, declined or cancelled'); await win.click('text=Back to basket'); await win.click('text=Void sale'); await because('Scanned by mistake')
  assert.equal(server.rows.sales.size, 0)

  // ----- a sale while online -----
  await scan('5000112637922'); await scan('5000112637922'); await scan('12345678905'); await scan('444')
  await win.click('.line >> text=White Bread'); await win.click('text=Void line'); await because('Wrong item or price')
  await win.click('.pay.by-cash')
  assert.equal(await win.textContent('[data-testid=due]'), '£3.97')
  assert.deepEqual(await win.locator('.quick button').allInnerTexts(), ['Exact', '£5', '£10', '£20', '£50'])
  await win.keyboard.type('3'); assert.equal(await win.textContent('[data-testid=change-line]'), '£3.94 short')
  assert.equal(await win.locator('text=Take cash').isDisabled(), true); await win.keyboard.press('Enter') // not enough: Enter does nothing
  await scan('') ; await win.keyboard.type('00') // £3.00, still short
  assert.equal(await win.textContent('[data-testid=change-line]'), '£0.97 short')
  await win.click('.tender .keys >> text="C"'); await win.keyboard.type('500')
  assert.equal(await win.textContent('[data-testid=change-line]'), 'Change £1.03'); step('payment page: cash typed in, shows what is short, then the change')
  await shot('tender')
  await win.keyboard.press('Enter')
  assert.equal(await win.textContent('[data-testid=change]'), '£1.03'); await shot('change')
  await win.click('text=Next customer'); await saved()
  assert.equal(await message(), 'Sale saved: £3.97 cash, £1.03 change. Receipt T2-000001.'); assert.equal(await total(), '£0.00'); assert.equal((await lines()).length, 0)
  step('typing or scanning while paying never adds items to the basket')
  await waitingIs(0)
  const sale1 = [...server.rows.sales.values()][0]
  assert.equal(sale1.day_session_id, day1.id)
  assert.deepEqual({ ...sale1, id: 0, sold_at: 0 }, { id: 0, org_id: org, till_id: '33333333-3333-4333-8333-333333333333', day_session_id: day1.id, staff_id: null, status: 'completed', total: 3.97, vat_total: 0.5, discount_total: 0, sold_at: 0, receipt_seq: 1, receipt_no: 'T2-000001' })
  const items1 = [...server.rows.sale_items.values()]
  assert.deepEqual(items1.map((i) => [i.line_no, i.product_id, i.quantity, i.line_total, i.vat_rate, i.vat_amount, i.voided]), [[1, 'a1', 2, 2.98, 0.2, 0.5, false], [2, 'a2', 1, 1.2, 0, 0, true], [3, 'a5', 1, 0.99, 0, 0, false]])
  assert.deepEqual([...server.rows.payments.values()].map((p) => [p.sale_id, p.method, p.amount, p.tendered, p.change_given]), [[sale1.id, 'cash', 3.97, 5, 1.03]]); step('online sale: saved, receipt T2-000001, and the database got the sale, its 3 lines (product id + quantity on each) and the payment')
  assert.deepEqual([...server.rows.audit_log.values()].map((a) => [a.action, a.reason, a.amount, a.staff_id]), [['void_line', 'Scanned by mistake', 2.5, null], ['void_line', 'Scanned by mistake', 1.2, null], ['void_sale', 'Customer changed their mind', 38.46, null], ['void_sale', 'Scanned by mistake', 2.2, null], ['void_line', 'Wrong item or price', 1.2, null]])
  assert.equal(audits('void_line')[1].details.name, 'White Bread 800g'); assert.deepEqual([audits('void_line')[0].details.quantity, audits('void_line')[0].details.of], [1, 6]); step('audit log: both voided lines and the voided sale were logged with reason, amount and time, and sent')

  // ----- internet goes down -----
  await setNet(false); await linkIs('Offline'); step('internet off: shows "Offline"')
  assert.match(await sellCola(), /Receipt T2-000002/); assert.match(await sellCola(), /Receipt T2-000003/)
  await waitingIs(2); assert.equal(server.rows.sales.size, 1); step('two sales made offline: saved on the PC, "2 sales waiting to send"')
  await shot('offline')
  await scan('5000112637922'); await win.click('.pay.by-cash')
  assert.equal(await win.locator('.card-btn').isDisabled(), false); await win.waitForSelector('text=/If the card machine itself is still working/')
  await win.click('text=Back to basket'); assert.equal(await total(), '£1.49'); await win.click('text=Void sale'); await because('Scanned by mistake'); await waitingIs(3); step('offline: cards can still be taken if the card machine works on its own; Back to basket keeps the basket')
  await openSetup(); await win.waitForSelector('text=Waiting to send: 3')
  assert.equal(await win.locator('button:has-text("Disconnect")').isDisabled(), true); step('cannot disconnect the till while sales are waiting')
  await win.click('text=Back to till')

  // ----- power cut: close the app with sales unsent, start it again with no internet -----
  await app.close()
  await launch(); server.offline = true
  await win.waitForSelector('.sell', { timeout: 20000 })
  assert.match(await win.textContent('.topbar'), /Corner Test Shop.*Till 2/); step('restart with no internet: opens straight to the till, no sign-in')
  await waitingIs(3); step('the 2 unsent sales and the unsent log entry survived the restart')
  assert.match(await sellCola(), /Receipt T2-000004/); await waitingIs(4); step('products work from the local copy and receipt numbers carry on (T2-000004)')

  // ----- internet back, but the connection drops half-way through one sale -----
  server.failItemsOnce = true
  await setNet(true); await waitingIs(0, 40000); await linkIs('Online') // the dropped sale is retried on the next 15-second round
  assert.equal(server.rows.sales.size, 4); assert.equal(server.rows.sale_items.size, 6); assert.equal(server.rows.payments.size, 4)
  assert.deepEqual([...server.rows.sales.values()].map((s) => s.receipt_no).sort(), ['T2-000001', 'T2-000002', 'T2-000003', 'T2-000004'])
  for (const s of server.rows.sales.values()) assert.equal([...server.rows.payments.values()].filter((p) => p.sale_id === s.id).length, 1)
  step('internet back: all sales sent, even with the connection dropping mid-sale; nothing lost, nothing doubled')

  // ----- the database refuses a sale: it must be kept and retried -----
  server.refuseSales = true
  assert.match(await sellCola(), /Receipt T2-000005/)
  await win.waitForSelector('.waiting.bad'); await openSetup()
  await win.waitForSelector('text=/1 could not be accepted.*row-level security/'); await shot('refused'); step('a sale the database refuses is kept on the PC and the reason is shown in Setup')
  server.refuseSales = false
  await win.click('text=Send and update now'); await win.waitForSelector('text=Waiting to send: 0')
  assert.equal(server.rows.sales.size, 5); step('once accepted it is sent: 5 sales in the database')

  // ----- sign-in switched to another shop: its products must not reach this till -----
  server.actingOrg = '99999999-9999-4999-8999-999999999999'
  await win.click('text=Send and update now'); await win.waitForSelector('text=/working in a different shop/'); step('sign-in acting in another shop: products are not updated, and Setup says why')
  server.actingOrg = org
  await win.click('text=Send and update now'); await win.waitForSelector('text=/fetched every 10 minutes/')
  await win.waitForSelector('text=Product check'); await shot('setup')

  // ----- card payments on the shop's own card machine -----
  await win.click('text=Back to till'); await linkIs('Online')
  await scan('333'); await win.click('.pay.by-cash'); await win.click('.card-btn')
  assert.equal(await win.textContent('[data-testid=card-amount]'), '£21.00'); await shot('card-confirm')
  await scan('5000112637922'); await win.keyboard.press('Enter'); await win.waitForTimeout(300)
  assert.equal(server.rows.sales.size, 5); assert.equal(await win.locator('text=Did the card machine say APPROVED?').count(), 1); step('card: shows the amount to key into the card machine; a scan or the Enter key can never count as "approved"')
  await win.click('text=No, declined or cancelled'); assert.match(await alertText(), /Card not taken, so nothing was saved/); assert.equal(server.rows.sales.size, 5); step('card declined on the machine: nothing saved, try again or take cash')
  await win.click('.card-btn'); await win.click('text=Yes, approved'); await win.waitForSelector('text=Paid by card')
  await win.click('text=Next customer'); await saved(); assert.equal(await message(), 'Sale saved: £21.00 card. Receipt T2-000006.'); await waitingIs(0)
  const cardPay = [...server.rows.payments.values()].find((x) => x.method === 'card')
  assert.deepEqual([cardPay.amount, cardPay.tendered, cardPay.change_given, cardPay.stripe_payment_intent_id, cardPay.card_brand], [21, null, null, null, null]); assert.equal(server.rows.sales.get(cardPay.sale_id).total, 21); step('card approved on the machine: sale saved and sent as a card sale')
  assert.equal(jobs().length, 0); step('with no printer chosen, sales go through and nothing is sent to a printer')

  // ----- receipt printer and cash drawer -----
  await openSetup()
  await win.selectOption('[data-testid=printer-kind]', 'network'); await win.fill('[data-testid=printer-host]', '192.168.1.50')
  await win.click('text=Print test receipt'); await win.waitForSelector('text=/Check the test receipt came out/')
  assert.equal(jobs().length, 1); assert.ok(jobs()[0].includes('Printer test')); assert.ok(!jobs()[0].includes(KICK)); step('Setup: choose a network printer, print a test receipt')
  await win.click('button:has-text("Test drawer")'); await win.waitForSelector('text=/The drawer should have opened/')
  assert.deepEqual([...jobs()[1]], [0x1b, 0x40, ...KICK]); step('Setup: Test drawer sends the drawer-open signal')
  // v0.20.0: pin and pulse, a drawer on a COM port, cut and character set
  await win.selectOption('[data-testid=drawer-pin]', '5'); await win.selectOption('[data-testid=drawer-pulse]', '100'); await win.click('button:has-text("Test drawer")'); await jobsAre(3)
  assert.deepEqual([...jobs()[2]], [0x1b, 0x40, 0x1b, 0x70, 0x01, 0x32, 0xfa]); step('drawer: the other pin and a longer pulse change the signal sent')
  await win.selectOption('[data-testid=drawer-kind]', 'serial'); await win.waitForFunction(() => document.querySelectorAll('[data-testid=drawer-port] option').length === 3); assert.deepEqual(await win.locator('[data-testid=drawer-port] option').allInnerTexts(), ['Choose a port', 'COM3: Test port (COM3)', 'COM7: Test port (COM7)'])
  await win.click('button:has-text("Test drawer")'); await win.waitForSelector('text=/No COM port has been chosen yet/')
  await win.selectOption('[data-testid=drawer-port]', 'COM7'); await win.click('button:has-text("Test drawer")'); await win.waitForSelector('text=Sent to COM7. The drawer should have opened.'); await jobsAre(4)
  assert.deepEqual([...jobs()[3]], [...KICK]); step('drawer on a COM port: lists the ports Windows reports, refuses to test with none chosen, sends the open signal to the chosen one')
  await win.selectOption('[data-testid=drawer-kind]', 'printer')
  await win.selectOption('[data-testid=printer-codepage]', 'wpc1252'); await win.selectOption('[data-testid=printer-cut]', 'full'); await win.click('text=Print test receipt'); await jobsAre(5)
  assert.ok(jobs()[4].includes(Buffer.from([0x1b, 0x74, 16])) && jobs()[4].includes(Buffer.from([0xa3, 0x31, 0x2e, 0x32, 0x33])) && jobs()[4].subarray(-4).equals(Buffer.from([0x1d, 0x56, 0x41, 0x00])))
  for (const part of ['BIG LINE', 'This line is bold', 'wpc1252', 'full, after 4 lines', 'Network']) assert.ok(jobs()[4].toString('latin1').includes(part), 'test receipt is missing: ' + part)
  await win.selectOption('[data-testid=printer-codepage]', 'pc437'); await win.selectOption('[data-testid=printer-cut]', 'partial'); await shot('printer-setup'); step('printer: character set and cut change the bytes; the test receipt lists the settings in use')
  await win.fill('[data-testid=shop-name]', 'Corner Shop Ltd'); await win.fill('[data-testid=shop-address]', '1 High Street\nLeeds LS1 1AA')
  await win.fill('[data-testid=shop-vat]', 'GB123456789'); await win.fill('[data-testid=shop-footer]', 'Thank you!')
  await win.click('text=Save receipt details'); await win.waitForSelector('text=/Every till in this shop will print these/')
  assert.deepEqual({ ...server.shopSettings[0], updated_at: 0 }, { org_id: org, trading_name: 'Corner Shop Ltd', address: '1 High Street\nLeeds LS1 1AA', vat_number: 'GB123456789', receipt_footer: 'Thank you!', updated_at: 0 }); step('receipt details saved for the whole shop')
  await shot('hardware')
  await win.click('text=Back to till')

  await scan('5000112637922'); await scan('5000112637922'); await win.click('.pay.by-cash'); await win.click('.quick >> text="£5"')
  await win.waitForSelector('text=Receipt printed.')
  const receipt = jobs()[6], words = receipt.toString('latin1')
  assert.deepEqual([...jobs()[5]], [0x1b, 0x40, ...KICK]); assert.ok(!receipt.includes(KICK)) // the drawer is its own job, sent before the receipt
  for (const part of ['Corner Shop Ltd', '1 High Street', 'Leeds LS1 1AA', 'VAT No. GB123456789', 'Receipt T2-000007', 'COLA 500ML', '2 x \x9c1.49', 'TOTAL', '\x9c2.98', 'Cash', '\x9c5.00', 'Change', '\x9c2.02', '20% on \x9c2.48 net', '\x9c0.50', 'Thank you!']) assert.ok(words.includes(part), 'receipt is missing: ' + part)
  step('cash sale: drawer opens first, then the receipt prints with shop details, items, total, cash, change and VAT')
  await win.click('text=Print a copy'); await win.waitForFunction((n) => true, 0); await win.waitForTimeout(300)
  assert.equal(jobs().length, 8); assert.ok(jobs()[7].includes('** COPY **')); assert.ok(!jobs()[7].includes(KICK)); step('Print a copy: marked COPY, drawer stays shut')
  await win.click('text=Next customer'); await saved()

  await scan('333'); await win.click('.pay.by-cash'); await win.click('.card-btn'); await win.click('text=Yes, approved'); await win.waitForSelector('text=Receipt printed.')
  assert.equal(jobs().length, 9); assert.ok(jobs()[8].toString('latin1').includes('Card') && jobs()[8].toString('latin1').includes('\x9c21.00')); assert.ok(!jobs()[8].includes(KICK)); step('card sale: receipt prints, drawer stays shut')
  await win.click('text=Next customer'); await saved()

  // ----- staff, PINs, manager-only actions, refunds -----
  assert.equal(audits('void_sale').length, 3)
  await scan('5000112637922'); await win.keyboard.type('99'); await win.click('.actions >> text=Price')
  await win.waitForSelector('text=/no manager has been set up yet/'); await win.click('.approval >> text=Cancel'); assert.equal(await total(), '£1.49')
  await win.click('text=Void sale'); await because('Scanned by mistake'); step('before any staff exist: selling needs no PIN, manager-only actions are refused')

  await openSetup()
  const addStaff = async (name, role, code) => { await win.fill('[data-testid=staff-name]', name); await win.selectOption('[data-testid=staff-role]', role); await win.fill('[data-testid=staff-pin]', code); await win.click('.add-staff >> text=Add'); await win.waitForSelector(`text=${name} was added.`) }
  await win.fill('[data-testid=staff-name]', 'Amy'); await win.selectOption('[data-testid=staff-role]', 'manager'); await win.fill('[data-testid=staff-pin]', '4321'); await win.click('.add-staff >> text=Add')
  await win.waitForSelector("text=A manager's PIN is 6 digits."); assert.equal(server.staff.length, 0); step('a new manager PIN must be 6 digits: a 4-digit one is refused')
  await addStaff('Amy', 'manager', '123456'); await addStaff('Bob', 'cashier', '5678')
  assert.deepEqual(server.staff.map((r) => [r.name, r.role, r.pin_hash.length, r.pin_salt.length]), [['Amy', 'manager', 64, 32], ['Bob', 'cashier', 64, 32]])
  assert.ok(!JSON.stringify(server.staff).includes('123456') && !JSON.stringify(server.staff).includes('5678')); step('Setup: added a manager and a cashier; their PINs are stored scrambled, never as typed')
  await shot('staff')
  await win.click('text=Back to till'); await win.waitForSelector('text=Who is using the till?'); await shot('gate')
  await scan('5000112637922') // a scan on the lock page does nothing
  await win.click('.topbar >> text=Setup'); await win.waitForSelector('text=A manager needs to allow this. Which manager?'); await win.click('.approval >> text=Cancel'); await win.waitForSelector('text=Who is using the till?'); assert.equal(audits('setup_opened').length, 0)
  step('once the shop has a manager, Setup asks for a manager PIN, from the lock page too; cancelling opens nothing')
  await win.click('.tiles >> text=Bob'); await pin('0000'); await win.waitForSelector('text=Wrong PIN.')
  await pin('5678'); await win.waitForSelector('.sell'); assert.equal(await win.textContent('[data-testid=who]'), 'Bob'); assert.equal(await total(), '£0.00'); step('the till is now locked until someone signs in; wrong PIN refused; Bob signs in')

  await win.click('.topbar >> text=Dashboard'); await win.click('[data-testid=dash-setup]'); await win.waitForSelector('text=Open Setup'); await win.click('.approval .tiles >> text=Amy'); await pin('000000'); await win.waitForSelector('text=Wrong PIN.')
  assert.equal(await win.locator('text=Back to till').count(), 0); await pin('123456'); await win.waitForSelector('text=Back to till'); await win.click('text=Back to till'); await win.waitForSelector('.sell'); await waitingIs(0)
  assert.deepEqual(audits('setup_opened').map((a) => [a.staff_id, a.approved_by]), [['staff-2', 'staff-1']]); step('a cashier cannot open Setup: it takes a manager PIN, and opening it is logged')
  await scan('5000112637922'); await win.keyboard.type('99'); await win.click('.actions >> text=Price')
  await win.waitForSelector('text=A manager needs to allow this. Which manager?'); assert.deepEqual(await win.locator('.approval .tiles button').allInnerTexts().then((t) => t.map((x) => x.split('\n')[0])), ['Amy'])
  await win.click('.approval .tiles >> text=Amy'); await pin('9999'); await win.waitForSelector('text=Wrong PIN.'); assert.equal(await total(), '£1.49')
  await pin('123456'); await win.waitForSelector('text=Allowed by Amy'); await shot('approval'); await because('Reduced to clear')
  assert.equal(await total(), '£0.99'); assert.match((await lines())[0], /£0\.99 each \(was £1\.49\)/); step('price change by a cashier: needs a manager PIN and a reason; line shows the old price')
  await win.click('.pay.by-cash'); await win.click('.quick >> text=Exact'); await win.click('text=Next customer'); await saved(); await waitingIs(0)
  const over = audits('price_override')[0], bobSale = [...server.rows.sales.values()].find((x) => x.receipt_no === 'T2-000009')
  assert.deepEqual([over.staff_id, over.approved_by, over.reason, over.amount, over.details.from, over.details.to], ['staff-2', 'staff-1', 'Reduced to clear', 0.99, 1.49, 0.99])
  assert.equal(bobSale.staff_id, 'staff-2'); assert.deepEqual([...server.rows.sale_items.values()].filter((i) => i.sale_id === bobSale.id).map((i) => [i.unit_price, i.original_unit_price]), [[0.99, 1.49]]); step('the sale records who sold it and the original price; the log records who changed it, who allowed it and why')

  const before = jobs().length
  await win.click('.topbar >> text=Dashboard'); await shot('menu'); await win.click('[data-testid=dash-drawer]'); await win.click('.approval .tiles >> text=Amy'); await pin('123456'); await because('Giving change')
  await win.waitForSelector('text=Drawer opened. This has been logged.'); assert.deepEqual([...jobs()[before]], [0x1b, 0x40, ...KICK]); await waitingIs(0)
  assert.deepEqual(audits('no_sale').map((a) => [a.staff_id, a.approved_by, a.reason]), [['staff-2', 'staff-1', 'Giving change']]); step('open drawer with no sale: manager PIN, reason, drawer opens, logged')

  await win.click('.topbar >> text=Dashboard'); await win.click('[data-testid=dash-refund]')
  await win.fill('[data-testid=refund-receipt]', '7'); await win.click('.tender button:has-text("Find")')
  await win.waitForSelector('text=Refund from receipt T2-000007'); await win.click('.stepper >> text="+"'); await win.click('.stepper >> text="+"')
  assert.equal(await win.textContent('[data-testid=refund-qty]'), '2 of 2'); await win.click('.stepper >> text="−"'); await shot('refund')
  await win.click('text=Refund £1.49 in cash'); await win.click('.approval .tiles >> text=Amy'); await pin('123456'); await because('Faulty or damaged')
  await win.waitForSelector('text=Refund slip printed.'); assert.equal(await win.textContent('[data-testid=refund-total]'), '£1.49')
  const slip = jobs()[before + 2]; assert.deepEqual([...jobs()[before + 1]], [0x1b, 0x40, ...KICK]); for (const part of ['REFUND', 'Refund T2-R000001', 'For receipt T2-000007', 'COLA 500ML', '-\x9c1.49', 'Reason: Faulty or damaged']) assert.ok(slip.toString('latin1').includes(part), 'refund slip is missing: ' + part)
  await win.click('.done >> text=Done'); await waitingIs(0)
  const refund = [...server.rows.refunds.values()][0], sale7 = [...server.rows.sales.values()].find((x) => x.receipt_no === 'T2-000007')
  assert.deepEqual([refund.sale_id, refund.receipt_no, refund.total, refund.vat_total, refund.method, refund.reason, refund.staff_id, refund.approved_by], [sale7.id, 'T2-R000001', 1.49, 0.25, 'cash', 'Faulty or damaged', 'staff-2', 'staff-1'])
  assert.deepEqual([...server.rows.refund_items.values()].map((i) => [i.refund_id, i.product_id, i.quantity, i.line_total, i.return_to_stock]), [[refund.id, 'a1', 1, 1.49, true]])
  assert.deepEqual(audits('refund').map((a) => [a.refund_id, a.sale_id, a.amount, a.approved_by]), [[refund.id, sale7.id, 1.49, 'staff-1']]); step('refund of 1 of 2 colas: manager PIN and reason, drawer opens, slip prints, database gets the refund with product and quantity, and it is logged')
  await win.click('.topbar >> text=Dashboard'); await win.click('[data-testid=dash-refund]'); await win.click('.results >> text=T2-000007')
  await win.waitForSelector('text=/1 already refunded/'); assert.equal(await win.textContent('[data-testid=refund-qty]'), '0 of 1'); await win.click('text=Different receipt'); await win.click('.tender >> text=Close'); step('the same receipt again: only the 1 cola not yet refunded can be refunded')

  await win.click('.topbar >> text=Dashboard'); await win.click('[data-testid=dash-refund]'); await win.fill('[data-testid=refund-receipt]', '8'); await win.click('.tender button:has-text("Find")')
  await win.waitForSelector('text=Refund from receipt T2-000008'); await win.click('.stepper >> text=All'); const slips = jobs().length
  await win.click('text=Refund £21.00 to the card (on the card machine)'); await win.click('.approval .tiles >> text=Amy'); await pin('123456'); await because('Faulty or damaged')
  assert.equal(await win.textContent('[data-testid=card-amount]'), '£21.00'); assert.equal(server.rows.refunds.size, 1)
  await win.click('text=Yes, refunded'); await win.waitForSelector('text=Refunded to the card'); await win.waitForSelector('text=Refund slip printed.')
  assert.ok(!jobs()[slips].includes(KICK) && jobs()[slips].includes('Paid back to card')); await win.click('.done >> text=Done'); await waitingIs(0)
  assert.deepEqual([...server.rows.refunds.values()].map((r) => [r.method, r.total]), [['cash', 1.49], ['card', 21]]); step('card refund: manager allows it, cashier does it on the card machine and confirms; saved as a card refund, drawer stays shut')

  await win.click('.topbar >> text=Dashboard'); await win.click('[data-testid=dash-lock]'); await win.waitForSelector('text=Who is using the till?')
  await win.click('.tiles >> text=Bob'); for (let i = 0; i < 5; i++) { await pin('0000'); await win.waitForTimeout(350) }
  await win.waitForSelector('text=/Too many wrong tries. Wait \\d+ seconds/'); await win.click('.pinpad >> text=Back'); await win.click('.tiles >> text=Bob'); await win.waitForSelector('text=/Too many wrong tries. Wait \\d+ seconds/')
  await pin('5678'); await win.waitForTimeout(500); assert.equal(await win.locator('.sell').count(), 0); await win.click('.pinpad >> text=Back'); step('five wrong PINs lock that person out, and closing the PIN pad and opening it again does not give a fresh set of guesses')
  await win.click('.tiles >> text=Amy'); await pin('123456'); await win.waitForSelector('.sell')
  await scan('5000112637922'); await win.keyboard.type('50'); await win.click('.actions >> text=Price'); await win.waitForSelector('text=Allowed by Amy'); await because('Damaged packaging')
  assert.equal(await total(), '£0.50'); await win.click('text=Void sale'); await because('Scanned by mistake'); step('lock the till; a manager signed in changes a price with a reason but no second PIN')

  // ----- X and Z reports -----
  await waitingIs(0)
  const pence = (x) => Math.round(x * 100), allPay = [...server.rows.payments.values()]
  const cashP = allPay.filter((x) => x.method === 'cash').reduce((t, x) => t + pence(x.amount), 0), cardP = allPay.filter((x) => x.method === 'card').reduce((t, x) => t + pence(x.amount), 0)
  const salesP = [...server.rows.sales.values()].reduce((t, x) => t + pence(x.total), 0), gbp = (n) => '£' + (n / 100).toFixed(2)
  assert.equal(salesP, cashP + cardP)
  await win.click('.topbar >> text=Dashboard'); await win.click('[data-testid=dash-reports]'); await win.click('.reasons >> text=X report')
  await win.waitForSelector('[data-testid=report]'); await win.waitForSelector('text=Report printed.')
  const xText = await win.textContent('[data-testid=report]')
  for (const part of ['X REPORT', 'Z number 1', `Sales (${server.rows.sales.size},`, gbp(salesP), gbp(cashP), gbp(cardP), 'Refunds (2)', '-£22.49', `Voided lines (${audits('void_line').length})`, `Voided sales (${audits('void_sale').length})`, 'Discounts and reductions (1)', 'Should be in the drawer', gbp(5000 + cashP - 149)]) assert.ok(xText.includes(part), 'X report is missing: ' + part)
  assert.ok(jobs()[jobs().length - 1].includes('X REPORT')); await shot('x-report')
  await win.click('.report >> text=Back'); step('X report: totals match every sale and payment in the database; it prints; nothing is reset')
  assert.equal([...server.rows.day_sessions.values()][0].closed_at, undefined)

  await win.click('.reasons >> text=Z report'); await win.waitForSelector('text=Z report: count the cash'); await shot('z-count')
  await win.keyboard.type(String(5000 + cashP - 149 + 100)); await win.click('.approval >> text=Next')
  await win.waitForSelector("text=Z report: the card machine's total"); await win.waitForTimeout(200); await win.keyboard.type(String(cardP - 2100)); await win.click('text=Close the day')
  await win.waitForSelector('text=The day is closed. Start a new day when you are ready to sell again.'); await win.waitForSelector('text=Report printed.')
  const zText = await win.textContent('[data-testid=report]'); assert.ok(zText.includes('Z REPORT') && /Over by\s+£1\.00/.test(zText) && zText.includes('They match')); await shot('z-report')
  assert.ok(jobs()[jobs().length - 1].includes('Z REPORT'))
  await win.click('.report >> text=Back'); await win.click('.tender >> text=Close'); await win.waitForSelector('text=Start the day'); await waitingIs(0)
  const closed = [...server.rows.day_sessions.values()][0], rep = closed.report
  assert.ok(closed.closed_at); assert.equal(closed.closed_by, 'staff-1'); assert.equal(pence(closed.counted_cash), 5000 + cashP - 149 + 100)
  assert.deepEqual([rep.kind, rep.zNumber, rep.sales.count, rep.sales.totalPence, rep.payments.cashPence, rep.payments.cardPence, rep.refunds.totalPence, rep.refunds.vatPence, rep.noSales, rep.discounts.count, rep.discounts.pence, rep.voids.lineCount, rep.voids.saleCount],
    ['Z', 1, server.rows.sales.size, salesP, cashP, cardP, 2249, 125, 1, 1, 50, audits('void_line').length, audits('void_sale').length])
  assert.deepEqual(rep.drawer, { floatPence: 5000, cashSalesPence: cashP, cashRefundsPence: 149, expectedPence: 5000 + cashP - 149, countedPence: 5000 + cashP - 49, differencePence: 100, paidOutPence: 0, liftsPence: 0, cashbackPence: 0 })
  assert.deepEqual(rep.cardCheck, { tillPence: cardP - 2100, machinePence: cardP - 2100, differencePence: 0 })
  assert.equal(rep.vat.reduce((t, v) => t + v.grossPence, 0), salesP); assert.equal(audits('z_report').length, 1); assert.equal(audits('x_report')[0].details.report.sales.totalPence, salesP)
  step('Z report: counted cash £1 over is shown; the card machine total matches the till; the day is closed; the full report is saved in the database for the retail app; both reports are logged')

  const backups = path.join(profile, 'backups'); for (let i = 0; i < 50 && !(fs.existsSync(backups) && fs.readdirSync(backups).length); i++) await win.waitForTimeout(100)
  assert.match(fs.readdirSync(backups)[0], /^till-\d{4}-\d{2}-\d{2}\.sqlite$/); assert.ok(fs.statSync(path.join(backups, fs.readdirSync(backups)[0])).size > 100000); step('after the Z report the till backs its file up by itself')
  await win.click('text=Past reports'); await win.click('.results >> text=Z number 1'); await win.waitForSelector('[data-testid=report]')
  assert.equal(await win.textContent('[data-testid=report]'), zText); await win.click('.report >> text=Back'); await win.click('.tender >> text=Close'); step('the closed day cannot be sold into; its Z report can be opened again, unchanged')
  await win.click('button:has-text("Start the day")'); await win.waitForSelector('.sell'); await waitingIs(0)
  assert.deepEqual([...server.rows.day_sessions.values()].map((d) => [d.z_number, !!d.closed_at, d.opening_float]), [[1, true, 50], [2, false, 0]]); step('a new day starts as Z number 2')

  // ----- discounts, split payment, parked sales, refund with no receipt (day 2, Amy the manager signed in) -----
  let jobCount = jobs().length
  await scan('5000112637922'); await scan('5000112637922'); await win.click('.actions >> text=Discount')
  await win.waitForSelector('text=This line: COLA 500ML'); await shot('discount'); await win.click('.approval .quick >> text="10%"'); await because('Reduced to clear')
  assert.equal(await total(), '£2.68'); assert.match((await lines())[0], /10% off, saves £0\.30/); assert.match(await win.textContent('[data-testid=saved]'), /saved £0\.30/); step('discount: 10% off one line, manager and reason, the basket shows the saving')
  await scan('333'); await win.keyboard.type('50'); await win.click('.actions >> text=Discount'); await win.click('.approval >> text=The whole sale'); await win.click('.approval >> text="50% off"'); await because('Staff discount')
  assert.equal(await total(), '£11.99'); step('discount: a typed 50% off the whole sale replaces it on every line')
  await win.click('.pay.by-cash'); await win.keyboard.type('500'); await win.click('text=Take £5.00 cash, rest later')
  assert.equal(await win.textContent('[data-testid=due]'), '£6.99'); assert.match(await win.textContent('[data-testid=parts]'), /£5\.00 cash of £11\.99/); await shot('split')
  await win.click('text=Undo part payments'); await win.waitForSelector('text=£5.00 in cash'); await win.click('text=Carry on taking payment')
  await win.click('.card-btn'); assert.equal(await win.textContent('[data-testid=card-amount]'), '£6.99'); await win.click('text=Yes, approved')
  await win.waitForSelector('text=Receipt printed.'); assert.equal(await win.textContent('[data-testid=split]'), 'Paid as £5.00 cash + £6.99 card'); await win.click('text=Next customer'); await saved(); await waitingIs(0)
  const splitSale = [...server.rows.sales.values()].find((x) => x.receipt_no === 'T2-000010'), splitPays = [...server.rows.payments.values()].filter((x) => x.sale_id === splitSale.id)
  assert.deepEqual([splitSale.total, splitSale.discount_total], [11.99, 11.99]); assert.deepEqual(splitPays.map((x) => [x.method, x.amount, x.tendered, x.change_given]), [['cash', 5, 5, 0], ['card', 6.99, null, null]])
  assert.deepEqual([...server.rows.sale_items.values()].filter((i) => i.sale_id === splitSale.id).map((i) => [i.quantity, i.unit_price, i.discount_amount, i.line_total]), [[2, 1.49, 1.49, 1.49], [1, 21, 10.5, 10.5]])
  const splitReceipt = jobs()[jobCount + 1].toString('latin1'); assert.ok(jobs()[jobCount].includes(KICK)); for (const part of ['Discount', '-\x9c1.49', 'You saved', '\x9c11.99', 'Cash', '\x9c5.00', 'Card', '\x9c6.99']) assert.ok(splitReceipt.includes(part), 'split receipt is missing: ' + part)
  assert.deepEqual(audits('discount').map((a) => [a.amount, a.reason, a.approved_by, a.details.scope]), [[0.3, 'Reduced to clear', 'staff-1', 'line'], [11.99, 'Staff discount', 'staff-1', 'sale']]); step('split payment: £5 cash then the rest on card; one sale, two payments, discounts on the receipt and in the log')

  await scan('5000112637922'); await win.click('.actions >> text="Park"'); await totalIs('£0.00'); assert.equal(await win.textContent('[data-testid=parked]'), 'Parked (1)')
  await win.click('.topbar >> text=Dashboard'); await win.click('[data-testid=dash-reports]'); await win.click('.reasons >> text=Z report')
  await win.waitForSelector('text=/1 parked sale is still waiting/'); await win.click('.tender >> text=Close'); step('park a sale: basket clears; the day cannot be closed while a sale is parked')
  await scan('12345678905'); await win.click('.pay.by-cash'); await win.click('.quick >> text=Exact'); await win.click('text=Next customer'); await saved()
  await win.click('[data-testid=parked]'); await shot('parked'); await win.click('.results >> text=COLA 500ML'); await totalIs('£1.49'); assert.equal(await win.textContent('[data-testid=parked]'), 'Parked')
  await win.click('.pay.by-cash'); await win.click('.quick >> text=Exact'); await win.click('text=Next customer'); await saved(); await waitingIs(0); assert.equal(server.rows.sales.size, 12); step('serve another customer, then bring the parked sale back and finish it')

  jobCount = jobs().length
  await scan('444'); await win.click('.topbar >> text=Dashboard'); await win.click('[data-testid=dash-loose-refund]'); await because('Faulty or damaged')
  await totalIs('£0.00'); assert.equal(await message(), 'Refunded £0.99 in cash with no receipt. Slip T2-R000003.'); await waitingIs(0)
  const loose = [...server.rows.refunds.values()].find((r) => r.receipt_no === 'T2-R000003')
  assert.deepEqual([loose.sale_id, loose.method, loose.total, loose.approved_by], [null, 'cash', 0.99, 'staff-1']); assert.deepEqual([...server.rows.refund_items.values()].filter((i) => i.refund_id === loose.id).map((i) => [i.sale_item_id, i.product_id, i.quantity]), [[null, 'a5', 1]])
  await jobsAre(jobCount + 2); assert.ok(jobs()[jobCount].includes(KICK) && jobs()[jobCount + 1].includes('No receipt')); assert.equal(server.rows.sales.size, 12); step('refund with no receipt: scan the item, manager and reason, cash back, slip says "No receipt", no sale is made')

  // ----- add a product at the till, correct it, reprint, gift receipt -----
  await scan('8888'); await win.waitForSelector('text=No product with barcode 8888'); await shot('unknown'); await win.click('text=Add it as a new product')
  await win.fill('[data-testid=product-name]', 'Lemonade 2L'); await win.fill('[data-testid=product-price]', '1.89'); await win.keyboard.type('5000112637922') // typing in the form must not reach the basket
  await win.fill('[data-testid=product-price]', '1.89'); await win.click('.quick >> text=20% (most things)'); await shot('new-product'); await win.click('text=Save and sell it')
  await totalIs('£1.89'); await scan('8888'); await totalIs('£3.78'); assert.match((await lines())[0], /^2 Lemonade 2L £1\.89 each · VAT 20%/)
  assert.deepEqual(server.productWrites[0], { method: 'POST', name: 'Lemonade 2L', retail_price: 1.89, vat_code: '20', barcode: '8888', org_id: org }); step('unknown barcode: add it as a product with name, price and VAT; it sells at once and scans from then on')
  await win.click('.topbar >> text=Dashboard'); await win.click('[data-testid=dash-fix]')
  assert.equal(await win.inputValue('[data-testid=product-name]'), 'Lemonade 2L'); assert.equal(await win.inputValue('[data-testid=product-price]'), '189')
  await win.fill('[data-testid=product-price]', '1.50'); await win.click('text=Save the changes'); await totalIs('£3.00')
  assert.deepEqual(server.productWrites[1], { method: 'PATCH', name: 'Lemonade 2L', retail_price: 1.5, vat_code: '20', till_name: null }); step('fix a product: the new price is saved for the shop and the basket line updates')
  await win.click('.pay.by-cash'); await win.click('.quick >> text=Exact'); await win.waitForSelector('text=Receipt printed.'); jobCount = jobs().length
  await win.click('.done >> text=Gift receipt'); await win.waitForSelector('text=Gift receipt printed.'); await win.click('text=Next customer'); await saved()

  // ----- v0.20.3: the name is looked up, the price box is in pence, and a product added on a phone scans at once -----
  await scan('50123456'); await win.waitForSelector('.approval >> text=No product with barcode 50123456'); await win.click('text=Add it as a new product')
  await win.waitForSelector('[data-testid=name-lookup] >> text=Name found in UPCitemdb'); assert.equal(await win.inputValue('[data-testid=product-name]'), 'Fizzy Orange 330ml')
  await win.fill('[data-testid=product-price]', '175'); assert.equal(await win.textContent('[data-testid=price-says]'), 'The till will charge £1.75.')
  await win.fill('[data-testid=product-price]', '1.75'); assert.equal(await win.textContent('[data-testid=price-says]'), 'The till will charge £1.75.'); await shot('new-product-found')
  await win.fill('[data-testid=product-price]', '17500'); assert.match(await win.textContent('[data-testid=price-says]'), /£175\.00\. That is a lot for one item: check it\./)
  await win.click('.approval >> text=Cancel'); await win.waitForSelector('.approval', { state: 'detached' }); step('new product: the name is found from the barcode, and the price box takes pence like the keypad (175 is £1.75)')
  const asksBefore = server.barcodeAsks ?? 0
  products.push({ id: 'zz-phone-1', name: 'Red Bull 250ml', till_name: null, barcode: '90493317', retail_price: 1.75, vat_rate: 0.2 }) // added in Retail Aid a moment ago: not in this till's copy
  await scan('90493317'); await totalIs('£1.75'); assert.equal(await win.locator('.approval').count(), 0); assert.equal((server.barcodeAsks ?? 0) - asksBefore, 1)
  await scan('90493317'); await totalIs('£3.50'); assert.equal((server.barcodeAsks ?? 0) - asksBefore, 1, 'the second scan is answered from the till\'s own copy'); await shot('phone-product')
  await win.click('text=Void sale'); await because('Scanned by mistake'); step('a product added on a phone a moment ago scans straight away: the till asks the shop\'s records for that one barcode, then keeps it')
  const gift = jobs()[jobCount].toString('latin1'); assert.ok(gift.includes('GIFT RECEIPT') && gift.includes('Lemonade 2L') && gift.includes('x 2') && !gift.includes('\x9c')); step('gift receipt straight after a sale: items, no prices')
  await win.click('.topbar >> text=Dashboard'); await win.click('[data-testid=dash-receipts]'); await win.click('.results >> text=T2-000013')
  assert.ok((await win.textContent('[data-testid=receipt-text]')).includes('Lemonade 2L')); await shot('receipts')
  await win.click('text=Print a copy'); await win.waitForSelector('text=Copy printed.'); assert.ok(jobs()[jobCount + 1].includes('** COPY **') && jobs()[jobCount + 1].includes('Lemonade 2L'))
  await win.click('text=Back to the list'); await win.fill('[data-testid=receipt-number]', '1'); await win.click('.tender button:has-text("Find")')
  await win.waitForSelector('text=Receipt T2-000001'); await win.click('text=Print a gift receipt (no prices)'); await win.waitForSelector('text=Gift receipt printed.')
  await win.click('text=Back to the list'); await win.click('.tender >> text=Close'); await waitingIs(0); step('Receipts page: find any past receipt on this till, print a copy or a gift receipt')

  // ----- multi-buy offers -----
  await openSetup()
  await win.fill('[data-testid=offer-price]', '2.50')
  for (const name of ['Filler product 100', 'Filler product 200']) { await win.fill('[data-testid=offer-search]', name); await win.locator(`.results button:has-text("${name}")`).first().click() }
  assert.equal(await win.textContent('[data-testid=offer-summary]'), 'Any 3 from these 2 products for £2.50, instead of up to £3.00.'); await shot('offers')
  await win.click('text=Add this offer'); await win.waitForSelector('text=/Offer added: 3 for £2.50/')
  assert.deepEqual(server.offers.map((o) => [o.name, o.quantity, o.price, o.org_id, o.offer_products.map((x) => x.product_id)]), [['3 for £2.50', 3, 2.5, org, ['f00100', 'f00200']]]); step('Setup: add a mix-and-match offer, any 3 of two products for £2.50')
  await win.click('text=Back to till')
  await scan('9000000000100'); await scan('9000000000100'); await totalIs('£2.00'); await scan('9000000000200'); await totalIs('£2.50')
  assert.match((await lines()).join(' | '), /3 for £2\.50, saves £0\.3\d/); assert.match(await win.textContent('[data-testid=saved]'), /saved £0\.50/); await shot('offer-basket')
  await scan('9000000000200'); await totalIs('£3.50'); step('offer at the till: the third item triggers it across two products; a fourth is full price')
  jobCount = jobs().length
  await win.click('.pay.by-cash'); await win.click('.quick >> text=Exact'); await win.waitForSelector('text=Receipt printed.'); await win.click('text=Next customer'); await saved(); await waitingIs(0)
  const offerSale = [...server.rows.sales.values()].find((x) => x.receipt_no === 'T2-000014')
  assert.deepEqual([offerSale.total, offerSale.discount_total], [3.5, 0.5]); assert.equal([...server.rows.sale_items.values()].filter((i) => i.sale_id === offerSale.id).reduce((t, i) => t + Math.round(i.line_total * 100), 0), 350)
  assert.ok(jobs()[jobCount + 1].toString('latin1').includes('Offer 3 for \x9c2.50') && jobs()[jobCount + 1].toString('latin1').includes('You saved')); step('the offer is on the receipt and in the sale sent to the database')
  await openSetup(); await win.click('.staff >> text=Remove >> nth=-1'); await win.waitForSelector('text=3 for £2.50 removed.'); assert.equal(server.offers.length, 0)
  await win.click('text=Back to till'); await scan('9000000000100'); await scan('9000000000100'); await scan('9000000000100'); await totalIs('£3.00')
  await win.click('text=Void sale'); await because('Scanned by mistake'); step('remove the offer in Setup: the till stops applying it')

  // ----- the shop's own product buttons -----
  assert.deepEqual(await win.locator('.tabs .tab').allInnerTexts(), ['No barcode', 'Most sold', 'Search'])
  await openSetup()
  const addButton = async (name, tab, swatch) => {
    await win.fill('[data-testid=button-search]', name); await win.locator(`.results button:has-text("${name}")`).first().click()
    await win.fill('[data-testid=button-tab]', tab); if (swatch) await win.click(`.swatches button >> nth=${swatch}`)
    await win.click('text=Add this button'); await win.waitForSelector(`text=${name} added to ${tab}.`)
  }
  await addButton('Bread roll', 'Bakery'); await addButton('Daily Mirror', 'Papers', 1); await addButton('Mystery Tin', 'Bakery', 2)
  assert.deepEqual(server.buttons.map((b) => [b.product_id, b.tab, b.colour, b.position, b.org_id]), [['a6', 'Bakery', '#fef3c7', 1, org], ['a7', 'Papers', '#e0f2fe', 2, org], ['a5', 'Bakery', '#dcfce7', 3, org]])
  await win.click('.staff li:has-text("Mystery Tin") >> text=Move earlier'); await win.waitForSelector('text=Mystery Tin moved earlier.'); await shot('buttons-setup')
  step('Setup: three product buttons on two tabs, with colours; one moved earlier')
  await win.click('text=Back to till')
  assert.deepEqual(await win.locator('.tabs .tab').allInnerTexts(), ['Bakery', 'Papers', 'Most sold', 'Search'])
  await win.waitForFunction(() => [...document.querySelectorAll('.tile span')].map((e) => e.textContent).join('|') === 'Mystery Tin|Bread roll', null, { timeout: 5000 })
  assert.deepEqual(await win.locator('.tile span').allInnerTexts(), ['Mystery Tin', 'Bread roll']) // and the till is never shown the old order: Setup waits for the fresh buttons
  await win.click('.tabs >> text=Papers'); assert.deepEqual(await win.locator('.tile span').allInnerTexts(), ['Daily Mirror'])
  await win.click('.tile >> text=Daily Mirror'); await totalIs('£1.30'); await win.click('.tabs >> text=Bakery'); await win.click('.tile >> text=Bread roll'); await totalIs('£1.75'); await shot('buttons-till')
  await win.click('text=Void sale'); await because('Scanned by mistake'); step('the till shows the shop\'s own tabs and buttons in order; one tap sells')

  // ----- age checks -----
  await scan('555'); await totalIs('£16.99'); await win.click('text=Void sale'); await because('Scanned by mistake') // not marked yet: no question
  await openSetup(); await win.fill('[data-testid=age-search]', 'vodka')
  assert.equal(await win.textContent('[data-testid=age-found]'), '2 found: 0 already 18+, 2 not.'); await win.click('text=Mark these 2 as 18+'); await win.waitForSelector('text=2 marked as 18+.')
  assert.deepEqual(products.filter((x) => x.min_age).map((x) => [x.id, x.min_age]), [['a8', 18], ['a9', 18]]); await win.waitForSelector('text=2 found: 2 already 18+, 0 not.'); await shot('age-setup')
  step('Setup: search "vodka" and mark everything found as 18+ in one go')
  await win.click('text=Back to till')
  await scan('555'); await win.waitForSelector('text=Age check'); assert.equal(await win.textContent('[data-testid=age]'), '18+'); await shot('age-check')
  await scan('5000112637922'); await win.keyboard.press('Enter'); await win.waitForTimeout(200); assert.equal(await total(), '£0.00') // a scan or Enter cannot pass it
  await win.click('text=No proof of age: do not sell'); await win.waitForFunction(() => document.querySelector('.message')?.textContent.includes('Not sold: Smirnoff Vodka 70cl'))
  assert.equal(await total(), '£0.00'); for (let i = 0; i < 50 && audits('age_refused').length === 0; i++) await win.waitForTimeout(200)
  assert.deepEqual(audits('age_refused').map((a) => [a.details.name, a.details.min_age, a.staff_id]), [['Smirnoff Vodka 70cl', 18, 'staff-1']]); step('age check: refused, nothing is sold and the refusal is logged')
  await scan('555'); await win.click('text=Old enough: sell it'); await totalIs('£16.99'); await scan('556'); await totalIs('£26.98'); assert.equal(await win.locator('text=Age check').count(), 0); step('age check passed once: a second age-restricted item in the same sale is not asked about')
  await win.click('text=Void sale'); await because('Scanned by mistake'); await scan('556'); await win.waitForSelector('text=Age check'); await win.click('text=Old enough: sell it'); await totalIs('£9.99')
  await win.click('text=Void sale'); await because('Scanned by mistake'); step('the next sale asks again')

  // ----- v0.14.0: pack barcodes -----
  await scan('5000112637939'); await win.waitForSelector('text=No product with barcode 5000112637939'); await win.click('text=It is a pack of a product I already sell')
  await win.fill('[data-testid=pack-search]', 'cola'); await win.click('.results >> text=COLA 500ML'); await win.fill('[data-testid=pack-qty]', '6')
  await win.waitForSelector('text=/6 x £1\.49 = £8\.94/'); await shot('pack-form'); await win.click('text=Save and sell it'); await totalIs('£8.94')
  assert.deepEqual(server.packs.map((k) => [k.barcode, k.product_id, k.quantity, k.org_id]), [['5000112637939', 'a1', 6, org]]); assert.match((await lines())[0], /^6 COLA 500ML/)
  await scan('5000112637939'); await totalIs('£17.88'); assert.equal((await lines()).length, 1); assert.equal(await message(), 'Pack of 6: COLA 500ML.'); step('pack barcode: saved at the till, sells 6 singles; a second scan makes 12 on one line')
  await win.click('text=Void sale'); await because('Scanned by mistake')

  // ----- v0.14.0: scale labels, and the Setup cards -----
  const ean = (first12) => { let sum = 0; for (let i = 0; i < 12; i++) sum += Number(first12[i]) * (i % 2 === 0 ? 1 : 3); return first12 + String((10 - (sum % 10)) % 10) }
  const ham345 = ean('021234500345'), ham1200 = ean('021234501200')
  await scan(ham345); await win.waitForSelector(`text=No product with barcode ${ham345}`); await win.click('.approval >> text=Cancel'); step('scale labels off: a label is just an unknown barcode')
  await openSetup(); await win.waitForSelector('.staff >> text=6 x COLA 500ML'); step('Setup lists the pack barcode')
  await win.click('text=Price in the last 4 digits (most UK scales)'); await win.fill('[data-testid=scale-sample]', ham345)
  assert.match(await win.textContent('[data-testid=scale-note]'), /reads this as £3\.45, item 0212345\. No product has this item number yet/); await shot('scale-setup')
  assert.match(await win.textContent('[data-testid=update-note]'), /Version 0\.15\.0 is ready/); await win.click('button:text-is("Update now")'); await win.waitForSelector('text=Yes, close the till and update'); await shot('update-setup'); await win.click('text=Not now'); step('Setup: scale labels switched on and checked; a downloaded update is offered')
  await win.click('text=Back to till')
  await scan(ham345); await win.waitForSelector('text=No product yet for scale label 0212345'); await shot('scale-unknown'); await win.click('text=Add it as a new product')
  assert.equal(await win.inputValue('[data-testid=product-price]'), '345'); await win.fill('[data-testid=product-name]', 'Deli ham'); await win.click('.quick >> text=0% (most food)'); await win.click('text=Save and sell it'); await totalIs('£3.45')
  assert.equal(server.productWrites[server.productWrites.length - 1].barcode, '0212345')
  await scan(ham1200); await totalIs('£15.45'); await scan(ham345.slice(1)); await totalIs('£18.90'); assert.deepEqual((await lines()).map((l) => l.slice(0, 10)), ['2 Deli ham', '1 Deli ham']); step('scale labels: product added once from a label; every label then sells at its own price, even when the scanner drops the leading 0')
  await win.click('text=Void sale'); await because('Scanned by mistake')

  // ----- v0.14.0: paid out, cash lift, cashback -----
  await win.click('.topbar >> text=Dashboard'); await win.click('button:has-text("Paid out")'); assert.match(await message(), /Type the amount in pence on the keypad first/); step('paid out with no amount typed: asks for the amount')
  let moveJobs = jobs().length
  await win.keyboard.type('1500'); await win.click('.topbar >> text=Dashboard'); await shot('menu-cash'); await win.click('button:has-text("Paid out: £15.00")'); await because('Window cleaner')
  await win.waitForFunction(() => document.querySelector('.message')?.textContent.includes('Paid out: £15.00. This has been logged.'))
  for (let i = 0; i < 50 && jobs().length < moveJobs + 2; i++) await win.waitForTimeout(100)
  assert.deepEqual([...jobs()[moveJobs]], [0x1b, 0x40, ...KICK]); assert.ok(jobs()[moveJobs + 1].includes('PAID OUT') && jobs()[moveJobs + 1].includes('For: Window cleaner'))
  await win.keyboard.type('2000'); await win.click('.topbar >> text=Dashboard'); await win.click('button:has-text("Cash lift: £20.00")'); await because('To the safe')
  await win.waitForFunction(() => document.querySelector('.message')?.textContent.includes('Lifted to the safe: £20.00'))
  await waitingIs(0); assert.deepEqual([audits('paid_out'), audits('cash_lift')].map((a) => [a.length, a[0].amount, a[0].reason, a[0].approved_by]), [[1, 15, 'Window cleaner', 'staff-1'], [1, 20, 'To the safe', 'staff-1']]); step('paid out and cash lift: manager, reason, drawer opens, slip prints, logged')

  await scan('5000112637922'); await win.keyboard.type('1000'); await win.click('.topbar >> text=Dashboard'); await win.click('button:has-text("Cashback: £10.00")')
  assert.match(await win.textContent('[data-testid=cashback]'), /cashback £10\.00.*Card takes £11\.49/); await shot('cashback')
  await win.click('.pay.by-cash'); assert.match(await message(), /This sale has cashback, so it is paid by card/)
  await win.click('.pay.by-card'); assert.equal(await win.textContent('[data-testid=card-amount]'), '£11.49'); await shot('cashback-card')
  await win.click('text=No, declined or cancelled'); assert.match(await message(), /Card not taken, so nothing was saved/); assert.equal(await total(), '£1.49')
  moveJobs = jobs().length
  await win.click('.pay.by-card'); await win.click('text=Yes, approved'); assert.equal(await win.textContent('[data-testid=cashback-give]'), 'Give £10.00 cashback from the drawer'); await shot('cashback-done')
  await win.click('text=Next customer'); await saved(); assert.match(await message(), /plus £10\.00 cashback\. Receipt T2-000015/); await waitingIs(0)
  const cbSale = [...server.rows.sales.values()].find((x) => x.receipt_no === 'T2-000015'), cbText = jobs()[moveJobs + 1].toString('latin1')
  assert.deepEqual([...server.rows.payments.values()].filter((x) => x.sale_id === cbSale.id).map((x) => [x.method, x.amount]), [['card', 1.49]]); assert.equal(cbSale.total, 1.49); assert.equal(cbSale.cashbackPence, undefined)
  assert.deepEqual(audits('cashback').map((a) => [a.sale_id, a.amount, a.approved_by, a.details.receipt_no]), [[cbSale.id, 10, 'staff-1', 'T2-000015']]); assert.ok(jobs()[moveJobs].includes(KICK) && cbText.includes('Cashback') && cbText.includes('Taken on card') && cbText.includes('\x9c11.49'))
  await win.waitForSelector('[data-testid=cashback]', { state: 'detached' }); step('cashback: card takes sale + cashback, cash refused, drawer opens, receipt shows it, the sale itself is unchanged, logged')

  await win.click('.topbar >> text=Dashboard'); await win.click('[data-testid=dash-reports]'); await win.click('text=X report')
  const xCash = await win.textContent('[data-testid=report]'); await shot('x-report-cash')
  assert.ok(/Paid out \(1\)\s+-£15\.00/.test(xCash) && /Lifted to the safe \(1\)\s+-£20\.00/.test(xCash) && /Cashback given \(1\)\s+-£10\.00/.test(xCash), xCash)
  await win.click('.report >> text=Back'); await win.click('.tender >> text=Close'); step('X report: paid out, lift and cashback are taken off what should be in the drawer')
  await win.click('.topbar >> text=Dashboard'); await win.click('[data-testid=dash-reports]'); await win.click('text=Z report'); await win.click('text=Skip the cash count')
  await win.waitForSelector('[data-testid=card-check-needed]'); assert.equal(await win.locator('text=Skip the card check').count(), 0); await shot('z-cashback-day')
  await win.click('.approval >> text=Cancel'); await win.click('.tender >> text=Close'); step('on a day with cashback the card machine total cannot be skipped at the Z report')

  // ----- v0.20.1: a scan or a key can never be money, and can never press a button -----
  const salesBefore = server.rows.sales.size
  await scan('5000112637922'); await win.click('.pay.by-cash'); await scan('0012345678905')
  await win.waitForSelector('.tender [role=alert] >> text=/That was a scan, so it was ignored here/'); assert.equal((await win.textContent('[data-testid=change-line]')).trim(), ''); assert.equal(await win.locator('[data-testid=change]').count(), 0)
  await win.waitForTimeout(300); assert.equal(server.rows.sales.size, salesBefore); step('a barcode scanned on the cash payment page is not cash and does not complete the sale')
  await win.keyboard.type('99999', { delay: 45 }); await win.keyboard.press('Enter'); await win.waitForSelector('.tender [role=alert] >> text=/is far more than the £1.49 to pay/'); assert.equal(await win.locator('[data-testid=change]').count(), 0); await win.click('.tender .keys >> text="C"'); step('cash given that is hundreds of pounds over the total is questioned, not accepted')
  await win.click('.quick >> text=Exact'); await win.waitForSelector('[data-testid=change]'); await scan('0012345678905'); await totalIs('£1.20'); // (the "Sale saved" message is replaced at once by the new item, as on any scan) assert.match((await lines())[0], /^1 White Bread 800g/)
  await win.click('text=Void sale'); await because('Scanned by mistake'); await waitingIs(0); assert.equal(server.rows.sales.size, salesBefore + 1); step('a barcode scanned while the change page is showing becomes the first item of the next sale, not a lost scan')
  await scan('5000112637922'); await win.click('.actions >> text=+ 1'); await totalIs('£2.98'); await win.waitForFunction(() => document.activeElement === document.body, null, { timeout: 3000 })
  await win.evaluate(() => [...document.querySelectorAll('.actions button')].find((b) => b.textContent === '+ 1').focus())
  await win.keyboard.press('Enter'); await win.keyboard.press('Space'); await win.keyboard.press('Tab'); await win.waitForTimeout(150); assert.equal(await total(), '£2.98'); assert.equal(await win.evaluate(() => document.activeElement?.textContent), '+ 1')
  step('a tapped button gives up the focus at once; and even with the focus forced onto a button, Enter, Space and Tab do not press it or move on')
  await scan('7777'); await win.waitForSelector('text=No product with barcode 7777'); await win.evaluate(() => [...document.querySelectorAll('.actions button')].find((b) => b.textContent === '+ 1').focus())
  await scan('7777'); await win.keyboard.press('Space'); await win.waitForTimeout(150); assert.equal(await total(), '£2.98'); await win.click('.approval button:has-text("Cancel")'); await win.waitForSelector('.approval', { state: 'detached' }); await win.waitForTimeout(150)
  await win.click('text=Void sale'); await because('Scanned by mistake'); step('with a pop-up open, a second scan changes nothing behind it')
  await win.keyboard.type('654321'); await win.waitForTimeout(350); await totalIs('£2.00'); await win.click('text=Void sale'); await because('Scanned by mistake'); step('a 6-digit barcode from a scanner that sends no Enter is added straight away, not one scan late')
  const overridesBefore = audits('price_override').length
  await scan('5000112637922'); await win.keyboard.type('99'); await win.click('.actions >> text=Price'); await win.waitForSelector('text=Allowed by Amy'); await because('Damaged packaging'); await totalIs('£0.99')
  await win.click('.actions >> text=+ 1'); await totalIs('£1.98'); await win.click('.actions >> text=− 1'); await because('Customer changed their mind'); await totalIs('£0.99'); await waitingIs(0)
  const raised = audits('price_override').slice(overridesBefore); assert.deepEqual(raised.map((a) => [a.reason, a.details.quantity_to ?? null, a.approved_by]), [['Damaged packaging', null, 'staff-1'], ['Quantity raised on a reduced line', 2, 'staff-1']])
  await win.click('text=Void sale'); await because('Scanned by mistake'); step('selling more of a line at a manager-approved price needs the manager again and its own log entry; selling fewer does not')

  // ----- v0.20.0: the scanner on a real one's terms (Tab endings, the search box, letters, extra characters) -----
  const scanTab = async (code) => { await win.keyboard.type(code); await win.keyboard.press('Tab') }
  await scanTab('5000112637922'); await totalIs('£1.49'); await scanTab('5000112637922'); await totalIs('£2.98')
  assert.equal(await win.evaluate(() => document.activeElement === document.body || document.activeElement === null), true); step('a scan ending in Tab adds the item, and the Tab does not move the focus')
  await win.click('.tabs >> text=Search'); await win.fill('.search-box', 'bread'); await win.focus('.search-box')
  await scan('0012345678905'); await totalIs('£4.18'); assert.equal(await win.inputValue('.search-box'), 'bread'); assert.equal((await win.textContent('[data-testid=entry]')).trim(), '')
  await scanTab('5000112637922'); await totalIs('£5.67'); assert.equal(await win.inputValue('.search-box'), 'bread'); assert.equal(await win.evaluate(() => document.activeElement?.className), 'search-box')
  step('a scan while the search box has the focus goes in the basket, not in the search box')
  await win.keyboard.type('7'); await win.waitForTimeout(120); await win.keyboard.type('7'); assert.equal(await win.inputValue('.search-box'), 'bread77'); step('typing in the search box by hand still types')
  await win.click('.tabs >> text=Bakery'); await win.click('text=Void sale'); await because('Scanned by mistake')
  await scan(']E05000112637922'); await totalIs('£1.49'); step('a scanner that sends a symbology id (]E0) first still finds the product')
  await scan('SHELF-0042-A'); await win.waitForSelector('text=No product with barcode SHELF-0042-A'); await win.click('.approval button:has-text("Cancel")'); await win.waitForSelector('.approval', { state: 'detached' }); await win.waitForTimeout(150); step('a shelf label with letters and dashes is read whole')
  await win.keyboard.type('5000112637922'); await win.waitForTimeout(250); await totalIs('£2.98'); assert.equal((await win.textContent('[data-testid=entry]')).trim(), ''); step('a scanner that sends no Enter at all: the scan is taken after a short pause')
  await win.click('text=Void sale'); await because('Scanned by mistake')
  await openSetup(); await win.click('[data-testid=scan-start]'); await scan('5000112637922'); await win.waitForSelector('[data-testid=scan-verdict]')
  assert.equal(await win.textContent('[data-testid=scan-raw]'), '5000112637922'); assert.equal(await win.textContent('[data-testid=scan-verdict]'), 'Good.'); assert.match(await win.textContent('[data-testid=scan-result]'), /ended with: Enter.*knows this as: COLA 500ML/)
  await win.click('[data-testid=scan-start]'); await win.keyboard.type('~5000112637922'); await win.keyboard.press('Tab'); await win.waitForSelector('[data-testid=scan-verdict]'); assert.match(await win.textContent('[data-testid=scan-verdict]'), /characters the till does not expect/)
  await win.fill('[data-testid=scan-prefix]', '~'); await win.click('[data-testid=scan-start]'); await win.keyboard.type('~5000112637922'); await win.keyboard.press('Tab'); await win.waitForSelector('[data-testid=scan-verdict]')
  assert.equal(await win.textContent('[data-testid=scan-verdict]'), 'Good. Your scanner ends with Tab, which the till accepts. The till removed the extra characters and reads it as 5000112637922.'); await shot('scanner-check')
  await win.click('[data-testid=scan-start]'); await win.keyboard.type('5000112637922', { delay: 60 }); await win.keyboard.press('Enter'); await win.waitForSelector('[data-testid=scan-verdict]'); assert.match(await win.textContent('[data-testid=scan-verdict]'), /as slowly as typing/)
  step('Setup: the Scanner check shows what arrived, how it ended and how fast, and says what to change')
  await win.click('text=Back to till'); await scan('~5000112637922'); await totalIs('£1.49'); await win.click('text=Void sale'); await because('Scanned by mistake'); step('the extra character set in Setup is removed from every scan at the till')
  await openSetup(); await win.fill('[data-testid=scan-prefix]', ''); await win.click('text=Back to till')

  // ----- v0.20.0: "Check this till's equipment" -----
  await openSetup(); assert.match(await win.textContent('[data-testid=check-status]'), /Not checked yet/)
  await win.click('[data-testid=check-start]'); await win.waitForSelector('text=Step 1 of 6'); let checkJobs = jobs().length
  await win.click('text=Print the test receipt'); await win.waitForSelector('[data-testid=check-note] >> text=Sent to the printer.'); await jobsAre(checkJobs + 1); assert.ok(jobs()[checkJobs].includes('Printer test')); await shot('check-printer')
  await win.click('[data-testid=check-no]'); await win.waitForSelector('[data-testid=check-help] >> text=/choose the next character set/'); await shot('check-help'); await win.click('[data-testid=check-retry]'); await jobsAre(checkJobs + 2)
  await win.click('[data-testid=check-yes]'); await win.waitForSelector('text=Step 2 of 6')
  await win.click('text=Open the drawer'); await jobsAre(checkJobs + 3); assert.deepEqual([...jobs()[checkJobs + 2]], [0x1b, 0x40, ...KICK])
  await win.click('[data-testid=check-no]'); await win.click('[data-testid=check-give-up]'); await win.waitForSelector('text=Step 3 of 6')
  await win.click('[data-testid=check-scan]'); await scan('5000112637922'); await win.waitForSelector('[data-testid=scan-verdict] >> text=Good.'); await shot('check-scanner'); await win.click('[data-testid=check-yes]'); await win.waitForSelector('text=Step 4 of 6')
  await win.waitForSelector('text=No customer display is set up on this till.'); await win.click('[data-testid=check-none]'); await win.waitForSelector('text=Step 5 of 6')
  await win.waitForSelector('text=/Only then press/'); await shot('check-card'); await win.click('[data-testid=check-yes]'); await win.waitForSelector('text=Step 6 of 6')
  assert.equal(await win.textContent('[data-testid=check-link]'), 'Online'); await win.click('[data-testid=check-yes]')
  await win.waitForFunction(() => document.querySelector('[data-testid=check-report]')?.textContent.includes('TILL EQUIPMENT REPORT'))
  const reportText = await win.textContent('[data-testid=check-report]'); await shot('check-report')
  for (const part of ['Corner Shop Ltd - Till 2', `Till version: ${require(path.join(dir, 'package.json')).version}`, 'Receipt printer: Worked', 'Cash drawer: DID NOT WORK', 'Barcode scanner: Worked (', 'Customer display: Not fitted on this till', 'Card machine routine: Worked', 'Internet: Worked', 'Printer: network, 192.168.1.50 port 9100', 'Cash drawer: on the printer, pin 2, 50 ms pulse', 'Last print job took: ', 'Internet: Online. Waiting to send: 0.']) assert.ok(reportText.includes(part), 'equipment report is missing: ' + part + '\n' + reportText)
  assert.ok(!/123456|567890|\u00a3\d/.test(reportText)); assert.match(await win.textContent('[data-testid=check-summary]'), /Some things did not work/)
  checkJobs = jobs().length; await win.click('[data-testid=check-print]'); await win.waitForSelector('text=Report printed.'); assert.ok(jobs()[checkJobs].includes('TILL EQUIPMENT REPORT'))
  await win.click('[data-testid=check-save]'); await win.waitForSelector('[data-testid=check-saved] >> text=/Saved on the Desktop: Till equipment report/')
  const savedReport = fs.readFileSync(path.join(desktop, fs.readdirSync(desktop)[0]), 'utf8'); assert.ok(savedReport.includes('Cash drawer: DID NOT WORK') && savedReport.includes('\r\n'))
  await win.click('[data-testid=check-close]'); await win.waitForSelector('[data-testid=check]', { state: 'detached' }); assert.match(await win.textContent('[data-testid=check-status]'), /Checked on .*Not working: cash drawer\./)
  step('equipment check: one step per screen, "No" shows what to try and lets them retry; the report lists every answer and setting, prints, and saves to the Desktop')
  await win.click('text=Back to till')

  // ----- v0.20.0: VAT honesty -----
  await scan('444'); await win.click('.pay.by-cash'); await win.click('.quick >> text=Exact'); await win.waitForSelector('text=Receipt printed.'); await win.click('text=Next customer'); await saved(); await waitingIs(0)
  const tinSale = [...server.rows.sales.values()].sort((a, b) => b.receipt_seq - a.receipt_seq)[0]; assert.equal(tinSale.noVat, undefined); assert.equal(tinSale.vat_total, 0)
  await win.click('.topbar >> text=Dashboard'); await win.waitForSelector('[data-testid=dash-novat]'); assert.match(await win.textContent('[data-testid=dash-novat]'), /Sold today with no VAT rate5sold at 0% VAT \(£4\.49\)/); await shot('dash-novat')
  await win.click('[data-testid=dash-reports]'); await win.click('.reasons >> text=X report'); await win.waitForSelector('[data-testid=report]'); assert.match(await win.textContent('[data-testid=report]'), /Items with no VAT rate: 5\s+\(£4\.49\)/)
  await win.click('.report >> text=Back'); await win.click('.tender >> text=Close'); step('a VAT-registered shop: the Dashboard and the X report count what was sold with no VAT rate (still sold at 0%, and not sent as anything else)')
  await openSetup(); await win.waitForSelector('[data-testid=novat-list] >> text=Mystery Tin'); assert.deepEqual((await win.locator('[data-testid=novat-list] .name').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ')), ['Filler product 100 2 sold today', 'Filler product 200 2 sold today', 'Mystery Tin 1 sold today']); await shot('novat-setup')
  await win.click('[data-testid=novat-list] li:has-text("Mystery Tin") >> text="20%"'); await win.waitForSelector('[data-testid=novat-note] >> text=/Mystery Tin is now 20% VAT/')
  assert.deepEqual(server.productWrites[server.productWrites.length - 1], { method: 'PATCH', vat_code: '20' }); await win.waitForSelector('[data-testid=novat-list] >> text=Mystery Tin', { state: 'detached' }); assert.equal(await win.locator('[data-testid=novat-list] li').count(), 2)
  await win.click('text=Back to till'); await scan('444'); await totalIs('£0.99'); assert.match((await lines())[0], /Mystery Tin £0\.99 each · VAT 20%/); await win.click('text=Void sale'); await because('Scanned by mistake')
  step('Setup lists them, most sold first; one tap sets the rate (and only the rate) for the whole shop, and the next scan uses it')

  // ----- v0.20.0: backup -----
  await openSetup(); await win.waitForSelector('[data-testid=backup-last]'); assert.match(await win.textContent('[data-testid=backup-copy]'), /No second copy/)
  await win.click('[data-testid=backup-now]'); await win.waitForSelector('[data-testid=backup-note] >> text=Backed up.'); assert.equal((await win.evaluate(() => window.till.backup.status())).background, true, 'the backup was made in the background, not on the till\'s own thread'); assert.deepEqual(fs.readdirSync(backups).filter((f) => f.endsWith('.part')), [])
  await win.click('[data-testid=backup-also]'); await win.waitForSelector('[data-testid=backup-note] >> text=Second copy made.'); assert.match(await win.textContent('[data-testid=backup-copy]'), /Also copied to: .*usb/)
  assert.deepEqual(fs.readdirSync(path.join(desktop, 'usb')), fs.readdirSync(backups)); await shot('backup'); step('Setup: Back up now, and a second copy to a chosen folder (a USB stick or OneDrive)')
  await win.click('text=Back to till')

  // ----- v0.20.0: auto-lock -----
  await openSetup(); await win.selectOption('[data-testid=auto-lock]', 'after_sale'); await win.click('text=Back to till')
  await scan('5000112637922'); await win.click('.pay.by-cash'); await win.click('.quick >> text=Exact'); await win.click('text=Next customer'); await win.waitForSelector('text=Who is using the till?')
  await win.click('.tiles >> text=Amy'); await pin('123456'); await win.waitForSelector('.sell'); assert.match(await message(), /Ready for the next customer/); step('auto-lock after every sale: Next customer goes back to "Who is using the till?"')
  await openSetup(); await win.selectOption('[data-testid=auto-lock]', 'off'); await win.click('text=Back to till'); await waitingIs(0)

  // ----- v0.20.0: the customer display on a second screen -----
  await openSetup(); await win.waitForSelector('[data-testid=display-kind]')
  const [cust] = await Promise.all([app.waitForEvent('window'), win.selectOption('[data-testid=display-kind]', 'screen')])
  await cust.waitForSelector('[data-testid=c-idle]'); assert.match(await cust.textContent('body'), /Corner Shop Ltd.*Welcome/)
  await win.waitForSelector('text=/Test screen.*chosen for customers/s'); await shot('display-setup')
  const [ident] = await Promise.all([app.waitForEvent('window'), win.click('[data-testid=display-show-990001]')])
  await ident.waitForSelector('[data-testid=c-identify]'); assert.match(await ident.textContent('body'), /This is the customer screen/); step('Setup: the customer screen opens on the chosen display and says Welcome; "Show" puts a label on a screen so the right one is picked by looking')
  await win.click('text=Back to till')
  await scan('5000112637922'); await scan('5000112637922'); await scan('0012345678905')
  await cust.waitForFunction(() => document.querySelector('[data-testid=c-total]')?.textContent === '£4.18'); assert.match(await cust.textContent('.c-lines'), /2COLA 500ML£2\.98.*1White Bread 800g£1\.20/)
  if (shots) await cust.screenshot({ path: path.join(shots, 'customer-item.png') })
  await win.click('.line >> text=White Bread'); await win.click('text=Void line'); await because('Scanned by mistake'); await cust.waitForFunction(() => document.querySelector('[data-testid=c-total]')?.textContent === '£2.98'); assert.ok(!(await cust.textContent('.c-lines')).includes('White Bread'))
  await win.click('.topbar >> text=Dashboard'); await win.waitForSelector('[data-testid=dash-figures]'); assert.equal(await cust.textContent('[data-testid=c-total]'), '£2.98'); assert.ok(!/Sales today|drawer|Amy/i.test(await cust.textContent('body'))); await win.click('[data-testid=dash-close]')
  await win.click('.pay.by-cash'); await cust.waitForSelector('text=To pay'); await win.keyboard.type('500'); await cust.waitForFunction(() => document.querySelector('[data-testid=c-given]')?.textContent === '£5.00')
  await win.keyboard.press('Enter'); await cust.waitForFunction(() => document.querySelector('[data-testid=c-change]')?.textContent === '£2.02'); await cust.waitForSelector('text=Paid, thank you'); assert.equal(await cust.textContent('[data-testid=c-total]'), '£2.98')
  if (shots) await cust.screenshot({ path: path.join(shots, 'customer-change.png') })
  await win.click('text=Next customer'); await saved(); await cust.waitForSelector('[data-testid=c-thanks]')
  await scan('5000112637922'); await cust.waitForFunction(() => document.querySelector('[data-testid=c-total]')?.textContent === '£1.49'); await win.click('text=Void sale'); await because('Scanned by mistake'); await cust.waitForSelector('[data-testid=c-idle]')
  step('customer screen: each item and the running total, a void, the cash given and the change, then thank you; nothing from the Dashboard; scans still go to the till')
  await openSetup(); await win.selectOption('[data-testid=display-kind]', 'off'); for (let i = 0; i < 50 && !cust.isClosed(); i++) await win.waitForTimeout(100); assert.equal(cust.isClosed(), true)
  await win.click('text=Back to till'); await waitingIs(0); step('customer display switched off again: its window closes and the till carries on')

  fs.rmSync(printJobs, { recursive: true, force: true }) // the printer "breaks"
  await scan('5000112637922'); await win.click('.pay.by-cash'); await win.click('.quick >> text=Exact')
  await win.waitForSelector('text=/The sale is saved, but the printer did not respond/'); await shot('printer-failed')
  await win.click('text=Next customer'); await saved(); assert.match(await message(), /Receipt T2-000020/); await waitingIs(0)
  assert.equal([...server.rows.sales.values()].find((x) => x.receipt_no === 'T2-000020').day_session_id, [...server.rows.day_sessions.values()][1].id)
  assert.equal(server.rows.sales.size, 20); step('printer broken: the sale is still saved and sent, and the cashier is told the receipt did not print')
  await openSetup()

  // ----- disconnect -----
  await win.click('button:has-text("Disconnect")'); await win.click('text=Yes, disconnect')
  await win.waitForSelector('text=Connect this till to a shop'); await shot('sign-in'); step('disconnect (nothing waiting) returns to the sign-in page')

  // ----- v0.20.0: put a backup back (only possible now that this PC is not connected to a shop) -----
  fs.writeFileSync(path.join(desktop, 'restore-me.sqlite'), 'this is not a till backup'); await win.click('[data-testid=restore-choose]'); await win.waitForSelector('[data-testid=restore-error] >> text=That file is not a till backup.')
  fs.copyFileSync(path.join(backups, fs.readdirSync(backups)[0]), path.join(desktop, 'restore-me.sqlite'))
  await win.click('[data-testid=restore-choose]'); await win.waitForSelector('text=/Corner Test Shop, Till 2, \\d+ sales/'); await shot('restore')
  assert.equal(await win.locator('[data-testid=restore-go]').isDisabled(), true); await win.fill('[data-testid=restore-word]', 'RESTORE'); await win.click('[data-testid=restore-go]')
  await win.waitForSelector('text=Who is using the till?', { timeout: 20000 }); assert.match(await win.textContent('.topbar'), /Corner Test Shop.*Till 2/)
  await win.click('.tiles >> text=Amy'); await pin('123456'); await win.waitForSelector('.sell')
  assert.match(await sellCola(), /Receipt T2-200001/); assert.ok(fs.readdirSync(profile).some((f) => f.startsWith('till-before-restore-')))
  step('restore: a file that is not a backup is refused; a real one brings the till back with its staff and its open day, what was there is moved aside, and receipt numbers jump clear of anything sold since')

  // ----- v0.20.1: a damaged sales file -----
  await app.close()
  fs.writeFileSync(path.join(profile, 'till.sqlite'), 'this is not a database, as after a bad disk or a power cut')
  await launch()
  await win.waitForSelector('[data-testid=start-problem]', { timeout: 20000 }); assert.match(await win.textContent('[data-testid=start-problem]'), /could not be opened.*set aside as till-damaged-\d+\.sqlite, not deleted/)
  assert.ok(fs.readdirSync(profile).some((f) => /^till-damaged-\d+\.sqlite$/.test(f))); await win.waitForSelector('[data-testid=restore-choose]'); await shot('start-problem')
  step('a damaged sales file: the till still opens, says what happened, keeps the damaged file, and offers to put a backup back')

  assert.deepEqual(errors, [], 'page errors: ' + errors.join('; '))
  await app.close()
  console.log('ALL PASSED')
})().catch(async (e) => { console.error('FAILED:', e.message); try { await win.screenshot({ path: path.join(os.tmpdir(), 'till-e2e-fail.png') }) } catch {} process.exit(1) })
