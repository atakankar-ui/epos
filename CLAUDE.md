# Till (EPOS): notes for Claude

Atakan's till app for independent UK shops, first for a friend's new shop. Atakan is **not a programmer** and
mostly works from his phone: plain language, small steps, ask before big decisions or anything that costs money.
Build one phase at a time and end each with: what was built, what to test, decisions needed.

## How it fits together

- Electron + React + TypeScript (electron-vite). `src/main` (Windows program), `src/preload` (bridge, sandboxed,
  context-isolated), `src/renderer` (screens).
- Shares the Retail Aid Supabase project `gobbuzoypsfbrkayfuod`. A shop is a row in `orgs` (there is no `shops`
  table); every till table has `org_id` and per-shop RLS. Only the public publishable key is in the app; never
  the `service_role` key.
- **Database changes live in the `retail-aid` repo** (`supabase/migrations/`), follow its CLAUDE.md rules:
  numbered migration with a proof block, rolled-back trial first, applied only when Atakan says so, never post
  data-changing SQL in chat. Till tables came in `20260717000058_phase60.sql`.
- Product fields the till reads: `barcode`, `till_name` (else `name`), `retail_price` (VAT-inclusive),
  `vat_rate` (generated from `vat_code`; empty for most products today).

- **Look and layout** (Atakan chose mock-up "E", 25 Nov 2026; he expects to keep adjusting it): bright scheme
  only (no dark: the shops are bright), blue top bar, green = cash/confirm, blue = card/selected. Selling screen
  is three columns: basket | product buttons (the shop's own tabs, then Most sold and Search) | a compact keypad with a
  **Misc item** button right beside it (typed prices are the norm in his shops), action buttons, then Cash and
  Card. He found a large keypad too big and a tiny one too small: keys are about 54px high. Everything else
  is on the **Dashboard** (top-bar button; `screens/Dashboard.tsx`, v0.15.0, replaced the long Menu list Atakan
  disliked): today's figures (read-only, from `buildReport`, managers only once staff exist; opening it logs
  nothing), then tiles in three groups (Refunds and receipts, Cash drawer, Day and till) and Setup. The tiles are
  built in `Selling.tsx`; tests find them by `data-testid="dash-<id>"`. Older notes below that say "Menu" mean it. The bright rules sit at the end
  of `styles.css` and override the first-version styles above them. Never use the class name `card` on a
  button: `.card` is the white panel style.
- **Local storage** is `src/main/db.ts`: SQLite through Node's built-in `node:sqlite` (no native module to
  compile), file `till.sqlite` in Electron's userData. It holds the binding (shop + till), the product copy and
  every sale with its sent/waiting state. The screen reaches it only through `window.till.local` (preload IPC).
- **Start-up is local first** (`App.tsx`): a bound till opens from the local file with no internet and no
  session. Sign-in + `Connect` (register a `tills` row, download products) happen once per PC.
- **Sync** is `src/renderer/src/lib/sync.ts`, run from `Till.tsx` every 15 s, after each sale and on
  online/offline events: upsert sale, then lines, then payment with ignore-duplicates; mark sent only when all
  three are in. No connection = stop and retry later; a refusal from the database = keep the sale, record the
  reason, retry every 5 minutes (v0.20.0, see Sync order below), show it in Setup. Products refresh every 10 minutes, but never when the sign-in's
  `current_org()` is not this till's shop.

