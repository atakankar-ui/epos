// The customer display: a second screen on the back of the till, or a two-line pole display on a COM
// port. The selling screen says what the customer should see (a CustomerView); this draws it.
// Nothing here can throw into a sale: every failure is kept as a message for Setup.
import { BrowserWindow, ipcMain, screen } from 'electron'
import { join } from 'node:path'
import type { LocalDb } from './db'
import { hardwareStats, readHardware, readShop } from './hardware'
import { writeToPort } from './printer'
import { cleanView, lineDisplayBytes, type CustomerView } from '../shared/customerView'
import type { DisplayInfo } from '../shared/hardware'

const LINE_EVERY_MS = 150 // at most one write to a two-line display in this time; the latest view wins
const FAKE_ID = 990001 // tests: a second screen that is not really there (TILL_FAKE_DISPLAY=1)

type Bounds = { x: number; y: number; width: number; height: number }

export function registerDisplay(getDb: () => LocalDb, getMainWindow: () => BrowserWindow | null): { refresh: () => void; close: () => void } {
  let current: CustomerView = { kind: 'idle', shopName: '' }
  let win: BrowserWindow | null = null
  let winOn: number | null = null
  let overlay: BrowserWindow | null = null // the 5-second "This is the customer screen"
  let problem: string | null = null
  const fake = !!process.env.TILL_FAKE_DISPLAY

  const config = () => readHardware(getDb()).display
  const idle = (): CustomerView => ({ kind: 'idle', shopName: readShop(getDb()).name })
  const note = (message: string | null) => { problem = message; hardwareStats.errors.display = message }

  const tillScreenId = (): number | null => {
    const main = getMainWindow()
    return main && !main.isDestroyed() ? screen.getDisplayMatching(main.getBounds()).id : null
  }

  function displays(): Array<DisplayInfo & { bounds: Bounds }> {
    const till = tillScreenId()
    const primary = screen.getPrimaryDisplay().id
    const list = screen.getAllDisplays().map((d, i) => ({
      id: d.id, label: d.label?.trim() || `Screen ${i + 1}`, width: d.size.width, height: d.size.height,
      primary: d.id === primary, tillScreen: d.id === till, bounds: d.bounds,
    }))
    if (fake) list.push({ id: FAKE_ID, label: 'Test screen', width: 800, height: 480, primary: false, tillScreen: false, bounds: { x: 0, y: 0, width: 800, height: 480 } })
    return list
  }

  // A frameless window that fills the chosen screen and can never take the keyboard: scans and keys
  // always go to the till's own window.
  function openOn(bounds: Bounds, view: () => CustomerView): BrowserWindow {
    const w = new BrowserWindow({
      ...bounds, frame: false, show: false, focusable: false, skipTaskbar: true, resizable: false, movable: false, minimizable: false,
      fullscreen: !fake, backgroundColor: '#2563eb', title: 'Customer display',
      webPreferences: { preload: join(__dirname, '../preload/customer.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, devTools: false },
    })
    w.setMenuBarVisibility(false)
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    w.webContents.on('will-navigate', (event) => event.preventDefault())
    w.webContents.on('ipc-message', (_event, channel) => { if (channel === 'customer:ready' && !w.isDestroyed()) w.webContents.send('customer:view', view()) })
    w.once('ready-to-show', () => { if (!w.isDestroyed()) w.showInactive() })
    if (process.env.ELECTRON_RENDERER_URL) void w.loadURL(`${process.env.ELECTRON_RENDERER_URL}/customer.html`)
    else void w.loadFile(join(__dirname, '../renderer/customer.html'))
    return w
  }

  function closeWindow(): void {
    const w = win
    win = null
    winOn = null
    if (w && !w.isDestroyed()) w.destroy()
  }

  // Make what is open match the setting: the right window on the right screen, or none.
  function refresh(): void {
    try {
      const choice = config()
      if (choice.kind !== 'screen') { closeWindow(); if (choice.kind === 'off') note(null); return }
      const target = displays().find((d) => d.id === choice.displayId)
      if (!target) { closeWindow(); return note('The customer screen chosen in Setup is not plugged in. The till carries on without it.') }
      if (target.tillScreen) { closeWindow(); return note("The screen chosen for customers is the till's own screen. Choose the other one in Setup.") }
      if (win && !win.isDestroyed() && winOn === target.id) return
      closeWindow()
      win = openOn(target.bounds, () => current)
      winOn = target.id
      win.on('closed', () => { if (winOn === target.id) { win = null; winOn = null } })
      note(null)
    } catch (err) {
      note((err as Error).message)
    }
  }

  // ---- the two-line display: throttled, the latest view wins ----
  let lineTimer: NodeJS.Timeout | null = null
  let lineDirty = false
  let lineBusy = false
  async function writeLine(): Promise<void> {
    const choice = config()
    if (choice.kind !== 'line' || lineBusy) return
    lineBusy = true
    lineDirty = false
    try {
      await writeToPort(choice.port, choice.baud, lineDisplayBytes(current, choice.command, choice.columns), 'display')
      note(null)
    } catch (err) {
      note((err as Error).message)
    }
    lineBusy = false
  }
  function queueLine(): void {
    lineDirty = true
    if (lineTimer) return
    void writeLine()
    lineTimer = setTimeout(() => { lineTimer = null; if (lineDirty) queueLine() }, LINE_EVERY_MS)
  }

  function show(view: CustomerView): void {
    current = view
    const choice = config()
    if (choice.kind === 'screen') {
      refresh()
      if (win && !win.isDestroyed()) win.webContents.send('customer:view', current)
    } else if (choice.kind === 'line') queueLine()
  }

  ipcMain.handle('display:show', (_e, view: unknown) => { try { show(cleanView(view)) } catch (err) { note((err as Error).message) } })
  ipcMain.handle('display:list', () => displays().map(({ bounds: _bounds, ...info }) => info))
  ipcMain.handle('display:status', () => ({ ok: problem === null, message: problem ?? (config().kind === 'off' ? 'No customer display is set up.' : 'The customer display is working.') }))
  ipcMain.handle('display:identify', (_e, id: number) => {
    const target = displays().find((d) => d.id === Number(id))
    if (!target) return
    if (overlay && !overlay.isDestroyed()) overlay.destroy()
    const w = openOn(target.bounds, () => ({ kind: 'identify' }))
    overlay = w
    setTimeout(() => { if (!w.isDestroyed()) w.destroy(); if (overlay === w) overlay = null }, 5000)
  })
  // Show a sample sale on the chosen display for 5 seconds, then go back to what was there.
  ipcMain.handle('display:test', async () => {
    const choice = config()
    if (choice.kind === 'off') return { ok: false, message: 'No customer display is set up.' }
    const was = current
    show({ kind: 'item', shopName: readShop(getDb()).name, line: { name: 'Test item', qty: 2, pence: 298 }, lines: [{ name: 'Test item', qty: 2, pence: 298 }], itemCount: 2, totalPence: 298 })
    await new Promise((r) => setTimeout(r, choice.kind === 'line' ? 400 : 100))
    setTimeout(() => show(was.kind === 'identify' ? idle() : was), 5000)
    return problem ? { ok: false, message: problem } : { ok: true, message: choice.kind === 'line' ? `Sent to ${choice.port}. The display should say "2x Test item" and "TOTAL £2.98" for 5 seconds.` : 'The customer screen should show a test item and a total of £2.98 for 5 seconds.' }
  })

  screen.on('display-added', refresh)
  screen.on('display-removed', refresh)
  screen.on('display-metrics-changed', refresh)

  // Show "Welcome" as soon as the till is up.
  current = idle()
  setTimeout(() => show(idle()), 1500)

  return {
    refresh: () => { refresh(); if (config().kind !== 'off') show(current.kind === 'idle' ? idle() : current) },
    close: () => { closeWindow(); if (overlay && !overlay.isDestroyed()) overlay.destroy(); if (lineTimer) clearTimeout(lineTimer) },
  }
}
