// The Windows program. It opens one window and shows the till screen in it.
// Later phases add the local database, the receipt printer and the cash drawer here.
import { app, BrowserWindow, ipcMain, Menu, shell } from 'electron'
import { basename, join } from 'node:path'
import { existsSync, renameSync } from 'node:fs'
import { LocalDb } from './db'
import { registerHardware } from './hardware'
import { registerDisplay } from './display'
import { registerEquipment } from './equipment'
import { registerBackup } from './backup'
import { blockedKey } from '../shared/keys'
import type { Binding, ParkedSale } from '../shared/local'
import type { Product } from '../shared/products'
import type { SaleDraft } from '../shared/sale'
import type { RefundDraft } from '../shared/refund'
import type { AuditRow } from '../shared/audit'
import type { Staff } from '../shared/staff'
import type { Offer } from '../shared/offers'
import type { QuickButton } from '../shared/buttons'
import type { Pack } from '../shared/packs'
import { registerUpdates } from './updater'
import { startWindowsHelper, stopWindowsHelper } from './printer'

let mainWindow: BrowserWindow | null = null

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1024,
    minHeight: 700,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#0f172a',
    title: 'Till',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      // The screen cannot touch the PC directly; it must ask through the preload bridge.
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // On an installed till the developer tools do not exist at all: from them anyone at the keyboard
      // could open the drawer or rewrite the staff list with no PIN.
      devTools: !app.isPackaged,
    },
  })

  mainWindow = win
  // When the till's own window closes, the customer screen goes with it, so the program can end.
  win.on('closed', () => { if (mainWindow === win) mainWindow = null; customerDisplay?.close() })

  win.once('ready-to-show', () => {
    if (app.isPackaged) win.maximize() // an installed till fills the screen; F11 makes it truly full-screen
    win.show()
  })
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'F11') win.setFullScreen(!win.isFullScreen())
    // Keys that would reload the page (throwing the basket away with no void entry), close the till, zoom
    // it or open the developer tools do nothing on an installed till. F11 (full screen) is the only one kept.
    if (app.isPackaged && blockedKey(input)) event.preventDefault()
  })

  // Links never open inside the till window.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event) => event.preventDefault())

  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

ipcMain.handle('app:info', () => ({
  version: app.getVersion(),
  platform: process.platform,
  startProblem,
}))

// Only one copy of the till may run on a PC: two would fight over the same sales file.
if (!app.requestSingleInstanceLock()) app.quit()

let db: LocalDb
let customerDisplay: ReturnType<typeof registerDisplay> | null = null

// If the till's own file cannot be opened (a bad disk, a power cut on cheap hardware), it is moved aside,
// never deleted, and the till starts on a fresh file and says so. Before v0.20.1 the till then started
// with no window at all.
let startProblem: string | null = null
function openTillFile(file: string): LocalDb {
  try {
    return new LocalDb(file)
  } catch (err) {
    const aside = join(app.getPath('userData'), `till-damaged-${Date.now()}.sqlite`)
    try {
      if (existsSync(file)) renameSync(file, aside)
      for (const extra of ['-wal', '-shm']) if (existsSync(file + extra)) renameSync(file + extra, aside + extra)
    } catch { /* if it cannot even be moved, the fresh open below fails too and is reported */ }
    startProblem = `The till's own file of sales could not be opened (${(err as Error).message}). It has been set aside as ${basename(aside)}, not deleted. This till is now empty: put the newest backup back with "Restore this till from a backup" below, and tell Atakan.`
    return new LocalDb(file)
  }
}

