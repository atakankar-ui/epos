# Till (EPOS)

A touchscreen till for independent UK shops. It is a Windows desktop app (Electron + React + TypeScript)
and shares its database with Retail Aid, so a price changed in Retail Aid is the price the till charges.

## Run it on your PC

You need [Node.js](https://nodejs.org) (the LTS version) installed once. Then, in this folder:

```bash
npm install
```

```bash
npm run dev
```

A window opens. Sign in with a shop's Retail Aid email and password; use a **test shop** while the till
is being built. `npm run build` checks the code and builds it; `npm start` runs that built copy.

## Install on a till PC

Download `Till-Setup-….exe` from the newest entry under **Releases** on GitHub and run it on the till PC.
Windows warns that it is from an unknown publisher (the installer is not signed): choose **More info**, then
**Run anyway**. The till's own data (which shop it belongs to, its sales) lives in the Windows user's AppData
folder and is kept when a newer version is installed over the top.

The shop's own guide is `docs/first-day.md`; the checklist for proving a till is `docs/trial-checklist.md`.

To publish a new version: change `version` in `package.json`, push, then on GitHub open **Actions**,
**Build Windows installer**, **Run workflow**. It builds the installer on Windows and attaches it to a release
named after the version.

## What it does (v0.20.0)

- **Selling:** scan, product buttons the shop arranges itself, search, typed prices ("Misc item"), quantities,
  discounts, multi-buy offers, parked sales, age checks, pack barcodes and scale labels. A scan is recognised by
  its speed, ends in Enter, Tab or nothing, and is caught wherever the keyboard focus is.
- **Paying:** cash with change, card on the shop's own card machine (any provider), part cash and part card,
  cashback. A sale is saved on the till before anything else and is never lost.
- **Offline first:** the till keeps its own copy of the products and every sale in one file on the PC. It
  opens and sells with no internet and sends its sales when the connection is back.
- **Equipment:** receipt printer by USB, network or COM port (cut, feed and character set to suit), cash drawer
  on the printer or on a COM port, barcode scanner, customer display (second screen or two-line). **Check this
  till's equipment** in Setup walks through each one and makes a report to send back.
- **Staff and control:** PINs, manager approval with a reason for refunds, price changes and the drawer, an
  audit log that cannot be changed, Setup behind a manager PIN, auto-lock.
- **The day:** float, X report, Z report with cash count and card machine check, saved for Retail Aid.
- **Looking after itself:** automatic updates, a daily backup with a second copy, restore on a new PC.

`npm test` runs the checks on the money, VAT, basket, scanner, sync order and the local database (including a
till holding 100,000 sales). `npm run e2e` drives the real app like a cashier.

## Where things are

- `src/main/` the Windows program: the window, the local database (`db.ts`), the printer and drawer
  (`printer.ts`, `hardware.ts`, `winhelper.ts`), the customer display (`display.ts`) and backups (`backup.ts`).
- `src/preload/` the small safe bridge between the program and the screen.
- `src/renderer/src/` the screens (React). `lib/supabase.ts` is the database connection.
- `src/shared/` the sums with no screen attached: money, VAT, basket, product look-up. `test/` checks them.
- The database tables live in the **retail-aid** repo: `supabase/migrations/20260717000058_phase60.sql`.
