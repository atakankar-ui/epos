# Till: the finish plan (everything left before v1.0)

Written 17 Dec 2026 for the next Claude Code session. Atakan's friend has installed the till on his real till
system. He already owns a receipt printer; a cash drawer, a barcode scanner and the customer display on the back
of the till screen now have to be connected. This file is the whole job. It replaces steps 3 to 5 of
`docs/audit-and-next-steps.md` (the findings there still stand).

## Ground rules for this job

- Read `CLAUDE.md` first. Every line under "Rules that must hold" still holds.
- **No database change anywhere in this plan.** If a part seems to need one, stop and ask.
- **No native modules.** Talking to Windows (print queue, COM ports) goes through the PowerShell helper in part 1.
- No cloud session has the hardware. So every piece of equipment gets (a) a setting in Setup, (b) a test button
  that tells a non-technical person what should have happened, and (c) a line in the equipment report (part 6),
  so the friend can check it at the till and send Atakan the result.
- **Every new setting defaults to exactly what v0.15.0 does today.** A till that updates and touches nothing must
  behave the same. A hardware fault is shown to the cashier and never blocks, delays or undoes a sale.
- Old saved settings must still load: extend `validHardware` so today's `drawer: true/false` and a missing
  `display` or `scanner` read as the new shapes.
- Work the parts in order, one commit per part, tests with each. Before the pull request: `npm test`,
  `npm run build`, `npm run e2e` three times in a row, and look at the screenshots.
- First merge pull request #1 (the Dashboard, v0.15.0): Atakan approved it by starting this job. Then do all of
  this on one new branch and open one pull request. **Do not merge that one**: finish with the summary in
  part 12 and wait for Atakan to say "merge".
- Version: 0.20.0. It becomes 1.0.0, with no code change, after one clean week in the shop.

## Part 1. One helper for talking to Windows (`src/main/winhelper.ts`)

Today each print starts PowerShell and compiles a small C# class first, which can take a second or more, and the
drawer waits for it.

- Start one PowerShell process when the till starts (Windows only), compile the class once, then read one JSON
  command per line on its input and write one JSON reply per line. Each command has an `id`; replies carry it back.
- Commands: `printRaw { printer, file }` (today's winspool RAW call), `listPorts` (COM port names with their
  Windows descriptions), `writePort { port, baud, file }` (open, write the bytes, close; 8 data bits, no parity,
  1 stop bit; 3 second timeout), `ping`.
- Bytes always travel as a temp file path, never inside the command. Names and paths are JSON strings, never part
  of a command line.
- If the helper is not running, has died, or does not answer in 8 seconds: kill it, do this one job the old
  one-shot way (`main/printer.ts` as it is now), and start a fresh helper for next time.
- Warm it up at start-up with `ping` so the first sale of the day is not the slow one.
- Tests: the protocol against a fake helper (a small Node script standing in for PowerShell) covering a normal
  reply, a wrong id, a crash mid-job and a timeout; all must end in either success or the one-shot fallback.

## Part 2. Receipt printer

The friend already has a printer; we do not know the make or how it connects. Support the three ways tills do it.

- Add `{ kind: 'serial', port: string, baud: number }` to `PrinterChoice` for printers built into a till or
  wired to a COM port. Sends through `writePort`. Setup lists the ports from `listPorts` with their descriptions.
- Setup's printer card gets a first question in plain words, "How is the printer connected?": **USB (it shows in
  Windows printers)**, **Network cable or Wi-Fi**, **Built into the till or on a COM port**.
