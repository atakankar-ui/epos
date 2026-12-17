// The equipment check's memory (local meta "equipment_check") and its report.
import { app, ipcMain } from 'electron'
import { mkdir, writeFile } from 'node:fs/promises'
import { release, version } from 'node:os'
import { join } from 'node:path'
import type { LocalDb } from './db'
import { hardwareStats, readHardware, readShop } from './hardware'
import { allAnswered, emptyCheck, equipmentReport, validCheck, type EquipmentCheck } from '../shared/equipment'

export function registerEquipment(getDb: () => LocalDb): void {
  const read = (): EquipmentCheck => {
    try {
      const raw = getDb().getMeta('equipment_check')
      return raw ? validCheck(JSON.parse(raw)) : emptyCheck
    } catch {
      return emptyCheck
    }
  }

  const lines = (link: string): string[] => {
    const db = getDb()
    const state = db.getState()
    return equipmentReport({
      check: read(), at: new Date().toISOString(),
      shopName: readShop(db).name, tillName: state.binding?.tillName ?? 'Till',
      tillVersion: app.getVersion(), windows: `${version()} (${release()})`,
      hardware: readHardware(db), drawerMs: hardwareStats.drawerMs, printMs: hardwareStats.printMs, errors: { ...hardwareStats.errors },
      link: ['Online', 'Offline', 'Sign-in needed'].includes(link) ? link : 'Unknown', waiting: state.waiting, lastSentAt: state.lastSentAt,
    })
  }

  ipcMain.handle('equipment:get', () => read())
  ipcMain.handle('equipment:save', (_e, value: unknown) => {
    const check = validCheck(value)
    // "Completed" means every step has an answer; the date is when that last became true.
    const done: EquipmentCheck = { ...check, completedAt: allAnswered(check) ? check.completedAt ?? new Date().toISOString() : null }
    getDb().setMeta('equipment_check', JSON.stringify(done))
    return done
  })
  ipcMain.handle('equipment:report', (_e, link: string) => lines(String(link)))
  ipcMain.handle('equipment:saveReport', async (_e, link: string) => {
    const folder = process.env.TILL_REPORT_DIR || app.getPath('desktop')
    await mkdir(folder, { recursive: true })
    const file = join(folder, `Till equipment report ${new Date().toISOString().slice(0, 10)}.txt`)
    await writeFile(file, lines(String(link)).join('\r\n') + '\r\n', 'utf8')
    return file
  })
}
