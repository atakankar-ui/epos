// The receipt printer and cash drawer, as the screen is allowed to use them.
import { app, ipcMain, type BrowserWindow } from 'electron'
import type { LocalDb } from './db'
import { installedPrinterTrouble, listPorts, sendToPrinter, writeToPort } from './printer'
import { drawerKick, drawerOnly, toEscPos, toText, type PrintOptions, type ReceiptLine } from '../shared/escpos'
import { buildReceipt, buildRefundReceipt, testReceipt, type ShopDetails } from '../shared/receipt'
import { defaultHardware, validHardware, type HardwareConfig, type PrintResult } from '../shared/hardware'

// How the equipment last behaved, for the equipment report. Kept in memory: it is about this run of the till.
export type HardwareStats = {
  drawerMs: number | null // how long the last drawer command took
  printMs: number | null // how long the last print job took to hand over
  errors: { printer: string | null; drawer: string | null; display: string | null }
}
export const hardwareStats: HardwareStats = { drawerMs: null, printMs: null, errors: { printer: null, drawer: null, display: null } }

export function readHardware(db: LocalDb): HardwareConfig {
  const raw = db.getMeta('hardware')
  try {
    return raw ? validHardware(JSON.parse(raw)) : defaultHardware
  } catch {
    return defaultHardware
  }
}

export function readShop(db: LocalDb): ShopDetails {
  const raw = db.getMeta('shop_details')
  const saved = raw ? (JSON.parse(raw) as Partial<ShopDetails>) : {}
  return {
    name: saved.name?.trim() || db.binding()?.orgName || 'Shop',
    address: saved.address ?? null,
    vatNumber: saved.vatNumber ?? null,
    footer: saved.footer ?? null,
  }
}

const printOptions = (c: HardwareConfig): PrintOptions => ({ cut: c.cut, feedLines: c.feedLines, codepage: c.codepage })

export function connectionWords(c: HardwareConfig): string {
  return c.printer.kind === 'system' ? 'USB / Windows' : c.printer.kind === 'network' ? 'Network' : c.printer.kind === 'serial' ? `${c.printer.port} at ${c.printer.baud}` : 'None'
}

// Can this till open a drawer at all? A drawer on the printer needs a printer.
export const hasDrawer = (c: HardwareConfig): boolean => c.drawer.kind === 'serial' || (c.drawer.kind === 'printer' && c.printer.kind !== 'none')

// Print one job, timing it and remembering the last problem.
export async function printJob(c: HardwareConfig, lines: ReceiptLine[]): Promise<void> {
  const began = Date.now()
  try {
    await sendToPrinter(c.printer, toEscPos(lines, c.columns, printOptions(c)))
    hardwareStats.printMs = Date.now() - began
    hardwareStats.errors.printer = null
  } catch (err) {
    hardwareStats.errors.printer = (err as Error).message
    throw err
  }
}

// The drawer's own small job. It never waits for a receipt.
export async function openDrawer(c: HardwareConfig): Promise<void> {
  const began = Date.now()
  try {
    if (c.drawer.kind === 'none') throw new Error('No cash drawer is set up on this till. Say where it is plugged in, in Setup.')
    if (c.drawer.kind === 'serial') await writeToPort(c.drawer.port, c.drawer.baud, Uint8Array.from(drawerKick()))
    else await sendToPrinter(c.printer, drawerOnly(c.drawer.pin, c.drawer.pulseMs))
    hardwareStats.drawerMs = Date.now() - began
    hardwareStats.errors.drawer = null
  } catch (err) {
    hardwareStats.errors.drawer = (err as Error).message
    throw err
  }
}

