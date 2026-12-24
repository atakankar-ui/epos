# Till backlog

Agreed with Atakan on 25 Nov 2026 after the first install. Everything here is wanted unless marked otherwise.
Order of work: 1) design pass, 2) counter features, 3) Till reports page in Retail Aid, 4) the rest, in the
order the first shop asks for it.

## 1. Design pass

- [x] Selling screen redesign: bright scheme, product buttons, compact keypad with Misc item, Cash and Card
      on the selling screen, Menu in the top bar (v0.10.0). Atakan expects to keep adjusting it.
- [x] Dashboard in place of the Menu list: today's figures and grouped tiles (v0.15.0)
- [ ] **Everything left before v1.0, in build order: `docs/finish-plan.md`**
- [ ] Audit of 17 Dec 2026 and the ordered plan to v1.0: `docs/audit-and-next-steps.md`
- [x] Payment, sign-in, staff gate, Start the day, Setup and report pages matched to the Dashboard (v0.20.0).

## 2. At the counter

- [x] Product buttons the shop chooses and arranges itself: product, tab, colour, order (v0.13.0; needs
      phase 62 applied)
- [x] Discounts: percentage or amount off a line or the whole sale (v0.11.0)
- [x] Multi-buy offers: X for £Y on one product or mix-and-match (v0.12.0; needs phase 61 applied)
- [x] Park a sale and bring it back (v0.11.0)
- [x] Age check prompt for alcohol and tobacco, marked per product or many at once by searching a word
      (v0.13.0; needs phase 62 applied)
- [x] Split payment (part cash, part card) (v0.11.0)
- [x] Refunds without a receipt (v0.11.0)
- [x] Cashback, "paid out" from the drawer, and cash lifts to the safe (v0.14.0)
- [x] Customer-facing display: a second screen, or a two-line display on a COM port (v0.20.0)
- [x] Gift receipt (no prices) (v0.12.0)
- [ ] Email receipt
- [ ] Deposit / bottle-scheme returns
- [x] Reprint any past receipt made on this till (v0.12.0)

## 3. Products at the till

- [x] Add or fix a product on the spot when a barcode is not found (name, price, VAT) (v0.12.0)
- [x] Price-embedded barcodes from the shop's scale or deli counter (v0.14.0; the price is read, weights are not)
- [x] Case and multi-pack barcodes that sell as several units (v0.14.0; needs phase 63 applied)

## 4. Control and safety

- [ ] Staff permissions beyond cashier and manager (for example, who may void)
- [x] Auto-lock after each sale or when idle, and a manager PIN on Setup (v0.20.0)
- Not wanted: a reminder when a day has been open over 24 hours
- Not wanted: manager limits on large refunds, big discounts, too many voids

## 5. Back office (in Retail Aid)

- [x] Till reports page (view Z reports)
- [ ] Sales reports: by day, hour, product, category, staff member
- [ ] Margin on what actually sold, using Retail Aid's costs
- [ ] Stock control, switched on per shop, using the movements the till already records
- [ ] End-of-period VAT summary for the accountant

## 6. Running it across shops

- [x] Automatic updates (v0.14.0; not yet proven on a real till)
- [ ] A signed installer (removes the "Windows protected your PC" warning; costs money each year)
- [x] Backup (daily, with a second copy) and restore on a new PC (v0.20.0)
- [ ] Combined Z report for shops with several tills
- [ ] Link to a card machine, per provider, when a shop asks (today: separate card machine, any provider)

## Housekeeping

- [ ] Practice records in the REAL shop (Atakan Supermarket) from the first install on 25 Nov 2026: Till 1, one
      trading day, 3 sales (£771.08), 1 refund, a few audit entries, 2 staff. To be cleared with a one-off,
      dry-run-tested database clean-up before that shop goes live on the till. Only on Atakan's say-so.
- [ ] VAT codes for the roughly 36,000 products that have none (sold at 0% until set). From v0.20.0 a
      VAT-registered shop sees what it sold with no rate each day and can fix each in one tap; a shop with no
      VAT number prints no VAT at all.
- [ ] Merge https://github.com/atakankar-ui/retail-aid/pull/1 when Atakan says so.

## After v0.20.0

v0.20.0 is the "finish plan" (`docs/finish-plan.md`). It becomes 1.0.0, with no code change, after one clean
week in the friend's shop. Before that, only the real till can prove: the printer, drawer, scanner and customer
display (with "Check this till's equipment"), and the update from 0.15.0.

Still not part of v1.0: link to a card machine, email receipts, deposit returns, weights from a scale, loyalty,
combined Z across tills, stock control in the back office, a signed installer (costs money each year: Atakan's
call), and two things that need a database change: stopping every shop login reading staff PIN hashes, and
refreshing only the products that changed.

## The audit of 18 Dec 2026 (ten areas, on v0.20.0)

