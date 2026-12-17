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
- [ ] Polish the payment, sign-in, Setup and report pages to match (they have the new colours, not a new layout).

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
- [ ] Customer-facing display (second screen showing the total)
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
- [ ] Auto-lock after each sale or when idle, and a PIN on Setup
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
- [ ] Backup and move of a till to a new PC
- [ ] Combined Z report for shops with several tills
- [ ] Link to a card machine, per provider, when a shop asks (today: separate card machine, any provider)

## Housekeeping

- [ ] Practice records in the REAL shop (Atakan Supermarket) from the first install on 25 Nov 2026: Till 1, one
      trading day, 3 sales (£771.08), 1 refund, a few audit entries, 2 staff. To be cleared with a one-off,
      dry-run-tested database clean-up before that shop goes live on the till. Only on Atakan's say-so.
- [ ] VAT codes for the roughly 36,000 products that have none (sold at 0% until set).
- [ ] Merge https://github.com/atakankar-ui/retail-aid/pull/1 when Atakan says so.
