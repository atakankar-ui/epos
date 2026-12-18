// Backing up the till's file, and putting a backup back.
// A backup is made after each Z report (at most one a day), or when asked in Setup. It never blocks
// selling or the Z report: a failure is kept as a message for Setup.
import { app, dialog, ipcMain, type BrowserWindow } from 'electron'
import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { basename, join } from 'node:path'
import { BACKUP_NAME, LocalDb } from './db'
import { RESTORE_WORD, type BackupInfo, type BackupStatus } from '../shared/backup'

export function registerBackup(getDb: () => LocalDb, reopen: (swap: () => void, undo: () => void) => void, getWindow: () => BrowserWindow | null): { afterZ: () => void } {
  const folder = join(app.getPath('userData'), 'backups')

  const status = (): BackupStatus => {
    const db = getDb()
    let count = 0
    try { count = readdirSync(folder).filter((name) => BACKUP_NAME.test(name)).length } catch { /* none yet */ }
    return { lastAt: db.getMeta('backup_last_at'), lastFile: db.getMeta('backup_last_file'), lastError: db.getMeta('backup_last_error') || null, copyDir: db.getMeta('backup_copy_dir') || null, folder, count }
  }

  function run(): void {
    const db = getDb()
    try {
      const file = db.backup(folder)
      db.setMeta('backup_last_at', new Date().toISOString())
      db.setMeta('backup_last_file', file)
      db.setMeta('backup_last_error', '')
      const copyDir = db.getMeta('backup_copy_dir')
      if (copyDir) {
        try {
          mkdirSync(copyDir, { recursive: true })
          copyFileSync(file, join(copyDir, basename(file)))
        } catch (err) {
          db.setMeta('backup_last_error', `The backup was made on this PC, but the copy to ${copyDir} failed (${(err as NodeJS.ErrnoException).code ?? (err as Error).message}). Is the USB stick plugged in?`)
        }
      }
    } catch (err) {
      try { db.setMeta('backup_last_error', `The backup could not be made: ${(err as Error).message}`) } catch { /* nothing more to do */ }
    }
  }

  const today = () => { const n = new Date(); return `till-${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}.sqlite` }

  const pick = async (kind: 'folder' | 'file'): Promise<string | null> => {
    const test = kind === 'folder' ? process.env.TILL_PICK_FOLDER : process.env.TILL_PICK_FILE // tests cannot press a Windows dialog
    if (test) return test
    const win = getWindow()
    const options: Electron.OpenDialogOptions = kind === 'folder'
      ? { title: 'Choose where to keep a second copy of each backup', properties: ['openDirectory', 'createDirectory'] }
      : { title: 'Choose the backup to put back', defaultPath: folder, properties: ['openFile'], filters: [{ name: 'Till backups', extensions: ['sqlite'] }] }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    return result.canceled || !result.filePaths[0] ? null : result.filePaths[0]
  }

  // Open a backup on its own to see what is in it. Throws if it is not a till file.
  const inspect = (file: string): BackupInfo => {
    let copy: LocalDb | null = null
    try {
      copy = new LocalDb(file, { readOnly: true })
      return { file, name: basename(file), ...copy.summary() }
    } catch {
      throw new Error('That file is not a till backup.')
    } finally {
      copy?.close()
    }
  }

  ipcMain.handle('backup:status', () => status())
  ipcMain.handle('backup:now', () => { run(); return status() })
  ipcMain.handle('backup:chooseCopy', async (_e, clear?: boolean) => {
    if (clear) getDb().setMeta('backup_copy_dir', '')
    else {
      const chosen = await pick('folder')
      if (chosen) { getDb().setMeta('backup_copy_dir', chosen); run() } // prove it works straight away
    }
    return status()
  })
  ipcMain.handle('backup:pickRestore', async () => {
    const file = await pick('file')
    return file ? inspect(file) : null
  })
  ipcMain.handle('backup:restore', (_e, file: string, typed: string) => {
    if (typed !== RESTORE_WORD) throw new Error(`Type ${RESTORE_WORD} to confirm.`)
    if (getDb().binding()) throw new Error('This till is connected to a shop. A backup can only be put back on a till that is not connected.')
    const source = String(file)
    if (!existsSync(source)) throw new Error('That backup file is no longer there.')
    inspect(source)
    const data = app.getPath('userData')
    const live = join(data, 'till.sqlite')
    // Prove the file works as a till before anything is swapped: open a copy the way the till itself
    // would (which also brings an older file up to date) and have SQLite check every page of it.
    const trial = join(data, 'restore-trial.sqlite')
    for (const extra of ['', '-wal', '-shm']) rmSync(trial + extra, { force: true })
    copyFileSync(source, trial)
    try {
      const copy = new LocalDb(trial)
      try { copy.check() } finally { copy.close() }
    } catch (err) {
      for (const extra of ['', '-wal', '-shm']) rmSync(trial + extra, { force: true })
      throw new Error(`That backup cannot be used: ${(err as Error).message}. Nothing on this till was changed.`)
    }
    for (const extra of ['-wal', '-shm']) rmSync(trial + extra, { force: true })
    // What is here now is moved aside, never deleted.
    const aside = join(data, `till-before-restore-${Date.now()}.sqlite`)
    let moved = false
    reopen(() => {
      if (existsSync(live)) { renameSync(live, aside); moved = true }
      for (const extra of ['-wal', '-shm']) rmSync(live + extra, { force: true })
      renameSync(trial, live)
    }, () => {
      rmSync(live, { force: true })
      if (moved) renameSync(aside, live)
    })
    getDb().afterRestore()
    // Start the screen again, as the till that was in the backup.
    setImmediate(() => { const win = getWindow(); if (win && !win.isDestroyed()) win.webContents.reload() })
  })

  return {
    // After a Z report: one backup a day, by itself.
    afterZ: () => { try { if (!existsSync(join(folder, today()))) run() } catch { /* never in the way of the Z report */ } },
  }
}