- **Payments** are `screens/Tender.tsx`: cash (with change) and card. **Card is "separate card machine" mode**
  (Atakan's decision, 24 Nov 2026: no Stripe; every shop keeps its own card provider). The till shows the amount,
  the cashier keys it into the shop's card machine and then confirms "Yes, approved" on the till, by button only
  (never Enter or a scan). The till never talks to the card machine, so it works with any provider and when the
  till is offline. `payments.stripe_payment_intent_id`, `card_brand`, `card_last4` stay null; they are for a
  future linked provider (per-till setting `hardware.card`, today `terminal` or `off`). Card refunds work the
  same way (manager approval, do it on the machine, confirm). The Z report can take the card machine's own
  total and shows any difference (`report.cardCheck`). An earlier Stripe-style linked flow (send amount, poll,
  cancel) was removed; it is in git history at commit a8d43c9 (`lib/card.ts`) if a provider link is ever built.

- **Counter features** (v0.11.0, no database change): **discounts** are per line (`Line.discount`: percent or
  amount; whole-sale discounts are spread over the lines so VAT per rate stays right), manager-approved, logged
  as audit `discount`, stored as `sale_items.discount_amount` with `line_total` net of it. **Split payment**:
  `buildSale` takes a list of tenders, each with `amountPence`; parts are held in `Tender.tsx` until the total
  is covered, and only then is the sale saved. **Parked sales** live in local meta `parked` (survive a restart)
  and block the Z report. **Refund with no receipt** (`buildLooseRefund`): the returned goods are scanned into
  the basket, then Menu, manager approval, cash back; `refunds.sale_id` is null. Refunds give back
  `line_total / quantity` per unit, so a discounted line refunds what was actually paid.

- **v0.12.0**: **Receipts page** (`screens/Receipts.tsx`, Menu): any past sale made on this till, print a copy
  or a **gift receipt** (`buildReceipt({gift: true})`: items and quantities, never a price). **Products at the
  till** (`lib/productEdit.ts`, `screens/ProductForm.tsx`): an unknown barcode offers "Add it as a new product";
  Menu has "Fix the selected product". Both write to the shared `products` table (online only, manager once
  staff exist, and only when the sign-in's `current_org()` is this till's shop), then update the local copy with
  `upsertProduct`. VAT is written as `vat_code` '20' / '5' / 'Z'; a fixed name clears `till_name`.
  **Multi-buy offers** (`shared/offers.ts`, `lib/offers.ts`, `screens/OffersCard.tsx`): tables `offers` and
  `offer_products` (retail-aid migration `20260717000059_phase61.sql`; until it is applied the till simply has
  no offers). `applyOffers(basket, offers)` is recomputed from scratch on every basket change in `Selling.tsx`
  and sets `line.offer`; never store it as state. Offer saving + manager discount = `sale_items.discount_amount`;
  the offer's name is kept only in the local sale record (`record.offers`) for the receipt.

- **v0.13.0** (needs retail-aid migration `20260717000060_phase62.sql`; without it the till has no custom
  buttons and no age checks, and still works). **Product buttons** (`shared/buttons.ts`, `lib/buttons.ts`,
  `screens/ButtonsCard.tsx`): table `quick_buttons` (product, tab name, colour, position), Buyer-only to change,
  cached in local meta `buttons`. The selling screen shows the shop's tabs first; "No barcode" only appears
  while a shop has no buttons of its own. **Age checks**: `products.min_age` (the local products table gets the
  column added on start-up). Categories are almost unused (3 of 38,494 products), so marking is per product:
  a tick on the product form, or Setup's Age checks card, which searches a word and marks everything found.
  `sell()` asks once per sale, before the item goes in the basket, by button only; a refusal is logged as audit
  `age_refused` and the log entry is written before the message is shown. `loadProducts` retries without
  `min_age` if the column does not exist yet.

- **v0.14.0**. **Automatic updates** (`main/updater.ts`, `shared/updates.ts`, `window.till.updates`):
  electron-updater (a devDependency, bundled into `out/main`) reads `latest.yml` from the newest GitHub Release,
  downloads in the background and installs when the till closes, or at once from Setup's Updates card or the
  banner on the Start the day page. The release must carry `Till-Setup-x.exe`, its `.blockmap` and `latest.yml`
  (the workflow uploads all three); the repo must stay public for this to work without a token. It only runs
  in an installed Windows copy; `TILL_FAKE_UPDATE=<version>` shows the screens in tests. **It has never run on
  a real till**: v0.13.0 has no updater, so 0.14.0 is installed by hand and the first real test is 0.14.0 to
  the version after. **Cash in and out** (`shared/cash.ts`, no database change): Menu has Paid out and Cash
  lift (type the amount on the keypad first; manager, reason, audit `paid_out` / `cash_lift`, drawer opens, a
  slip prints) and **Cashback** (audit `cashback`): the card machine takes sale + cashback, the payment row is
  still exactly the sale total, and the amount is kept only in the local sale record (`record.cashbackPence`,
  like `record.offers`) plus the audit entry. The report takes all three off the drawer (`report.cashMoves`,
  `drawer.paidOutPence` etc.) and adds cashback to the card check. **Pack barcodes** (`shared/packs.ts`,
  `lib/packs.ts`): table `pack_barcodes` (retail-aid migration `20260717000061_phase63.sql`; until it is applied
  the till has none): a case barcode sells as N singles at the single price; a multi-buy offer gives a pack
  price. Added from the unknown-barcode box or Setup. **Scale labels** (`shared/scale.ts`): price-embedded
  EAN-13s starting 2 or 02, layout chosen per PC in Setup (local meta `scale`: off / price in 4 digits / in 5).
  The product's barcode is the label's first 7 digits (`index.byScaleItem`); the till reads the price only, not
  weights. Look-up order on a scan: product, then pack, then scale label.

- **Hardware** (rebuilt in v0.20.0, `docs/finish-plan.md`; no database change). Settings per PC in local meta
  `hardware` (`shared/hardware.ts`): `validHardware()` reads old shapes (`drawer: true/false`, no display or
  scanner) and **every new setting defaults to what v0.15.0 did**. Several Setup cards share the settings, so
  cards save with `hardware.patchConfig(part)`, never the whole object.
  - `main/winhelper.ts`: one PowerShell process for the life of the till (Windows only), compiled once, one
    JSON command per line (`ping`, `printRaw`, `listPorts`, `writePort`, `printerState`), replies matched by
    `id`. Bytes travel as a temp file path; names are JSON strings, never part of a command line. Helper dead
    or silent for 8 s = `HelperDown` = that job goes the old one-shot way and a fresh helper starts; a refusal
    from Windows itself is final (no fallback, no double print). Three failures in a row and it gives up until
    restart. **No native modules.**
  - `main/printer.ts`: `sendToPrinter` (network TCP 9100, Windows RAW, or a COM port), `writeToPort`,
    `listPorts`. `TILL_PRINT_TO_FILE=<folder>` writes every job to a file for tests; `TILL_FAKE_PORTS`.
  - `shared/escpos.ts`: lines to bytes, with `cut` (partial/full/none), `feedLines` 0 to 8 and `codepage`
    (pc437 / pc858 / wpc1252: the `ESC t` number and the byte for `£`). `drawerKick(pin, pulseMs)`.
  - **Drawer** (`DrawerChoice`: none / printer with pin and pulse / COM port): sent as **its own job before the
    receipt**, never inside it. Order: sale saved, drawer, print. `PrintResult.part` says which piece failed.
  - **Scanner** (`shared/scanner.ts`, pure): keys under 35 ms apart, 6 or more, are a scan; ends in Enter, Tab or
    80 ms of silence; letters and `-` allowed; `]E0`-style ids and the per-PC prefix/suffix stripped. The
    selling screen feeds every key through it: a scan is caught even with the search box focused, and its
    characters are taken back out of the keypad and the box. Hand typing stays digits only.
  - **Customer display** (`shared/customerView.ts` pure, `main/display.ts`, `preload/customer.ts`,
    `renderer/customer.html`): off / second screen (a frameless window that can never take focus) / two-line
    display on a COM port (2 x 20, throttled to one write per 150 ms). The view never carries cashback, staff
    or Dashboard figures. `window.till.display.show` is fire-and-forget. `TILL_FAKE_DISPLAY=1` for tests.
  - **Check this till's equipment** (`shared/equipment.ts`, `screens/EquipmentCheck.tsx`, local meta
    `equipment_check`): a guided check, one step per screen, and a report (settings, answers, last errors,
    drawer and print timings; never a PIN or a sales figure) that prints or saves to the Desktop. The Start the
    day page shows "Equipment not checked yet" until it has been finished once.
  - **Never run on real hardware from a cloud session.** The helper's own PowerShell is only proved on Windows:
    `test/winhelper.test.ts` has a Windows-only test, run by `.github/workflows/test-windows.yml`.
