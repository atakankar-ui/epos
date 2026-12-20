// From v0.20.2 the till's storage refuses a sale or refund while no day is open. Tests that are not
// about trading days start one here, already sent, so it is not in the way of what they are testing.
import type { LocalDb } from '../../src/main/db'

export function startDay(db: LocalDb, id = 'test-day'): void {
  if (db.currentDay()) return
  db.openDay({ id, openedBy: null, floatPence: 0, at: '2026-01-01T08:00:00.000Z' })
  db.markOtherSynced(`open:${id}`)
}
