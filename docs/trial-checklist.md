# Till trial checklist (v0.20.1)

For proving the till on the real equipment before relying on it. The equipment itself is proved by the till's
own **Check this till's equipment** (section 3): do that first, and send its report to Atakan. The rest of this
list is the selling routine. If something goes wrong, write down what you pressed and the exact words on screen
(a phone photo is perfect).

**Use a test shop first** (a shop whose name contains "test"), so practice sales stay out of the real figures.
Do the whole list there once, then connect the till to the real shop. The shop's own short guide is
`docs/first-day.md`.

## 1. Install or update

- [ ] New till: download `Till-Setup-….exe` from the latest release on GitHub and run it. Windows says "Windows
      protected your PC" (the installer is not signed): **More info**, then **Run anyway**.
- [ ] Till already on 0.14.0 or 0.15.0: within about 4 hours the Start the day page shows **Update now** (or
      Dashboard, Setup, Updates, **Look for an update now**). Press it. The till closes, updates and opens again.
      **This is the first real test of automatic updates: write down whether it worked.**
- [ ] After updating, nothing has changed without being asked: the same printer prints, the drawer opens on a
      cash sale, the same staff sign in.

## 2. Connect to the shop (needs internet, once)

- [ ] Sign in with the shop's Retail Aid login. It downloads the products and shows **Start the day**.
- [ ] The top bar shows the right shop and till name. A test shop shows TEST SHOP.

## 3. Check this till's equipment (the hardware day)

Start the day page, **Equipment not checked yet** (or Dashboard, Setup, first card).

- [ ] **Receipt printer.** First say how it is connected, in the Receipt printer card: USB (it shows in Windows
      printers), network, or built into the till / a COM port. Then in the check:
  - [ ] the test receipt prints;
  - [ ] the £ is a £ (if not: next **Character set**);
  - [ ] the row of dashes fits on one line (if not: narrower **Paper width**);
  - [ ] the paper is cut in the right place (if not: **Cutting the paper** and **Blank lines before the cut**).
- [ ] **Cash drawer.** Say where it is plugged in (the printer, or the till itself on a COM port). In the check
      the drawer opens. If not: the other pin, then the longer pulse.
- [ ] **Barcode scanner.** Scan a product in the check: it says "Good." Note what it says the scan ended with
      (Enter or Tab) and the speed.
- [ ] **Customer display**, if the till has one. Second screen: press Show on each screen, choose the one the
      customer sees. Two-line display: choose its port. In the check the customer sees "Test item" and £2.98.
- [ ] **Card machine** and **Internet** steps answered.
- [ ] **Print the report** and **Save the report on the Desktop**. Send it to Atakan.
- [ ] Write down, from the report: "Last drawer command took … ms" and "Last print job took … ms".

## 4. Setup

- [ ] **What the receipt says**: name, address, bottom message. VAT number only if the shop is VAT registered.
- [ ] **Staff and PINs**: a Manager (6-digit PIN) and at least one Cashier. A 4-digit manager PIN is refused.
- [ ] **Locking the till**: choose how it locks by itself, if at all.
- [ ] **Backup**: **Back up now**, then **Also copy to…** a USB stick. A file `till-…sqlite` is on the stick.
- [ ] Back to till. Signed in as the Cashier: Dashboard, Setup asks for a manager's PIN.

## 5. Selling

- [ ] Start the day with the float. Scan 5 real products: right name, right shelf price?
- [ ] Scan the same product twice: quantity 2 on one line.
- [ ] Scan 20 items quickly, one after another. None missed, none doubled?
- [ ] Tap **Search**, tap in the search box, then scan a product: it goes in the basket, not in the box.
- [ ] Scan something not in the system: "No product with barcode …", offers to add it.
- [ ] Type 150, **Misc item**: a £1.50 line. **Qty**, **+ 1**, **− 1**, **Void line**, **Void sale**.
- [ ] If the till has a customer display: each item and the total show on it as you scan.

## 6. Paying

- [ ] With the Cash page open, scan a product: the till says the scan was ignored. Nothing is added and no
      sale is made. On the change page, scan the next customer's first item: it is in the new basket.

- [ ] **Cash**, **Exact**: the drawer opens at once (before the receipt has finished), the receipt prints.
      **Seconds from pressing Exact to the drawer opening: ….**
- [ ] Cash with change: the change on screen, on the receipt and on the customer display agree.
- [ ] **Card**: the amount shows; take it on the card machine; **Yes, approved**. Receipt says Card, drawer shut.
- [ ] Card, then **No, declined or cancelled**: nothing saved, basket still there.
- [ ] Part cash, part card. **Print a copy**. **Gift receipt** (no prices).
- [ ] Read one receipt carefully. A VAT-registered shop: VAT number and VAT by rate. Not registered: no VAT at all.

## 7. Manager actions (signed in as the Cashier)

- [ ] **Price** on a line, **Discount**, Dashboard **Open drawer**, **Refund**, **Refund, no receipt**,
      **Paid out**, **Cash lift**, **Cashback**: each asks for a manager PIN and a reason and is logged.

## 8. Offline and power

- [ ] Pull the network cable: "Offline". Make 2 sales. Put it back: "waiting to send" drops to 0 by itself.
- [ ] With a sale half scanned, switch the PC off at the wall. Start again: the till opens, earlier sales are
      still under Dashboard, Receipts, and receipt numbers carry on.
- [ ] Switch the printer off and make a cash sale: the sale is saved and the till says the printer did not
      respond. Switch it on: **Print receipt** prints it.

## 9. End of day

- [ ] Dashboard: today's figures. A VAT-registered shop that sold things with no VAT rate sees
      "Sold today with no VAT rate"; Setup lists them with 20% / 5% / 0% buttons.
- [ ] **X report** prints. **Z report**: count the cash, type the card machine's total. It prints, shows any
      difference, closes the day.
- [ ] Setup, Backup: "Last backup" is a moment ago.
- [ ] In Retail Aid on a phone: Till, End-of-day reports shows the same Z report.

## 10. What to send Atakan

The equipment report; the two timings from section 3; the seconds in section 6; whether the update in section 1
worked; the printer's make and model; a photo of anything that looked wrong.