- **Safe to leave with staff** (v0.20.0): once the shop has a manager, opening Setup needs a manager PIN and is
  logged (`setup_opened`). Auto-lock per PC (`hardware.autoLock`; `shouldIdleLock` in `shared/staff.ts`). New
  manager PINs are 6 digits (`validNewPin`); old ones keep working.
- **Sync order** (v0.20.0, `main/db.ts`): `pendingSales` / `pendingOther` give never-refused records first, then
  refused ones, least recently tried first; a refused record is retried at most every 5 minutes unless forced
  ("Send and update now"). A refund or log entry is not offered while its own sale (or refund) is unsent.
- **Fast after a year** (v0.20.0): table `sale_index` (sale id, receipt number, trading day; a small table
  beside `sales`, because adding columns to `sales` itself meant rewriting every sale on the first start),
  indexed columns `outbox.day_id` and `outbox.at`, and table `sold`, a running "most sold" tally. All filled
  in once at start-up in one pass (`fast_columns` in meta). `test/db-speed.test.ts` holds 100,000 sales to under 50 ms a look-up.
- **Backup** (`main/backup.ts`): `VACUUM INTO userData/backups/till-YYYY-MM-DD.sqlite` after each Z report (one a
  day, newest 14 kept), optional second copy. Restore only on a till that is not connected (sign-in page):
  the old file is moved aside and every number run jumps ahead (`afterRestore`) so receipt numbers cannot clash.
