// The settings for the equipment on one till PC: receipt printer, cash drawer, barcode scanner,
// customer display, card machine and auto-lock. Kept on the PC (local meta "hardware").
//
// Every setting added in v0.20.0 defaults to exactly what v0.15.0 did, and settings saved by an older
// version still load: validHardware() reads the old shapes (drawer: true/false, no display or scanner).
import type { ShopDetails } from './receipt'
import type { Codepage, ReceiptLine } from './escpos'
import type { CustomerView } from './customerView'

export const BAUDS = [9600, 19200, 38400, 57600, 115200, 4800, 2400] as const

export type PrinterChoice =
  | { kind: 'none' }
  | { kind: 'system'; name: string } // a printer installed in Windows (USB printers appear here)
  | { kind: 'network'; host: string; port: number } // a printer on the shop's network (usually port 9100)
  | { kind: 'serial'; port: string; baud: number } // built into the till, or wired to a COM port

// Where the cash drawer is plugged in.
export type DrawerChoice =
  | { kind: 'none' }
  | { kind: 'printer'; pin: 2 | 5; pulseMs: 50 | 100 | 200 } // the phone-style plug on the back of the printer
  | { kind: 'serial'; port: string; baud: number } // a drawer socket on the till itself, which Windows shows as a COM port

// The screen facing the customer.
export type DisplayChoice =
  | { kind: 'off' }
  | { kind: 'screen'; displayId: number } // a second monitor, usually on the back of the till
  | { kind: 'line'; port: string; baud: number; columns: 20; command: 'escpos' | 'cd5220' } // a two-line pole display

// Characters some scanners add before or after every barcode.
export type ScannerSettings = { stripPrefix: string; stripSuffix: string }

export type AutoLock = 'off' | 'after_sale' | 'idle_2' | 'idle_5'

export type HardwareConfig = {
  printer: PrinterChoice
  columns: 32 | 42 | 48 // characters per line: 48 or 42 for 80mm paper, 32 for 58mm
  autoPrint: boolean // print a receipt for every sale
  cut: 'partial' | 'full' | 'none' // how the paper is cut after a receipt
  feedLines: number // 0 to 8 blank lines before the cut, so the text clears the cutter
  codepage: Codepage // the printer's character set: decides which byte prints as £
  drawer: DrawerChoice
  // 'terminal' = the shop's own card machine, any provider: the cashier keys the amount there and confirms here.
  card: 'terminal' | 'off'
  scanner: ScannerSettings
  display: DisplayChoice
  autoLock: AutoLock // sign the cashier out by itself (only once the shop has staff)
}

// What v0.15.0 did: no printer chosen, 80mm paper, partial cut after 4 lines, PC437, drawer on the printer's
// pin 2 with a 50 ms pulse, no customer display, nothing stripped from scans, never locks by itself.
export const defaultHardware: HardwareConfig = {
  printer: { kind: 'none' }, columns: 48, autoPrint: true, cut: 'partial', feedLines: 4, codepage: 'pc437',
  drawer: { kind: 'printer', pin: 2, pulseMs: 50 }, card: 'terminal',
  scanner: { stripPrefix: '', stripSuffix: '' }, display: { kind: 'off' }, autoLock: 'off',
}

export type PrintResult =
  | { ok: true; printed: boolean; drawer: boolean }
  | { ok: false; message: string; part?: 'printer' | 'drawer' } // which piece of equipment let us down

// "the printer did not respond: ..." or "the cash drawer did not open: ...", to follow "The sale is saved, but".
export function failureWords(result: { message: string; part?: 'printer' | 'drawer' }): string {
  return result.part === 'drawer' ? `the cash drawer did not open: ${result.message}` : `the printer did not respond: ${result.message}`
}

export type PortInfo = { port: string; description: string }
export type DisplayInfo = { id: number; label: string; width: number; height: number; primary: boolean; tillScreen: boolean }

