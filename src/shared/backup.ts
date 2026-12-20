// Backups of the till's own file (every sale, receipt and report made on this PC).
export type BackupStatus = {
  lastAt: string | null // when the last backup was made
  lastFile: string | null
  lastError: string | null // why the last backup, or its second copy, failed
  copyDir: string | null // a second place every backup is also copied to (a USB stick, a OneDrive folder)
  folder: string // where backups are kept on this PC
  count: number
  background: boolean | null // was the last backup made away from the till's own work (the normal way)? null = none yet
}

// What a backup file holds, shown before it is put back.
export type BackupInfo = { file: string; name: string; shop: string | null; till: string | null; sales: number; newest: string | null }

export const RESTORE_WORD = 'RESTORE'

export type BackupApi = {
  status(): Promise<BackupStatus>
  now(): Promise<BackupStatus>
  chooseCopy(clear?: boolean): Promise<BackupStatus> // pick the second place (or stop using one)
  pickRestore(): Promise<BackupInfo | null> // choose a backup file to put back; null = cancelled
  restore(file: string, typed: string): Promise<void> // only when this PC is not connected to a shop
}