- **VAT honesty** (v0.20.0): no VAT number in "What the receipt says" = not VAT registered = receipts and X/Z
  reports print no VAT lines. With one: lines sold with no rate carry `Line.noVatRate`, kept only in the local
  record (`record.noVat`), counted in `report.noVat` (the report stays `version: 1`), shown on the Dashboard and
  fixed in Setup with `setVat` (changes only `vat_code`; `fixProduct` would also rename the product).

- **v0.20.1** (fixes from the ten-area audit of 18 Dec 2026, `docs/backlog.md` has what is left; no database change):
  - **Sending cannot jam.** Trading days are a strict queue (`pendingDays`: open, close, open… one at a time;
    a refused front row holds the rest for 5 minutes). A `day_close` counts as sent only if the database row
    really closed (`closeDay` in `lib/sync.ts` reads it back; zero rows changed is NOT success). A `day_open`
    refused by `day_sessions_one_open_idx` runs `clearStuckDay`: a day this till closed whose closing was lost
    is closed with its real report, a day this till has never heard of (a restore on a new PC) is closed with
    none. Sales and refunds wait for their day's opening. Lines for a product since deleted are resent with
    `product_id` null. HTTP 5xx/408/429 and timeouts are "try later", not a refusal. Every request times out at
    30 s (`lib/supabase.ts`). `test/sync-days.test.ts` runs the real `syncOnce` against a stand-in database.
  - **A scan is never money and a key never presses a button.** `lib/scanFilter.ts` (the scan recogniser as a
    key filter) is used by `Tender`, `MoneyPad` and `PinPad`: a burst at scanner speed is ignored there. On the
    change page a scan becomes the next sale's first item (`onFinished(done, code)`, `nextScan` in Selling).
    `App.tsx` has a capture-phase guard: outside text boxes Enter, Space and Tab have no default action, and a
    tapped button blurs at once. Selling's key handler is set up once and reads the latest state through a ref
    (`live`), so a re-render cannot cancel the no-Enter scan timer. Cash more than £500 over the total and a
    float over £1,000 are questioned.
  - **Tests type PINs and amounts with `{ delay: 45 }`**: six or more keys at Playwright speed are a scan.
  - **Installed till**: no application menu, `devTools: false`, and `shared/keys.ts` `blockedKey` swallows
    reload, close, zoom, print and developer-tool keys (F11 stays). Unpackaged runs keep them.
  - **PIN tries** are kept per staff member in `localStorage` (`lib/pinTries.ts`): 5 wrong = 30 s, doubling to
    15 minutes; closing the pad or restarting does not reset them.
  - **A damaged `till.sqlite`** is moved aside (`till-damaged-<time>.sqlite`) and the till opens on a fresh file
    with a message (`startProblem` in `app:info`). Restore proves the file first (opened as a till on a trial
    copy plus `pragma integrity_check`) and puts the old file back if the new one will not open. `afterRestore`
    moves all three number runs at least a full jump, even unused ones, and clears `parked` and `equipment_check`.
  - **A manager's approval covers its quantity**: raising the quantity on a line with a price override or a
    discount asks for a manager again and logs it.
  - **Connecting** shows "Connect this PC to <shop>?" before registering anything; a till registered by a
    failed attempt is reused (`till.halfConnected` in `localStorage`).

