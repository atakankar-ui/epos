// Automatic updates. The till looks at its GitHub releases page for a newer version, downloads it
// quietly in the background and puts it in when the till is next closed (or straight away, if someone
// presses the button in Setup or on the Start the day page). Nothing here can get in the way of selling:
// every failure is kept as a message for Setup and tried again later.
import { app, ipcMain } from 'electron'
import electronUpdater from 'electron-updater'
import type { UpdateState } from '../shared/updates'

const FIRST_CHECK_MS = 20_000
const CHECK_EVERY_MS = 4 * 60 * 60_000

export function registerUpdates(): void {
  // TILL_FAKE_UPDATE lets the tests show the screens without a real download.
  const fake = process.env.TILL_FAKE_UPDATE
  let current: UpdateState = fake ? { state: 'ready', version: fake }
    : app.isPackaged && process.platform === 'win32' ? { state: 'idle', checkedAt: null }
      : { state: 'off', reason: 'Updates only run on an installed till.' }
  let checkedAt: string | null = null
  const live = current.state !== 'off' && !fake
  const { autoUpdater } = electronUpdater

  const plain = (err: unknown): string => {
    const message = String((err as Error)?.message ?? err)
    return /ENOTFOUND|ECONNREFUSED|ETIMEDOUT|ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|net::/i.test(message) ? 'No internet. The till will look again later.'
      : /404|latest\.yml/i.test(message) ? 'No update information was found on the releases page.'
        : message.split('\n')[0].slice(0, 200)
  }

  const check = async (): Promise<UpdateState> => {
    if (!live || current.state === 'checking' || current.state === 'downloading' || current.state === 'ready') return current
    current = { state: 'checking' }
    try {
      await autoUpdater.checkForUpdates()
    } catch (err) {
      current = { state: 'error', message: plain(err), checkedAt }
    }
    return current
  }

  if (live) {
    autoUpdater.autoDownload = true
    autoUpdater.autoInstallOnAppQuit = true
    autoUpdater.allowDowngrade = false
    autoUpdater.on('update-not-available', () => { checkedAt = new Date().toISOString(); current = { state: 'idle', checkedAt } })
    autoUpdater.on('update-available', (info) => { checkedAt = new Date().toISOString(); current = { state: 'downloading', version: info.version, percent: 0 } })
    autoUpdater.on('download-progress', (p) => { if (current.state === 'downloading') current = { ...current, percent: Math.round(p.percent) } })
    autoUpdater.on('update-downloaded', (info) => { current = { state: 'ready', version: info.version } })
    autoUpdater.on('error', (err) => { current = { state: 'error', message: plain(err), checkedAt } })
    setTimeout(() => void check(), FIRST_CHECK_MS)
    setInterval(() => void check(), CHECK_EVERY_MS)
  }

  ipcMain.handle('updates:status', () => current)
  ipcMain.handle('updates:check', () => check())
  ipcMain.handle('updates:install', () => {
    if (current.state !== 'ready') return false
    // Silent, and open the till again afterwards. Sales waiting to be sent are in the till's own file and are untouched.
    if (live) setImmediate(() => autoUpdater.quitAndInstall(true, true))
    return true
  })
}