export type HardwareApi = {
  getConfig(): Promise<HardwareConfig>
  setConfig(config: HardwareConfig): Promise<void>
  // Change some settings and leave the rest as they are on the PC (several Setup cards share the settings).
  patchConfig(patch: Partial<HardwareConfig>): Promise<HardwareConfig>
  listPrinters(): Promise<string[]>
  listPorts(): Promise<PortInfo[]> // COM ports, with Windows' own description of each
  // Right after a sale is saved: open the drawer for cash, print if receipts are automatic.
  afterSale(saleId: string): Promise<PrintResult>
  printReceipt(saleId: string, copy: boolean, gift?: boolean): Promise<PrintResult>
  receiptText(saleId: string, gift?: boolean): Promise<string> // what the receipt says, for showing on screen
  testPrint(): Promise<PrintResult>
  printLines(lines: ReceiptLine[]): Promise<PrintResult> // a report
  testDrawer(): Promise<PrintResult>
  openDrawer(): Promise<PrintResult> // for an approved, logged "no sale"
  afterRefund(refundId: string): Promise<PrintResult> // open the drawer and print the refund slip
  printRefund(refundId: string): Promise<PrintResult>
  setShopDetails(details: ShopDetails): Promise<void>
  getShopDetails(): Promise<ShopDetails>
}

// The customer display, as the screen is allowed to use it.
export type DisplayApi = {
  show(view: CustomerView): Promise<void> // fire-and-forget: it can never get in the way of a sale
  list(): Promise<DisplayInfo[]> // the screens Windows reports
  identify(displayId: number): Promise<void> // show "This is the customer screen" on one of them for 5 seconds
  test(): Promise<{ ok: boolean; message: string }> // show a sample on the chosen display
  status(): Promise<{ ok: boolean; message: string }>
}

export function validPort(value: unknown): string | null {
  const text = String(value ?? '').trim().toUpperCase()
  return /^COM[1-9]\d{0,2}$/.test(text) ? text : null
}

// While Setup is half filled in, the port is still empty: that is kept, and refused only when used.
const portOrEmpty = (value: unknown): string | null => (value === '' ? '' : validPort(value))

const validBaud = (value: unknown): number => ((BAUDS as readonly number[]).includes(Number(value)) ? Number(value) : 9600)

// Text a scanner may add around a barcode: a few printable characters, nothing else.
const affix = (value: unknown): string => (typeof value === 'string' && /^[\x20-\x7e]{0,8}$/.test(value) ? value : '')

export function validHardware(value: unknown): HardwareConfig {
  const v = value as Partial<Record<keyof HardwareConfig, unknown>> | null
  const p = v?.printer as { kind?: string; name?: unknown; host?: unknown; port?: unknown; baud?: unknown } | undefined
  let printer: PrinterChoice = { kind: 'none' }
  if (p?.kind === 'system' && typeof p.name === 'string' && p.name.trim() && p.name.length <= 200) {
    printer = { kind: 'system', name: p.name }
  } else if (p?.kind === 'network' && typeof p.host === 'string' && /^[A-Za-z0-9.-]{0,253}$/.test(p.host)) {
    const port = Number(p.port)
    printer = { kind: 'network', host: p.host, port: Number.isInteger(port) && port > 0 && port < 65536 ? port : 9100 }
  } else if (p?.kind === 'serial' && portOrEmpty(p.port) !== null) {
    printer = { kind: 'serial', port: portOrEmpty(p.port)!, baud: validBaud(p.baud) }
  }

  // The drawer was a tick box before v0.20.0: ticked meant "on the printer" with today's pulse.
  const d = v?.drawer as boolean | { kind?: string; pin?: unknown; pulseMs?: unknown; port?: unknown; baud?: unknown } | undefined
  let drawer: DrawerChoice = defaultHardware.drawer
  if (d === false) drawer = { kind: 'none' }
  else if (d && typeof d === 'object') {
    if (d.kind === 'none') drawer = { kind: 'none' }
    else if (d.kind === 'serial' && portOrEmpty(d.port) !== null) drawer = { kind: 'serial', port: portOrEmpty(d.port)!, baud: validBaud(d.baud) }
    else if (d.kind === 'printer') drawer = { kind: 'printer', pin: d.pin === 5 ? 5 : 2, pulseMs: d.pulseMs === 100 || d.pulseMs === 200 ? d.pulseMs : 50 }
  }

  const s = v?.display as { kind?: string; displayId?: unknown; port?: unknown; baud?: unknown; command?: unknown } | undefined
  let display: DisplayChoice = { kind: 'off' }
  if (s?.kind === 'screen' && Number.isSafeInteger(Number(s.displayId))) display = { kind: 'screen', displayId: Number(s.displayId) }
  else if (s?.kind === 'line' && portOrEmpty(s.port) !== null) display = { kind: 'line', port: portOrEmpty(s.port)!, baud: validBaud(s.baud), columns: 20, command: s.command === 'cd5220' ? 'cd5220' : 'escpos' }

  const scan = v?.scanner as Partial<ScannerSettings> | undefined
  const feed = Number(v?.feedLines)
  return {
    printer,
    columns: v?.columns === 32 || v?.columns === 42 ? v.columns : 48,
    autoPrint: v?.autoPrint !== false,
    cut: v?.cut === 'full' || v?.cut === 'none' ? v.cut : 'partial',
    feedLines: Number.isInteger(feed) && feed >= 0 && feed <= 8 ? feed : 4,
    codepage: v?.codepage === 'pc858' || v?.codepage === 'wpc1252' ? v.codepage : 'pc437',
    drawer,
    card: v?.card === 'off' ? 'off' : 'terminal',
    scanner: { stripPrefix: affix(scan?.stripPrefix), stripSuffix: affix(scan?.stripSuffix) },
    display,
    autoLock: v?.autoLock === 'after_sale' || v?.autoLock === 'idle_2' || v?.autoLock === 'idle_5' ? v.autoLock : 'off',
  }
}

