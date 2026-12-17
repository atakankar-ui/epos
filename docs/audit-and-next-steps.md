# Till: audit and the road to "finished"

Written 17 Dec 2026 against v0.14.0 (commit 20f9e3d), for Atakan and for the next Claude Code session.

**Steps 3 to 5 below are replaced by `docs/finish-plan.md`**, which also covers connecting the real printer,
cash drawer, scanner and customer display. The findings here still stand.

## What was checked, and how

- Read in full: selling screen, till shell, sync, the local database, printer, updater, staff PINs, the database
  row rules for the till tables (`retail-aid` migration phase 60).
- Ran: 120 unit tests (all pass), the type check (clean), and the full cashier screen test (passes; see finding 9).
- Measured: the local database with a year of sales in it (finding 5).
- Not checked: anything on real hardware (no printer, drawer, scanner or Windows PC in a cloud session). Payment,
  refund, receipt and report sums were checked through their tests, not line by line. Retail Aid itself was only
  read where it touches the till: it is marked as a prototype being replaced by Dostra.

## What is in good shape

- A sale is written to the till's own file before anything else, and the screen test proves it survives no
  internet, a refused upload, a half-sent sale and a broken printer.
- The screen cannot touch the PC directly (sandbox, context isolation, a strict content policy). No secret key
  is in the app.
- Shops are separated in the database, and sales, refunds and the audit log are add-only.
- The money sums are in whole pence and well tested (VAT by rate, discounts, offers, split payment, refunds).

## Findings, most important first

| # | Finding | Why it matters | Fix |
|---|---------|----------------|-----|
| 1 | The printer and cash drawer code for a USB printer has never run on a real Windows PC. Each print starts PowerShell and compiles a small program first, so the receipt and the drawer may lag by a second or more. Unmeasured. | A slow or dead drawer stops the shop on day one. | Hardware day (step 2). If it lags: step 3f. |
| 2 | Setup has no PIN. Any cashier can open it and change the printer, switch card payments off or disconnect the till. If the till is signed in with a Buyer login they can also add themselves as a manager or change PINs. | Defeats the manager approvals. | Step 3a. |
| 3 | About 36,000 products have no VAT code and sell at 0% VAT, silently. | VAT receipts and the Z report's VAT are wrong for every standard-rated item. This is the one thing an accountant or HMRC would object to. | Step 4. |
| 4 | The till's file (`till.sqlite`) has no backup. | A dead disk loses any sales not yet sent, plus the receipt history used for reprints and refunds. | Step 3d. |
| 5 | The local database slows as it fills. With 110,000 sales (a year at 300 a day) the "Most sold" query took 0.85 s on the test machine, and it runs after every sale, blocking the till while it does. Receipt look-up and reports took about 0.15 s each. | The till gets a little slower every month. | Step 3c. |
| 6 | Sync sends the 50 oldest waiting sales each round, including ones the database has refused. Fifty refused sales at the front would stop every later sale from sending. | Unlikely, but it would be silent: sales pile up on the till. | Step 3b. |
| 7 | Every till re-downloads the whole product list every 10 minutes (39 requests for a 38,000-product shop), and `products` has no "last changed" column to ask for changes only. | Wasted data and a brief pause on each refresh; grows with every till. | Step 5. |
| 8 | Staff PIN hashes can be read by every login in the shop. A 4-digit PIN can be worked out from its hash in seconds. | A Staff login with some skill could learn a manager's PIN. | Step 3a (6-digit manager PINs); proper fix in step 5. |
| 9 | The screen test had a timing race that failed every run here (fixed in the dashboard pull request). A second one (button order after "Move earlier") failed 1 run in 5. | A test that cries wolf gets ignored. | Step 3e. |
| 10 | Automatic updates have never run on a real till. | The first shop cannot be fixed remotely until this is proven. | Step 1 proves it. |
| 11 | Practice records are still in the real shop (Atakan Supermarket): 3 sales, 1 refund, 2 staff. | Wrong figures on its first real day. | Before that shop goes live; only on Atakan's say-so. |

## What "finished" means (v1.0)

1. Proven on the real hardware: printer, drawer, scanner, card machine routine, power cut, no internet.
2. Safe to leave with staff: Setup behind a manager PIN, auto-lock, backup.
3. VAT right on every receipt and Z report.
4. Stays fast after a year of sales.
5. Updates itself, proven.
6. One full week in the friend's shop with the Z report matching the cash book every night.

Not needed for v1.0 (leave in the backlog): customer display, email receipts, card machine link, deposit returns,
combined Z across tills, sales reports and stock control in the back office.

## The steps, in order

### Step 1. Ship the dashboard as v0.15.0 (Atakan, 10 minutes)

Merge the dashboard pull request, then GitHub > Actions > Build Windows installer > Run workflow. A till already
on 0.14.0 should show "Update now" on the Start the day page within about 4 hours (or at once from Setup >
Updates). This is the first real test of automatic updates. If it does not update, note the words in Setup >
Updates and stop there.

### Step 2. Hardware day (Atakan, with the till PC, about 2 hours)

Work down `docs/trial-checklist.md` in a test shop. Three extra things to write down:

- Seconds from pressing **Exact** to the drawer opening, and to the receipt finishing.
- Whether antivirus or Windows shows any warning on the first print.
- The printer's make and model, and USB or network.

### Step 3. v0.16.0 "Safe to leave with staff" (Claude Code, one session)

Paste this as the task. No database change is needed, so nothing here needs the retail-aid repo.

