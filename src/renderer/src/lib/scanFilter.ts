// A scan must never be mistaken for typing on a page that takes typed numbers: the payment page (where
// digits are cash handed over), the float and cash-count pads, and the PIN pad. Each of those pages runs
// its keys through this filter and ignores anything that arrives at scanner speed.
import { idleScan, scanKey, type Scan } from '../../../shared/scanner'

export type Filtered =
  // An ordinary key: handle it as typing. `begins` = it could be the first key of a scan, so remember
  // what the box held before it.
  | { kind: 'key'; begins: boolean; before?: Scan }
  // Part of a scan: do nothing with it. `confirmed` = this key proved it is a scan, so put the box back
  // to what it held before the burst began.
  | { kind: 'hold'; confirmed: boolean; before?: Scan }
  // The Enter or Tab that ended a scan.
  | { kind: 'scan'; scan: Scan; before?: Scan }

export function createScanFilter() {
  let state = idleScan
  return {
    reset(): void { state = idleScan },
    feed(event: KeyboardEvent): Filtered {
      // A key held down repeats faster than a person types, but it is not a scanner.
      if (event.repeat) { state = idleScan; return { kind: 'key', begins: false } }
      const step = scanKey(state, { key: event.key, t: event.timeStamp })
      state = step.state
      const before = step.before ? { before: step.before } : {}
      if (step.action === 'hold') return { kind: 'hold', confirmed: !!step.confirmed, ...before }
      if (step.action === 'scan') return { kind: 'scan', scan: step.scan!, ...before }
      return { kind: 'key', begins: !!step.begins, ...before }
    },
  }
}

export const SCAN_IGNORED = 'That was a scan, so it was ignored here. Nothing was added and no money was taken.'