function registerLocalStorage(): void {
  const file = join(app.getPath('userData'), 'till.sqlite')
  db = openTillFile(file)
  // Putting a backup back: close the file, swap it, open it again. Everything else asks for `db` afresh each time.
  const backups = registerBackup(() => db, (swap, undo) => {
    db.close()
    try {
      swap()
      db = new LocalDb(file)
    } catch (err) {
      // The file put in place would not open: put back what was there, and say why.
      try { undo() } catch { /* nothing more can be done here */ }
      db = openTillFile(file)
      throw err
    }
    startProblem = null
  }, () => mainWindow)
  ipcMain.handle('local:getState', () => db.getState())
  ipcMain.handle('local:bind', (_e, binding: Binding) => db.bind(binding))
  ipcMain.handle('local:unbind', () => db.unbind())
  ipcMain.handle('local:getProducts', () => db.getProducts())
  ipcMain.handle('local:replaceProducts', (_e, products: Product[]) => db.replaceProducts(products))
  ipcMain.handle('local:upsertProduct', (_e, product: Product) => db.upsertProduct(product))
  ipcMain.handle('local:saveSale', (_e, draft: SaleDraft) => {
    const record = db.saveSale(draft)
    return { receiptNo: record.sale.receipt_no, saleId: record.sale.id }
  })
  ipcMain.handle('local:pendingSales', (_e, limit: number, force?: boolean) => db.pendingSales(limit, !!force))
  ipcMain.handle('local:markSynced', (_e, id: string) => db.markSynced(id))
  ipcMain.handle('local:markRefused', (_e, id: string, reason: string) => db.markRefused(id, reason))
  ipcMain.handle('local:getStaff', () => db.getStaff())
  ipcMain.handle('local:setStaff', (_e, staff: Staff[]) => db.setStaff(staff))
  ipcMain.handle('local:logAudit', (_e, row: AuditRow) => db.logAudit(row))
  ipcMain.handle('local:saveRefund', (_e, draft: RefundDraft) => {
    const record = db.saveRefund(draft)
    return { receiptNo: record.refund.receipt_no, refundId: record.refund.id }
  })
  ipcMain.handle('local:findSale', (_e, receiptNo: string) => db.findSale(receiptNo))
  ipcMain.handle('local:recentSales', (_e, limit: number) => db.recentSales(limit))
  ipcMain.handle('local:refundedHere', (_e, saleId: string, onlyUnsent: boolean) => db.refundedHere(saleId, !!onlyUnsent))
  ipcMain.handle('local:pendingOther', (_e, limit: number, onlyDayOpens?: boolean, force?: boolean) => db.pendingOther(limit, !!onlyDayOpens, !!force))
  ipcMain.handle('local:dayForRepair', (_e, dayId: string) => db.dayForRepair(dayId))
  ipcMain.handle('local:currentDay', () => db.currentDay())
  ipcMain.handle('local:openDay', (_e, input: Parameters<LocalDb['openDay']>[0]) => db.openDay(input))
  ipcMain.handle('local:closeDay', (_e, input: Parameters<LocalDb['closeDay']>[0]) => {
    const day = db.closeDay(input)
    setImmediate(() => backups.afterZ()) // after the Z report is safely saved, never before
    return day
  })
  ipcMain.handle('local:dayData', (_e, dayId: string) => db.dayData(dayId))
  ipcMain.handle('local:listDays', (_e, limit: number) => db.listDays(limit))
  ipcMain.handle('local:topProductIds', (_e, limit: number) => db.topProductIds(limit))
  ipcMain.handle('local:getButtons', () => db.getButtons())
  ipcMain.handle('local:setButtons', (_e, buttons: QuickButton[]) => db.setButtons(Array.isArray(buttons) ? buttons : []))
  ipcMain.handle('local:getOffers', () => db.getOffers())
  ipcMain.handle('local:setOffers', (_e, offers: Offer[]) => db.setOffers(Array.isArray(offers) ? offers : []))
  ipcMain.handle('local:getPacks', () => db.getPacks())
  ipcMain.handle('local:setPacks', (_e, packs: Pack[]) => db.setPacks(Array.isArray(packs) ? packs : []))
  ipcMain.handle('local:getScale', () => { const v = db.getMeta('scale'); return v === 'price4' || v === 'price5' ? v : 'off' })
  ipcMain.handle('local:setScale', (_e, format: string) => db.setMeta('scale', format === 'price4' || format === 'price5' ? format : 'off'))
  ipcMain.handle('local:getParked', () => db.getParked())
  ipcMain.handle('local:setParked', (_e, parked: ParkedSale[]) => db.setParked(Array.isArray(parked) ? parked.slice(0, 20) : []))
  ipcMain.handle('local:markOtherSynced', (_e, id: string) => db.markOtherSynced(id))
  ipcMain.handle('local:markOtherRefused', (_e, id: string, reason: string) => db.markOtherRefused(id, reason))
  registerEquipment(() => db)
  customerDisplay = registerDisplay(() => db, () => mainWindow)
  registerHardware(() => db, () => mainWindow ?? undefined, () => customerDisplay?.refresh())
}

void app.whenReady().then(() => {
  // No menu bar on an installed till: Electron's default one carries Reload, Close, Zoom and "Toggle
  // Developer Tools", each with a keyboard shortcut.
  if (app.isPackaged) Menu.setApplicationMenu(null)
  registerLocalStorage()
  startWindowsHelper(join(app.getPath('userData'), 'helper'))
  registerUpdates()
  createWindow()
  app.on('activate', () => {
    if (!mainWindow) createWindow()
  })
})

app.on('second-instance', () => mainWindow?.focus())
app.on('will-quit', () => { stopWindowsHelper(); db?.close() })

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