What held: across 36,000 sales killed mid-write 60 times no sale was lost or doubled; across 20,000 random sales
the basket, saved rows, receipt and report never disagreed; no equipment fault can block a sale; no shop can read
or write another shop's till data; selling stays fast with a year of history.

### Fixed in v0.20.1

- [x] A till could stop sending for good (two Z reports offline; a Z while the sign-in was in another shop;
      after a restore). A till already stuck heals itself.
- [x] A scan on the cash page completed the sale as cash; a scan on Start the day opened the day with a huge float.
- [x] Developer tools, reload and close keys worked on an installed till.
- [x] Wrong-PIN lock-out reset when the PIN pad was closed.
- [x] Enter, Space or Tab could press "Yes, approved", "Old enough" or a button under a pop-up.
- [x] A 6-digit barcode from a scanner with no Enter arrived one scan late.
- [x] A damaged sales file left the till with no window; a bad restore file could do the same.
- [x] A manager's price or discount approval could be multiplied by raising the quantity.
- [x] Connecting registered a till at once, with no "which shop?", and again on "Try again".
- [x] A sale holding a product since deleted in Retail Aid was stuck half sent; a server hiccup counted as a refusal.

### Fixed in v0.20.2

- [x] Cashback needs a manager; its log entry is saved in the same step as the sale; on a day with cashback
      the card machine's total cannot be skipped at the Z report.
- [x] Refund sums round the running total (3 for £10.00 gives back exactly £10.00 however it is split, VAT
      too), and the amount on the refund button is the amount saved.
- [x] A refund, a no-receipt refund and a Z report are each saved in one step with their log entry. A
      no-receipt refund now shows a drawer or slip failure.
- [x] Backup: after every Z; written under a temporary name, then renamed; the second-copy folder keeps the
      newest 14; made on a second thread, so the till never freezes for it; a failed backup shows on the
      Start the day page.
- [x] Refund and Receipts open at once however many sales the till holds.
- [x] Log entries are stamped with the trading day (no longer placed by the PC clock).
- [x] Storage refuses a sale or refund with no open day; the selling screen leaves as soon as the day closes.
- [x] Cashiers no longer see takings in the list of past Z reports, or amounts in the Receipts list.
- [x] Equipment: a failure arriving after "Next customer" is shown; the customer display has its own
      helper, so a hung display port cannot hold up the drawer or printer; a job the helper never answered
      is not sent a second time; the printer address box accepts ":" and pasted "address:port".
- [x] Products are downloaded "after this id", so a row cannot be dropped or doubled while it comes down.
- [x] Sales missing from the index (rolled back and forward again) are put in at start-up.
- [x] "Build Windows installer" refuses any branch but main, and refuses to replace an existing release.
- [x] Smaller: product changes at the till are logged (`product_change`); a demoted manager is signed out;
      lowering a quantity asks why and is logged as a void; auto-lock works on every page; a reprinted Z
      uses the shop details of its day; a voided line's logged amount allows for offers; a card refund is
      limited to the card part; offers are fixed while the payment page is open; a 21st parked sale is
      refused, not dropped; "disk full" is said in plain words; short codes ending in Tab.
- [x] Connecting with a Staff login is refused in plain words (a till needs a Buyer login).

### Added in v0.20.3 (Atakan's asks, 22 Dec 2026)

- [x] New product at the till: the name is looked up from the barcode, as in Retail Aid.
- [x] The product form's price is typed in pence, like everywhere else on the till.
- [x] A product added on a phone a moment ago scans at once (the till asks for that one barcode).
- [ ] The till PC of the friend's shop runs 32-bit Windows; the till is 64-bit only (Electron dropped 32-bit
      Windows at version 44). Waiting to hear whether the processor is 64-bit.

### Still open (no database change)

- [ ] The whole product list is still downloaded every 10 minutes and on every save in Setup. A proper fix
      needs `updated_at` on products (a database change).
- [ ] The main program trusts whatever the screen sends (staff list, refunds, drawer). With developer tools
      gone this is not reachable from the keyboard, but the PIN check belongs in the main program.
- [ ] Refunds made before v0.20.2 were rounded part by part; a line part-refunded before the update and
      finished after it can still be a penny out.

### Needs a database change (propose to Atakan first)

- [ ] A Staff-role login has the same database powers over till records as the till itself (read all sales,
      insert sales and refunds, register tills). Decide: Buyer-only, or a credential of the till's own.
- [ ] A Staff login can change `retail_price`, `vat_code` and `min_age` on products.
- [ ] Staff PIN salt and hash are readable by every login in the shop.
- [ ] `sale_items.product_id` and `refund_items.product_id` have no same-shop check; `stock_movements` rows are
      deleted with their product; TRUNCATE grants on four older tables.
- [ ] Retail Aid's Till reports always shows VAT lines and never the "no VAT rate" line.

### Housekeeping found by the audit

- [ ] Practice tills in real shops: 4 tills across two real shops, each with an open day and practice sales
      (till rows cannot be deleted by either app). Clear with the practice records, only on Atakan's say-so.