// ---------- plain words for what went wrong ----------

// What Windows or the network said, turned into something a shopkeeper can act on.
// What someone typed in the "printer's address" box, as an address and a port. People paste
// "192.168.1.50:9100" or "http://192.168.1.50/": anything that cannot be part of an address is dropped
// (before v0.20.2 a single ":" made the whole printer choice invalid, and it was reset to "none").
export function parsePrinterAddress(text: string): { host: string; port: number } {
  const bare = String(text).trim().replace(/^[a-z]+:\/\//i, '').replace(/\/.*$/, '')
  const [first, second] = bare.split(':')
  const port = Number(second)
  return { host: (first ?? '').replace(/[^A-Za-z0-9.-]/g, '').slice(0, 253), port: second && Number.isInteger(port) && port > 0 && port < 65536 ? port : 9100 }
}

export function plainPrinterError(raw: string, printer: PrinterChoice): string {
  const message = String(raw || 'unknown problem').replace(/^Error: /, '')
  const code = Number(/\(error (\d+)\)/.exec(message)?.[1] ?? NaN)
  if (/Windows could not open the printer/i.test(message)) {
    const name = printer.kind === 'system' ? `"${printer.name}"` : 'the printer'
    if (code === 5) return `Windows would not let the till use ${name} (access denied). Ask whoever looks after this PC.`
    return `Windows could not open ${name}. Is it switched on and plugged in, and still listed in Windows (Settings, Printers & scanners)? Then choose it again in Setup.${Number.isNaN(code) ? '' : ` (Windows error ${code})`}`
  }
  if (/Windows could not (start|send)/i.test(message)) return `Windows opened the printer but could not send the receipt. Switch the printer off and on, then try again.${Number.isNaN(code) ? '' : ` (Windows error ${code})`}`
  return plainPortError(message) ?? message
}

// COM port problems, as .NET words them.
export function plainPortError(raw: string): string | null {
  const port = /COM\d+/i.exec(raw)?.[0]?.toUpperCase() ?? 'the port'
  if (/does not exist|could not find|cannot find/i.test(raw)) return `${port} was not found on this PC. Is the cable plugged in? Choose the port again in Setup.`
  if (/denied|in use|being used/i.test(raw)) return `${port} is being used by another program. Close any other till or printer software, then try again.`
  if (/timeout|timed out/i.test(raw)) return `Nothing on ${port} took the data within 3 seconds. Is it switched on? If it is, try a different speed in Setup.`
  if (/COM ports only work on Windows/i.test(raw)) return raw
  return null
}

// What Windows thinks of an installed printer (best effort: many receipt printers never tell Windows).
export function printerTrouble(state: { found?: unknown; offline?: unknown; status?: unknown; detected?: unknown }): string | null {
  if (state.found === false) return 'Windows no longer lists this printer. Choose it again in Setup.'
  const detected = Number(state.detected)
  if (state.offline === true || Number(state.status) === 7 || [4, 7, 8, 9].includes(detected)) {
    const why = detected === 4 ? 'out of paper' : detected === 7 ? 'open (the lid or door)' : detected === 8 ? 'jammed' : 'offline or out of paper'
    return `Windows says the printer is ${why}. The receipt is waiting in Windows and will print when the printer is ready. Check the paper, the lid, the power and the cable.`
  }
  return null
}
