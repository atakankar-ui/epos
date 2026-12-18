// Wrong PIN tries, remembered per staff member on this PC (in the screen's own storage, so they outlast
// closing the PIN pad and restarting the till). Five wrong tries lock that person's PIN for 30 seconds;
// each further five double the wait, up to 15 minutes. A correct PIN clears the count.
const KEY = 'till.pinTries'
const PER_LOCK = 5
const FIRST_LOCK_MS = 30_000
const MAX_LOCK_MS = 15 * 60_000

type Tries = { wrong: number; lockedUntil: number }
type Store = Record<string, Tries>

function load(): Store {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Store
    return value && typeof value === 'object' ? value : {}
  } catch {
    return {}
  }
}
function save(store: Store): void {
  try { localStorage.setItem(KEY, JSON.stringify(store)) } catch { /* storage full or unavailable: the count simply lasts for this run */ }
}

// How long the lock after `wrong` wrong tries lasts (0 = no lock yet).
export function lockMs(wrong: number): number {
  if (wrong < PER_LOCK || wrong % PER_LOCK !== 0) return 0
  return Math.min(MAX_LOCK_MS, FIRST_LOCK_MS * 2 ** (wrong / PER_LOCK - 1))
}

export function readPinTries(staffId: string): Tries {
  const t = load()[staffId]
  return t && Number.isFinite(t.wrong) && Number.isFinite(t.lockedUntil) ? t : { wrong: 0, lockedUntil: 0 }
}

export function noteWrongPin(staffId: string, now = Date.now()): Tries {
  const store = load()
  const wrong = readPinTries(staffId).wrong + 1
  const wait = lockMs(wrong)
  store[staffId] = { wrong, lockedUntil: wait ? now + wait : 0 }
  save(store)
  return store[staffId]
}

export function clearPinTries(staffId: string): void {
  const store = load()
  delete store[staffId]
  save(store)
}

export function lockWait(ms: number): string {
  const seconds = Math.max(1, Math.ceil(ms / 1000))
  return seconds < 90 ? `${seconds} seconds` : `${Math.ceil(seconds / 60)} minutes`
}
