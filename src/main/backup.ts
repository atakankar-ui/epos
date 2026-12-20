// Backing up the till's file, and putting a backup back.
// A backup is made after every Z report, or when asked in Setup (one file per day: a later backup the
// same day replaces the earlier one, so it always holds the last Z). The copying is done away from the
// till's own work, so it never holds up selling, the Z report or its printing; a failure is kept as a
// message for Setup and the Start the day page.
import { app, dialog, ipcMain, type BrowserWindow } from 'electron'
import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { copyFile, mkdir, rename, rm } from 'node:fs/promises'
import { Worker } from 'node:worker_threads'
import { basename, join } from 'node:path'
import { BACKUP_NAME, LocalDb, backupName, thinBackups } from './db'
import { RESTORE_WORD, type BackupInfo, type BackupStatus } from '../shared/backup'

export function registerBackup(getDb: () => LocalDb, reopen: (swap: () => void, undo: () => void) => void, getWindow: () => BrowserWindow | null): { afterZ: () => void } {
  const folder = join(app.getPath('userData'), 'backups')

  const status = (): BackupStatus => {
    const db = getDb()
    let count = 0
    try { count = readdirSync(folder).filter((name) => BACKUP_NAME.test(name)).length } catch { /* none yet */ }
    return { lastAt: db.getMeta('backup_last_at'), lastFile: db.getMeta('backup_last_file'), lastError: db.getMeta('backup_last_error') || null, copyDir: db.getMeta('backup_copy_dir') || null, folder, count, background: db.getMeta('backup_last_way') === null ? null : db.getMeta('backup_last_way') === 'background' }
  }

  // SQLite's own tidy copy ("VACUUM INTO"), made on a second thread with its own hold on the file: a
  // year of sales takes a few seconds to copy, and the till must not freeze for them.
  const copyAway = (file: string, part: string): Promise<void> => new Promise((resolve, reject) => {
    const code = "const { workerData } = require('node:worker_threads'); const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(workerData.file); try { db.prepare('vacuum into ?').run(workerData.part) } finally { db.close() }"
    const worker = new Worker(code, { eval: true, workerData: { file, part } })
    worker.once('error', reject)
    worker.once('exit', (exitCode) => (exitCode === 0 ? resolve() : reject(new Error(`the copy stopped (${exitCode})`))))
  })

  let running: Promise<void> | null = null
  async function make(): Promise<void> {
    const db = getDb()
    try {
      mkdirSync(folder, { recursive: true })
      const file = join(folder, backupName())
      const part = `${file}.part`
      rmSync(part, { force: true })
      try {
        await copyAway(db.file, part)
        renameSync(part, file) // only a finished copy ever carries a backup's name
        thinBackups(folder)
        db.setMeta('backup_last_way', 'background')
      } catch (err) {
        rmSync(part, { force: true })
        if (getDb() !== db) throw err // the till's file was swapped meanwhile (a restore): leave it
        db.backup(folder) // the plain way, on the till's own thread
        db.setMeta('backup_last_way', 'plain')
      }
      db.setMeta('backup_last_at', new Date().toISOString())
      db.setMeta('backup_last_file', file)
      db.setMeta('backup_last_error', '')
      const copyDir = db.getMeta('backup_copy_dir')
      if (copyDir) {
        const second = join(copyDir, basename(file))
        try {
          await mkdir(copyDir, { recursive: true })
          await rm(`${second}.part`, { force: true })
          await copyFile(file, `${second}.part`)
          await rename(`${second}.part`, second)
          thinBackups(copyDir) // the second place keeps the newest 14 too, so a USB stick does not fill up
        } catch (err) {
          db.setMeta('backup_last_error', `The backup was made on this PC, but the copy to ${copyDir} failed (${(err as NodeJS.ErrnoException).code ?? (err as Error).message}). Is the USB stick plugged in?`)
        }
      }
    } catch (err) {
      try { db.setMeta('backup_last_error', `The backup could not be made: ${(err as Error).message}`) } catch { /* nothing more to do */ }
    }
  }
  // One at a time: a second request while one is being made waits for it, then makes its own.
  function run(): Promise<void> {
    const next = (running ?? Promise.resolve()).then(make)
    const mine: Promise<void> = next.finally(() => { if (running === mine) running = null })
    running = mine
    return mine
  }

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
  ipcMain.handle('backup:now', async () => { await run(); return status() })
  ipcMain.handle('backup:chooseCopy', async (_e, clear?: boolean) => {
    if (clear) getDb().setMeta('backup_copy_dir', '')
    else {
      const chosen = await pick('folder')
      if (chosen) { getDb().setMeta('backup_copy_dir', chosen); await run() } // prove it works straight away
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
    // After every Z report, by itself. (It used to be skipped when a backup had already been made that
    // day, so a backup made by hand at lunchtime meant the evening's Z was not in any backup.)
    afterZ: () => { void run().catch(() => undefined) },
  }
}