- New settings: `cut: 'partial' | 'full' | 'none'` (today's behaviour is partial), `feedLines` 0 to 8 (today 4),
  `codepage: 'pc437' | 'pc858' | 'wpc1252'` with the matching `ESC t` number and the right byte for `£` in each
  (some printers print a wrong letter for £ under PC437). Default: today's values.
- The test receipt prints: shop name, a full-width row of dashes, `£1.23`, a bold line, a big line, the till
  version and the settings in use. The words under the button explain what to change for each fault ("the dashes
  wrap: choose a narrower paper width", "the £ is a strange letter: try the next character set").
- "Windows could not open the printer" and "the printer is offline or out of paper" get plain messages.

## Part 3. Cash drawer

Most drawers plug into the printer with a phone-style plug; some till systems have the drawer socket on the till
itself, which Windows shows as a COM port.

- `drawer` becomes `{ kind: 'none' } | { kind: 'printer', pin: 2 | 5, pulseMs: 50 | 100 | 200 } | { kind: 'serial', port, baud }`.
  Old `true` reads as printer / pin 2 / 50 ms (today's bytes: `1B 70 00 19 FA`); old `false` as none.
- Printer kick: `ESC p m t1 t2` with m = 0 (pin 2) or 1 (pin 5) and t1 = pulseMs / 2.
- Serial drawer: write the same kick bytes to the port (most serial triggers open on any byte).
- The drawer command is sent as its own small job **before** the receipt job, not inside it, so the drawer opens
  at once even when the receipt is long or the printer is slow. Keep the order: sale saved, then drawer, then print.
- Setup: "Where is the cash drawer plugged in?" with a **Test drawer** button and the advice "Nothing happened?
  Try the other pin, then the longer pulse."
- Every call site keeps working: cash sale, cashback, cash refund, no sale, paid out, cash lift.

## Part 4. Barcode scanner

A USB scanner types the digits and presses Enter. That already works. Make it robust on a real one.

- Scanner detection by speed: keys arriving less than 35 ms apart, 6 or more in a row, are a scan.
- A scan may end in **Enter or Tab** (many scanners ship set to Tab). Tab must never move focus on the selling
  screen while a scan is in flight.
- Within a scan accept letters and `-` as well as digits (Code 128 shelf labels), up to 32 characters. Hand-typed
  entry stays digits only, as now.
- A scan must be caught **wherever focus is on the selling screen**, including when the search box has focus:
  the scanned characters must not end up in the search box, and the item goes in the basket.
- Per-PC setting `scanner: { stripPrefix: string, stripSuffix: string }` (default empty) for scanners that add
  characters, and tolerate a leading `]E0`-style symbology id by stripping it.
- All existing "another page has the keyboard" rules stay: a scan never adds an item during payment, approvals,
  age checks, the Dashboard or any overlay.
- Setup card **Scanner check**: "Scan any product now". It shows exactly what arrived, how it ended (Enter, Tab or
  nothing), how fast, and a verdict: "Good", or what to change ("Your scanner does not press Enter after the
  code. Scan the 'Add Enter suffix' barcode in its booklet, or tell Atakan.").
- Unit-test the scan recogniser as a pure function in `src/shared/scanner.ts` (fed key events with timestamps):
  fast digits + Enter, fast digits + Tab, slow typing, letters, prefix and suffix stripping, a scan arriving
  mid-typing. Add e2e steps for Tab-ended and search-box-focused scans.

## Part 5. Customer display (the screen on the back of the till)

Two kinds exist; support both, chosen in Setup. Default off.

- `display: { kind: 'off' } | { kind: 'screen', displayId: number } | { kind: 'line', port: string, baud: number, columns: 20, command: 'escpos' | 'cd5220' }`.
- One source of truth: `src/shared/customerView.ts` with a pure function from the selling state to
  `CustomerView`: `idle` (shop name, "Welcome"), `item` (the line just added, quantity, line price, running
  total), `total` (payment page open: total to pay, and for cash the amount given and change), `thanks` (after
  the sale, 6 seconds, then idle). Never show cashback hand-over, refunds detail, staff names or anything from
  the Dashboard. A voided line shows the new total.
- The selling screen sends each change through a new preload call `window.till.display.show(view)`; the main
  process renders it. Sending is fire-and-forget and can never throw into the sale.
- **Second screen** (`kind: 'screen'`): a second frameless, full-screen `BrowserWindow` on the chosen display,
  loading a tiny page from the same renderer build (`customer.html`, no preload access to the local database,
  sandboxed like the main window). Big total, the last 5 lines, shop name, bright scheme. Setup lists the
  displays Windows reports with their sizes and offers **Show "This is the customer screen" for 5 seconds** on
  each, so the right one is picked by looking. If the chosen display is unplugged the till carries on and Setup
  says so. The customer window must never take focus from the till (scans go to the main window).
- **Two-line display** (`kind: 'line'`): 2 rows of 20 characters over a COM port through `writePort`. Clear with
  `0x0C`, then row 1 and row 2 padded to 20, ASCII only (`£` becomes the display's pound byte for the chosen
  command set, or "GBP" if in doubt). Item: name cut to fit + price on row 1, `TOTAL` + amount on row 2.
  Payment: `TOTAL £x` / `CHANGE £y`. Throttle to one write per 150 ms, latest wins.
- Tests: the pure view function, the 20-column formatter (long names, large totals), and an e2e step that the
  customer window opens on a fake second display and shows the total and the change.

## Part 6. "Check this till's equipment" (the friend's hardware day, built into the till)

- A new first card in Setup: a guided check, one step per screen, big buttons, plain words: printer (test
  receipt: did it print? £ right? dashes fit?), drawer (did it open?), scanner (scan something), customer
  display (can the customer see it?), card machine (reminder of the routine), internet (online, last send).
  Each step ends with **Yes, it worked** / **No**; "No" shows the next thing to try and lets them retry.
- The result is kept in local meta `equipment_check` with the date, the till version, Windows version, every
  hardware setting, each step's answer, the last error text of each device, and how long the last drawer command
  and print job took in milliseconds.
- **Print the report** and **Save the report** (a text file on the Desktop, through a new preload call) so the
  friend can photograph or send it to Atakan. No passwords, PINs or sales figures in it.
- Until the check has been completed once, the Start the day page shows a small "Equipment not checked yet" note
  linking to it. It never blocks selling.

## Part 7. Safe to leave with staff

- Once the shop has any staff, opening Setup asks for a manager PIN (`tools.ask({ title: 'Open Setup', manager:
  true, reasons: [] })`) from every place Setup can be opened, and logs audit action `setup_opened`. With no staff
  it opens as today. (`audit_log.action` is free text in the database; confirm in the phase 60 migration in the
  retail-aid repo before relying on it, and if it is constrained, skip the log entry and say so.)
- Auto-lock, per PC: off (default) / after every sale / after 2 or 5 idle minutes. Never while a basket has
  lines, the payment page is open, or any overlay is up.
- New manager PINs must be 6 digits; existing PINs keep working.

## Part 8. Sync can never get stuck (`lib/sync.ts`, `main/db.ts`)

- `pendingSales` and `pendingOther` return records with no `last_error` first, then refused ones, least recently
  tried first. Add `attempts` and `last_tried_at` to `outbox` (and `last_tried_at` to `sales`) with the
  `alter table` pattern used for `min_age`.
- A refused record is retried at most every 5 minutes. A refund or audit entry is still never sent before its sale.
- Test: 60 refused sales then 5 good ones; the 5 good ones are in the first batch.

## Part 9. Fast after a year, and backed up (`main/db.ts`)

- Real columns on `sales`: `receipt_no`, `day_id`, indexed; filled once for existing rows at start-up in one
  transaction. `findSale` and `dayData` use them instead of `json_extract`.
- Table `sold (product_id primary key, quantity)`, kept up to date inside `saveSale`'s transaction and
  back-filled once; `topProductIds` reads it.
- Test with 100,000 sales: each of `topProductIds`, `findSale`, `dayData` under 50 ms, and start-up back-fill
  under 5 seconds.
- Backup: after each Z report (at most once a day) `VACUUM INTO <userData>/backups/till-YYYY-MM-DD.sqlite`, keep
  14. Setup card: last backup, **Back up now**, **Also copy to…** (folder picker; USB stick or OneDrive), and
  **Restore** (only when not connected to a shop, with a typed confirmation). A failure shows in Setup and blocks
  nothing.

## Part 10. VAT honesty, with no database change

- If "VAT number" in "What the receipt says" is empty, the shop is treated as not VAT registered: receipts, X and
  Z reports print no VAT lines at all. (Check what they do today and keep the saved report JSON at `version: 1`;
  only the printed lines change.)
- If a VAT number is set: the Dashboard shows "Sold today with no VAT rate: N", the X and Z reports print
  "Items with no VAT rate: N (£x)", and Setup's product check lists today's, most sold first, with one-tap
  20% / 5% / 0% buttons (manager only, online only, through the existing `fixProduct`).

## Part 11. Finish the look, the tests and the papers

- Payment, sign-in, staff gate, Start the day, Setup and report pages restyled to match the Dashboard (same
  panels, type sizes and tile style). No behaviour change. Never the class `card` on a button.
- Fix the remaining e2e race (button order after "Move earlier": wait for the order; and if the till itself can
  briefly show the old order, fix that).
- Update `CLAUDE.md`, `README.md`, `docs/backlog.md`, and rewrite `docs/trial-checklist.md` around the equipment
  check. Write `docs/first-day.md`: the six-step first-day guide for the shop, matching the new screens.

## Part 12. How to finish

End with a message to Atakan in plain words, short enough for a phone:

1. What was built, part by part, one line each.
2. Anything that could not be done exactly as written, and why.
3. What only the real till can prove (printer, drawer, scanner, customer display, update from 0.15.0), and that
   the friend does this with "Check this till's equipment" and sends back the report.
4. "Say **merge** and then run Build Windows installer on GitHub."

## Not part of v1.0 (leave in the backlog)

Link to a card machine, email receipts, deposit returns, weights from a scale, loyalty, combined Z across tills,
sales reports and stock control in the back office, a signed installer (costs money each year: Atakan's call),
changing who can read staff PIN hashes and products-by-change refresh (both need a database change).