- **v0.20.2** (the rest of the audit; no database change, but it expects retail-aid phase 72, see below):
  - **One step with the log entry.** `saveSale(draft, logs)`, `saveRefund(draft, log)` and `closeDay(input, log)`
    in `main/db.ts` write the record and its log entry in one transaction; the main program fills in the
    receipt number. Pages build the entry with `auditRow` and call `tools.saved(n)` instead of `tools.log`.
  - **Storage refuses a sale or refund with no open day.** Tests that are not about days call
    `startDay(db)` from `test/helpers/day.ts`.
  - **Refund sums** are `refundPence(item, before, qty)` in `shared/refund.ts`: the running total is rounded,
    not each part. The refund page uses `refundTotalPence`, the same sums as `buildRefund`. A card refund is
    capped by `cardRefundLimitPence`.
  - **Cashback** is manager-approved (`cashbackBy` in Selling); on a cashback day the Z's card step has no skip.
  - **Log entries carry their trading day** (`outbox.day_id`, set by `logAudit`; the Z's own entry is `''`).
    Older entries are still placed by time.
  - **Backup** runs in a worker thread (`copyAway` in `main/backup.ts`, falling back to the plain way), after
    every Z, as `.part` then renamed; `thinBackups` keeps 14 in both folders; `BackupStatus.background`.
  - **Helper**: `HelperDown.maybeDone` (sent, never answered) means a print or port write is NOT retried
    one-shot. The customer display has its own helper (`writeDisplayPort` in `main/printer.ts`).
  - **Connect refuses a Staff login** (`STAFF_LOGIN`). Lowering a quantity is a logged void. Auto-lock off
    the selling screen is in `Till.tsx` (`lockNow`); on it, in `Selling.tsx` (`idlePage`).
  - `Report.shop` (optional) holds the shop details of the day; `reportLines(report, report.shop ?? shop)`.
  - Products are paged by id (`.gt('id', after)`), never by row offset.
  - **Database rules (retail-aid `20260717000070_phase72.sql`, proposed 20 Dec 2026; check the ledger for
    whether it is applied):** till records become Buyer-only, so a till on a Staff login could not sell.

- **v0.20.3** (no database change):
  - **A new barcode's name is looked up** (`main/lookup.ts`, `shared/lookup.ts`, `window.till.lookup.name`):
    UPCitemdb through Retail Aid's own `https://retailaid.app/api/lookup` (needs the sign-in's token; it
    checks the shop's `external_lookup` switch and daily allowance), then Open Food Facts. Done in the main
    program (the screen's CSP only allows the shop's database), fixed addresses, digits-only barcode, 6 s
    limit. It only suggests a name and never overwrites one already typed. `TILL_FAKE_LOOKUP` for tests.
    **Not proved against the real services from a cloud session.**
  - **The product form's price box is pence** like the keypad (`typedPrice`: `175` = £1.75; with a point it is
    pounds). £100 or more is pointed out, not refused.
  - **A barcode not in the till's copy is asked for on its own** when online (`fetchByBarcode`, `barcodeForms`;
    `findProduct` in `Till.tsx`, 3 s limit), added to the local copy and sold. If the answer arrives while
    another page has the keyboard, nothing is added and the cashier is told to scan again.

- **Staff** (`shared/staff.ts`, `lib/staff.ts`, `screens/StaffCard.tsx`): rows in `staff` (Buyer-only to change),
  PIN stored as PBKDF2-SHA256 salt + hash, cached in local meta `staff` for offline checks. With no staff the till
  opens without a PIN and manager-only actions are refused; once any exist `StaffGate` locks the till.
- **Approvals and audit** (`screens/Approval.tsx`, `shared/audit.ts`): pages call `tools.ask({title, manager,
  reasons})` then `tools.log(...)` (both from `Till.tsx`). Manager-only: price override, refund, no-sale drawer.
  Void line / void sale: any staff, reason required. Audit entries and refunds go into the local `outbox` table
  and are synced after sales, in order (a refund needs its sale on the server first).