> Build v0.16.0 of the till. Read CLAUDE.md first and keep every rule in "Rules that must hold". Six parts, each
> with tests; run `npm test`, `npm run build` and `npm run e2e` (look at the screenshots) before the pull request.
>
> **a. Lock down Setup and add auto-lock.**
> - Once the shop has any staff, opening Setup (from the Dashboard and from the top bar on the Start the day and
>   staff-gate pages) asks for a manager PIN through `tools.ask({ title: 'Open Setup', manager: true, reasons: [] })`.
>   With no staff it opens as today (otherwise a new shop could never add its first manager).
> - Log it as audit action `setup_opened` (add to `AuditAction` in `shared/audit.ts`; check the `audit_log.action`
>   column has no check constraint that would refuse it, and if it has, stop and say so).
> - New per-PC setting in local meta `hardware`: `autoLock: 'off' | 'after_sale' | 'idle_2' | 'idle_5'`, default
>   `off`, chosen in the Hardware card. `after_sale` signs the cashier out when "Next customer" is pressed.
>   Idle modes sign out after 2 or 5 minutes with no key, scan or touch, but never while a basket has lines, the
>   payment page is open or any overlay is up.
> - In `StaffCard.tsx`, a new manager PIN must be 6 digits (cashiers stay 4 to 6). Existing PINs keep working.
>
> **b. Sync must never be blocked by refused records** (`lib/sync.ts`, `main/db.ts`).
> - `pendingSales(limit)` and `pendingOther(limit)` return records with no `last_error` first, then refused ones
>   oldest-attempt first. Add an `attempts` column to `outbox` (the `alter table` pattern used for `min_age`).
> - A refused record is retried at most once every 5 minutes (store `last_tried_at`), not every 15 seconds.
> - Keep the order rule: a refund or audit entry is not sent before its own sale. Unit tests in `test/db.test.ts`:
>   60 refused sales followed by 5 good ones, and the 5 good ones are returned in the first batch.
>
> **c. Keep the local database fast** (`main/db.ts`).
> - Add real columns to `sales`: `receipt_no text`, `day_id text`, with indexes; fill them for existing rows once
>   at start-up from the JSON payload inside one transaction (a till with a year of sales must still open in a
>   few seconds: test with 100,000 rows). `findSale` and `dayData` use the columns, not `json_extract`.
> - New table `sold (product_id text primary key, quantity integer not null)`, updated inside `saveSale`'s
>   transaction and back-filled once. `topProductIds` reads it. Voided lines do not count.
> - Add a test that builds 100,000 sales and fails if `topProductIds`, `findSale` or `dayData` takes over 50 ms.
>
> **d. Backup and move.**
> - After each Z report, and at most once a day, copy the database with SQLite's `VACUUM INTO` to
>   `<userData>/backups/till-YYYY-MM-DD.sqlite`; keep the newest 14.
> - Setup gets a "Backup" card: when the last backup was made, **Back up now**, **Choose a second place** (a
>   folder picker through a new preload call, for a USB stick or a OneDrive folder; the copy goes to both), and
>   **Restore from a backup** (only when this PC is not connected to a shop, and with a typed confirmation).
> - A backup failure shows in Setup and never blocks selling or the Z report.
>
> **e. Make the screen test dependable.** In `test/e2e/till.e2e.cjs`, after "Move earlier" and "Back to till",
> wait for the tile order instead of reading it once. Then find out whether the till itself can show the old
> order for a moment (Setup saved, `Till.tsx` state not yet reloaded) and fix that if so. Run the test 5 times.
>
> **f. Only if the hardware day showed the drawer lagging more than about a second:** in `main/printer.ts` keep
> one PowerShell helper running for the life of the till (start it at launch, compile once, send each job's
> printer name and file path down its input), and fall back to today's one-shot way if the helper dies.
>
> Bump the version to 0.16.0, update CLAUDE.md, `docs/backlog.md` and `docs/trial-checklist.md`, and end with:
> what was built, what Atakan should test, decisions needed.

### Step 4. v0.17.0 "VAT right" (Claude Code; needs Atakan's decisions first)

Decisions for Atakan:

- Is the friend's shop VAT registered? If not, receipts must not show VAT at all, and this step is a setting
  ("Not VAT registered": no VAT lines, no VAT number) rather than a data job.
- If it is: which products does it actually stock? Only those need a VAT rate, not all 36,000.

Then build:

- A shop setting `vat_registered` (a retail-aid migration, following that repo's rules) that the receipt and
  reports obey.
- At the till: a product with no VAT code is sold as today, but counted. The Dashboard shows "Sold today with no
  VAT rate: N" and Setup lists them, most sold first, with one-tap 20% / 5% / 0% buttons (manager only).
- The Z report prints a line "Items with no VAT rate: N (£x)" so the accountant can see the size of the gap.
- Retail Aid's "Ready for the till" page already lists them for bulk fixing; link to it from Setup.

### Step 5. v1.0 (after one clean week in the shop)

- Products refresh by change, not by full download: add `updated_at` to `products` with a trigger (retail-aid
  migration), and the till asks only for rows changed since its last refresh, with a full download once a day.
- PIN hashes: stop every shop login reading them. Give tills their own read through a function that returns
  staff for the caller's shop only to Buyer logins and to a till-only login.
- Polish the payment, sign-in, Setup and report pages to match the dashboard.
- Decide on a signed installer (costs money each year; removes the Windows warning).
- Clear the practice records from the real shop, then connect it.

## Decisions needed from Atakan

1. Dashboard: should cashiers see today's takings, or managers only (as built)?
2. VAT: is the friend's shop VAT registered?
3. Where do sales reports and stock control go after v1.0: Retail Aid (a prototype) or Dostra?
