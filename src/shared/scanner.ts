// Telling a barcode scan from typing. A USB scanner is a keyboard that types very fast and then
// presses Enter (or Tab, or nothing). Pure: it is fed keys with the time each arrived, so it can be
// tested with no scanner.
//
//   - Keys arriving less than 35 ms apart, 6 or more in a row, are a scan.
//   - A scan may end in Enter or Tab, or just stop.
//   - Inside a scan letters and "-" count as well as digits (Code 128 shelf labels), up to 32 characters.
//   - A leading symbology id such as "]E0", and any prefix or suffix set for this PC, are stripped.
import type { ScannerSettings } from './hardware'

export const SCAN_GAP_MS = 35 // faster than any person types
export const SCAN_MIN = 6
export const SCAN_MAX = 32
// Once a scan is under way a hiccup this long is still the same scan; a longer silence ends it.
export const SCAN_IDLE_MS = 80

export type ScanKey = { key: string; t: number } // key as in KeyboardEvent.key, t in milliseconds

export type Scan = {
  raw: string // exactly what arrived
  code: string // with the symbology id, prefix and suffix taken off
  ending: 'Enter' | 'Tab' | 'none'
  msPerKey: number
  valid: boolean // only digits, letters and "-", and not too long
}

export type ScanState = { chars: string; first: number; last: number; inFlight: boolean }
export const idleScan: ScanState = { chars: '', first: 0, last: 0, inFlight: false }

export type ScanStep = {
  state: ScanState
  // A Tab that came at scanner speed after a code too short to be recognised as a scan (a 4-digit shelf
  // label, say): treat it as the Enter it stands for.
  endsShort?: boolean
  // An earlier scan that ended by going quiet, finished off by this key arriving.
  before?: Scan
  //   pass  an ordinary key: handle it as typing. `begins` = it may be the first key of a scan, so
  //         remember what the screen looked like now.
  //   hold  part of a scan: swallow it. `confirmed` = this is the key that proved it is a scan, so put
  //         back anything the earlier keys of the burst changed.
  //   scan  the key that ended a scan: swallow it and use `scan`.
  action: 'pass' | 'hold' | 'scan'
  begins?: boolean
  confirmed?: boolean
  scan?: Scan
}

const noAffix: ScannerSettings = { stripPrefix: '', stripSuffix: '' }

export function cleanCode(raw: string, settings: ScannerSettings = noAffix): string {
  let code = raw.replace(/^\][A-Za-z][0-9A-Za-z]/, '') // "]E0": which kind of barcode it was
  if (settings.stripPrefix && code.startsWith(settings.stripPrefix)) code = code.slice(settings.stripPrefix.length)
  if (settings.stripSuffix && code.endsWith(settings.stripSuffix)) code = code.slice(0, -settings.stripSuffix.length)
  return code
}

function finish(state: ScanState, ending: Scan['ending'], settings: ScannerSettings): Scan {
  const code = cleanCode(state.chars, settings)
  const count = state.chars.length
  return {
    raw: state.chars, code, ending,
    msPerKey: count > 1 ? Math.round(((state.last - state.first) / (count - 1)) * 10) / 10 : 0,
    valid: /^[0-9A-Za-z-]+$/.test(code) && code.length <= SCAN_MAX,
  }
}

// A scan that stopped with no ending key is taken as finished once it has been quiet long enough.
export function flushScan(state: ScanState, now: number, settings: ScannerSettings = noAffix): { state: ScanState; scan?: Scan } {
  if (state.inFlight && now - state.last >= SCAN_IDLE_MS) return { state: idleScan, scan: finish(state, 'none', settings) }
  return { state }
}