export function registerHardware(getDb: () => LocalDb, getWindow: () => BrowserWindow | undefined, onChanged: () => void = () => undefined): void {
  const config = (): HardwareConfig => readHardware(getDb())
  const shop = (): ShopDetails => readShop(getDb())
  const tillName = () => getDb().binding()?.tillName ?? 'Till'

  const receiptLines = (saleId: string, copy: boolean, gift = false): ReceiptLine[] => {
    const record = getDb().getSale(String(saleId))
    if (!record) throw new Error('That sale is not on this till.')
    return buildReceipt({ record, shop: shop(), tillName: tillName(), copy, gift })
  }

  // A printing problem is reported, never thrown: it must not get in the way of a sale.
  const attempt = async (work: () => Promise<{ printed: boolean; drawer: boolean }>, part?: 'printer' | 'drawer'): Promise<PrintResult> => {
    try {
      return { ok: true, ...(await work()) }
    } catch (err) {
      return { ok: false, message: (err as Error).message, ...(part ? { part } : {}) }
    }
  }

  // After a sale or a refund is saved: the drawer first, as its own job, so it opens at once even when
  // the receipt is long or the printer is slow. Then the receipt. Neither can undo what was saved.
  const drawerThenPrint = async (c: HardwareConfig, wantsDrawer: boolean, lines: () => ReceiptLine[]): Promise<PrintResult> => {
    let drawer = false
    let failed: { message: string; part: 'printer' | 'drawer' } | null = null
    if (wantsDrawer && hasDrawer(c)) {
      try { await openDrawer(c); drawer = true } catch (err) { failed = { message: (err as Error).message, part: 'drawer' } }
    }
    let printed = false
    if (c.autoPrint && c.printer.kind !== 'none') {
      try { await printJob(c, lines()); printed = true } catch (err) { failed = { message: (err as Error).message, part: 'printer' } }
    }
    return failed ? { ok: false, ...failed } : { ok: true, printed, drawer }
  }

  ipcMain.handle('hardware:getConfig', () => config())
  ipcMain.handle('hardware:setConfig', (_e, value: unknown) => { getDb().setMeta('hardware', JSON.stringify(validHardware(value))); onChanged() })
  ipcMain.handle('hardware:patchConfig', (_e, patch: unknown) => {
    const next = validHardware({ ...config(), ...(patch && typeof patch === 'object' ? patch : {}) })
    getDb().setMeta('hardware', JSON.stringify(next))
    onChanged() // the customer display follows its setting straight away
    return next
  })
  ipcMain.handle('hardware:listPrinters', async () => {
    const printers = (await getWindow()?.webContents.getPrintersAsync()) ?? []
    return printers.map((p) => p.name)
  })
  ipcMain.handle('hardware:listPorts', () => listPorts())
  ipcMain.handle('hardware:getShopDetails', () => shop())
  ipcMain.handle('hardware:setShopDetails', (_e, d: ShopDetails) => getDb().setMeta('shop_details', JSON.stringify({
    name: String(d?.name ?? '').slice(0, 80),
    address: d?.address ? String(d.address).slice(0, 300) : null,
    vatNumber: d?.vatNumber ? String(d.vatNumber).slice(0, 30) : null,
    footer: d?.footer ? String(d.footer).slice(0, 300) : null,
  })))
  ipcMain.handle('hardware:receiptText', (_e, saleId: string, gift?: boolean) => toText(receiptLines(saleId, false, !!gift), config().columns))

  ipcMain.handle('hardware:afterSale', async (_e, saleId: string) => {
    try {
      const record = getDb().getSale(String(saleId))
      if (!record) throw new Error('That sale is not on this till.')
      const wantsDrawer = record.payments.some((p) => p.method === 'cash') || !!record.cashbackPence // cashback is handed over from the drawer
      return await drawerThenPrint(config(), wantsDrawer, () => receiptLines(saleId, false))
    } catch (err) {
      return { ok: false, message: (err as Error).message } satisfies PrintResult
    }
  })

  ipcMain.handle('hardware:printReceipt', (_e, saleId: string, copy: boolean, gift?: boolean) => attempt(async () => {
    await printJob(config(), receiptLines(saleId, !!copy && !gift, !!gift))
    return { printed: true, drawer: false }
  }))

  const refundLines = (refundId: string): ReceiptLine[] => {
    const record = getDb().getRefund(String(refundId))
    if (!record) throw new Error('That refund is not on this till.')
    return buildRefundReceipt({ record, shop: shop(), tillName: tillName() })
  }

  ipcMain.handle('hardware:afterRefund', async (_e, refundId: string) => {
    try {
      const wantsDrawer = getDb().getRefund(String(refundId))?.refund.method === 'cash' // a card refund needs no drawer
      return await drawerThenPrint(config(), wantsDrawer, () => refundLines(refundId))
    } catch (err) {
      return { ok: false, message: (err as Error).message } satisfies PrintResult
    }
  })

  ipcMain.handle('hardware:printRefund', (_e, refundId: string) => attempt(async () => {
    await printJob(config(), refundLines(refundId))
    return { printed: true, drawer: false }
  }))

  ipcMain.handle('hardware:printLines', (_e, lines: ReceiptLine[]) => attempt(async () => {
    if (!Array.isArray(lines) || lines.length > 400) throw new Error('That is not something the till can print.')
    const safe: ReceiptLine[] = lines.map((l) => (l?.kind === 'pair'
      ? { kind: 'pair', left: String(l.left).slice(0, 200), right: String(l.right).slice(0, 60), bold: !!l.bold, big: !!l.big }
      : l?.kind === 'text' ? { kind: 'text', text: String(l.text).slice(0, 200), align: l.align, bold: !!l.bold, big: !!l.big }
        : l?.kind === 'rule' ? { kind: 'rule' } : { kind: 'blank' }))
    await printJob(config(), safe)
    return { printed: true, drawer: false }
  }))

  ipcMain.handle('hardware:testPrint', () => attempt(async () => {
    const c = config()
    await printJob(c, testReceipt(shop(), tillName(), { columns: c.columns, cut: c.cut, feedLines: c.feedLines, codepage: c.codepage, version: app.getVersion(), connection: connectionWords(c) }))
    // Only here, where someone is standing at the printer: ask Windows whether it thinks the printer is ready.
    const trouble = await installedPrinterTrouble(c.printer)
    if (trouble) { hardwareStats.errors.printer = trouble; throw new Error(trouble) }
    return { printed: true, drawer: false }
  }, 'printer'))

  ipcMain.handle('hardware:testDrawer', () => attempt(async () => {
    await openDrawer(config())
    return { printed: false, drawer: true }
  }, 'drawer'))
}