- **Refunds** (`shared/refund.ts`, `screens/Refund.tsx`): by receipt number (this till's records, else the
  database when online), per line and quantity, never more than sold minus already refunded, own
  number run `T1-R000001`, in cash or (for a card sale) back to the card on the card machine.

- **Trading days and reports** (`shared/report.ts`, `screens/Reports.tsx`): local `days` table, at most one open;
  `StartDay` (float) shows whenever none is. The local database stamps `day_session_id` on each sale and refund.
  `buildReport` works from the day's local sales, refunds and audit entries (all pence) and `reportLines` prints
  it. X: logged as audit `x_report` with the report in `details`. Z: `closeDay` fixes the report, queues
  `day_close` (an update of `day_sessions` that only applies while `closed_at` is null) and logs `z_report`.
  Sync order: `day_open` rows, then sales, then everything else in order. Reports need a manager once staff exist.
  The saved report JSON (`version: 1`) is what a future Retail Aid screen should read; none exists yet.

- **Installer**: electron-builder, NSIS, x64, unsigned (`build` in `package.json`, `npm run dist:win`). It cannot
  be built in a Linux cloud session (needs wine); `.github/workflows/build-windows.yml` builds it on
  `windows-latest` when started by hand (workflow_dispatch; cloud sessions cannot push tags) and attaches
  `Till-Setup-<version>.exe` to a GitHub Release named `v<package.json version>`. Bump the version first. Everything the
  app needs is bundled into `out/`, so there are no runtime `dependencies`. Installed, the data folder is
  `%APPDATA%/Till` (from `productName`: do not rename it, or tills lose their binding and unsent sales).
  The trial checklist is `docs/trial-checklist.md`; the shop's own six-step guide is `docs/first-day.md`.
  **Never start "Build Windows installer" from a branch**: it publishes a release that every till updates to.
  `.github/workflows/test-windows.yml` only runs the tests on Windows and publishes nothing.

## Rules that must hold

- Offline first: a sale is saved on the till before anything else and is never lost or rejected by sync. The till
  makes the sale's id, so sending it twice is harmless.
- Stock control is off by default (`shop_settings.stock_control_enabled`); when off the till never checks, blocks
  or warns about stock. The database writes a `stock_movements` row for every sold or refunded line regardless.
- Sales, payments, refunds and the audit log are add-only. The audit log cannot be changed by anyone.
- A product with no VAT code is sold at 0% VAT, silently (Atakan's decision, 24 Nov 2026; `VAT_WHEN_UNKNOWN`).
  A product with no price asks the cashier to key one; it is not written back to the product.
- Voided lines stay in the basket, struck through, so Phase 6 can write them to the audit log.
- While the payment page is open the basket is frozen: typed or scanned digits are cash given, never new items.
- A card sale is saved only after the cashier confirms the card machine approved it. "No" saves nothing.
- Printing, the drawer and the customer display happen after the sale is saved and can never block, delay or
  undo it; a failure is shown to the cashier with a Print receipt button. Opening the drawer with no sale outside Setup is a Phase 6 manager action.
- The audit entry is written before the action takes effect; if it cannot be written, the action does not happen.
  Audit entries are insert-only locally too.
- A closed day is never changed, locally or in the database. Selling needs an open day.
- Money is VAT-inclusive pounds in the database (`numeric(10,2)`); do the sums in whole pence in the app.

## Working on it

- `npm run dev` to run. Before any push: `npm test` and `npm run build` (type-check + build) must pass, and in a
  cloud session `npm run e2e` (drives the real app like a cashier with stubbed database replies; see
  `test/e2e/till.e2e.cjs`; pass a folder to save screenshots). Look at the screenshots, not just the pass line.
  The Electron program may need fetching first: `node node_modules/electron/install.js`.
- Logic with no screen lives in `src/shared/` (money, basket, products, sale rows) and is unit-tested in `test/`,
  as is the local database (`test/db.test.ts`, against a real file).
- Cloud sessions cannot reach `*.supabase.co` from the shell or from the launched app (only through the Supabase
  MCP), have no shop login, and have no till hardware. Test screens by launching Electron under `xvfb-run` with
  Playwright and stubbing the Supabase replies. Real sign-in, printer, drawer, card reader and the Windows
  installer need Atakan's PC.
- Develop against a shop whose name contains "test".