export function scanKey(state: ScanState, input: ScanKey, settings: ScannerSettings = noAffix): ScanStep {
  const { key, t } = input
  const flushed = flushScan(state, t, settings)
  const before = flushed.scan
  state = flushed.state
  const gap = t - state.last
  // The first keys must arrive at scanner speed. After three of them a short hiccup (a busy USB port)
  // is forgiven, so one barcode is not split in two.
  const sameBurst = state.chars.length > 0 && gap < (state.inFlight || state.chars.length >= 3 ? SCAN_IDLE_MS : SCAN_GAP_MS)
  const withBefore = (step: ScanStep): ScanStep => (before ? { ...step, before } : step)

  if (key === 'Enter' || key === 'Tab') {
    if (state.inFlight && sameBurst) return withBefore({ state: idleScan, action: 'scan', scan: finish(state, key, settings) })
    return withBefore({ state: idleScan, action: 'pass', ...(key === 'Tab' && sameBurst && state.chars.length >= 2 ? { endsShort: true } : {}) })
  }
  if (key.length !== 1) {
    // Shift, which a scanner presses for capital letters, changes nothing. Anything else ends a burst.
    if (key === 'Shift') return withBefore({ state, action: state.inFlight ? 'hold' : 'pass' })
    return withBefore({ state: idleScan, action: 'pass' })
  }
  if (!sameBurst) return withBefore({ state: { chars: key, first: t, last: t, inFlight: false }, action: 'pass', begins: true })
  const chars = state.chars.length < SCAN_MAX * 2 ? state.chars + key : state.chars // a runaway scan is cut off, and then refused
  if (state.inFlight) return withBefore({ state: { ...state, chars, last: t }, action: 'hold' })
  if (chars.length >= SCAN_MIN) return withBefore({ state: { ...state, chars, last: t, inFlight: true }, action: 'hold', confirmed: true })
  return withBefore({ state: { ...state, chars, last: t }, action: 'pass' })
}

// ---------- the Scanner check in Setup ----------

export type ScanCheck = { raw: string; code: string; ending: Scan['ending']; msPerKey: number; good: boolean; verdict: string }

// Everything that arrived after "Scan any product now", fast or slow, and what to make of it.
export function checkScan(keys: ScanKey[], settings: ScannerSettings = noAffix): ScanCheck | null {
  const typed = keys.filter((k) => k.key.length === 1)
  if (typed.length === 0) return null
  const last = keys[keys.length - 1].key
  const ending: Scan['ending'] = last === 'Enter' ? 'Enter' : last === 'Tab' ? 'Tab' : 'none'
  const raw = typed.map((k) => k.key).join('')
  const code = cleanCode(raw, settings)
  const msPerKey = typed.length > 1 ? Math.round(((typed[typed.length - 1].t - typed[0].t) / (typed.length - 1)) * 10) / 10 : 0
  const base = { raw, code, ending, msPerKey }
  const bad = (verdict: string): ScanCheck => ({ ...base, good: false, verdict })
  if (typed.length < SCAN_MIN) return bad(`Only ${typed.length} ${typed.length === 1 ? 'character' : 'characters'} arrived. Scan the barcode on a normal product.`)
  if (msPerKey >= SCAN_GAP_MS) return bad(`That arrived as slowly as typing (${msPerKey} ms a key). If you typed it, scan a product instead. If that was the scanner, it is set to send slowly: look for "keyboard delay" or "inter-character delay" in its booklet and set it to none, or tell Atakan.`)
  if (!/^[0-9A-Za-z-]+$/.test(code) || code.length > SCAN_MAX) return bad('The scanner sent characters the till does not expect (shown above). If the same extra characters come at the start or end of every scan, type them into the boxes above and the till will remove them.')
  if (ending === 'none') return bad('Your scanner does not press Enter after the code. The till will still take the scan after a short pause, but it is better fixed: scan the "Add Enter suffix" barcode in its booklet, or tell Atakan.')
  const removed = code !== raw ? ` The till removed the extra characters and reads it as ${code}.` : ''
  return { ...base, good: true, verdict: `Good.${ending === 'Tab' ? ' Your scanner ends with Tab, which the till accepts.' : ''}${removed}` }
}
