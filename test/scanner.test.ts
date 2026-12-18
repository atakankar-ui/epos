// The scan recogniser, fed keys with timestamps as a real scanner (or a person) would send them.
import { describe, expect, it } from 'vitest'
import { checkScan, cleanCode, flushScan, idleScan, scanKey, type Scan, type ScanKey, type ScanState } from '../src/shared/scanner'

// Feed a run of keys and report what the selling screen would have done with each.
function feed(keys: ScanKey[], settings = { stripPrefix: '', stripSuffix: '' }, start: ScanState = idleScan) {
  let state = start
  const scans: Scan[] = []
  let typed = '' // what reached the screen as ordinary typing
  let snapshot = ''
  const actions: string[] = []
  for (const k of keys) {
    const step = scanKey(state, k, settings)
    state = step.state
    if (step.before) scans.push(step.before)
    actions.push(step.action)
    if (step.action === 'pass') {
      if (step.begins) snapshot = typed
      if (k.key.length === 1) typed += k.key
      else if (k.key === 'Enter') typed += '⏎'
    } else if (step.action === 'hold' && step.confirmed) typed = snapshot // the first keys of the burst are taken back
    else if (step.action === 'scan') scans.push(step.scan!)
  }
  return { state, scans, typed, actions }
}

const burst = (text: string, at: number, gap = 4, end?: 'Enter' | 'Tab'): ScanKey[] => {
  const keys = [...text].map((key, i) => ({ key, t: at + i * gap }))
  if (end) keys.push({ key: end, t: at + text.length * gap })
  return keys
}

describe('telling a scan from typing', () => {
  it('fast digits then Enter are one scan, and none of it counts as typing', () => {
    const out = feed(burst('5000112637922', 1000, 4, 'Enter'))
    expect(out.scans).toEqual([{ raw: '5000112637922', code: '5000112637922', ending: 'Enter', msPerKey: 4, valid: true }])
    expect(out.typed).toBe('')
    expect(out.state).toEqual(idleScan)
    expect(out.actions.slice(0, 6)).toEqual(['pass', 'pass', 'pass', 'pass', 'pass', 'hold']) // proved on the sixth key
  })

  it('fast digits then Tab are a scan too, and the Tab is swallowed', () => {
    const out = feed(burst('5000112637922', 0, 8, 'Tab'))
    expect(out.scans.map((s) => [s.code, s.ending])).toEqual([['5000112637922', 'Tab']])
    expect(out.actions[out.actions.length - 1]).toBe('scan')
  })

  it('slow typing is never a scan: digits and Enter pass through as before', () => {
    const out = feed(burst('5000112637922', 0, 120, 'Enter'))
    expect(out.scans).toEqual([])
    expect(out.typed).toBe('5000112637922⏎')
    expect(new Set(out.actions)).toEqual(new Set(['pass']))
  })

  it('a few fast keys are not enough to be a scan', () => {
    const out = feed(burst('12345', 0, 3, 'Enter'))
    expect(out.scans).toEqual([])
    expect(out.typed).toBe('12345⏎')
  })

  it('a hand-pressed Tab is left alone', () => {
    expect(feed([{ key: 'Tab', t: 50 }]).actions).toEqual(['pass'])
    expect(feed([...burst('12', 0, 200), { key: 'Tab', t: 900 }]).actions).toEqual(['pass', 'pass', 'pass'])
  })

  it('letters and dashes count inside a scan (Code 128 shelf labels)', () => {
    const keys = [{ key: 'Shift', t: 0 }, ...burst('SHELF-0042-A', 1, 5, 'Enter')]
    expect(feed(keys).scans).toMatchObject([{ code: 'SHELF-0042-A', valid: true }])
  })

  it('Shift in the middle of a scan does not break it', () => {
    const keys: ScanKey[] = [...burst('ab1234', 0, 5), { key: 'Shift', t: 31 }, { key: 'C', t: 33 }, { key: 'Enter', t: 37 }]
    expect(feed(keys).scans).toMatchObject([{ code: 'ab1234C' }])
  })

  it('strips a symbology id, and the prefix and suffix set for this PC', () => {
    expect(feed(burst(']E05000112637922', 0, 4, 'Enter')).scans).toMatchObject([{ raw: ']E05000112637922', code: '5000112637922', valid: true }])
    expect(feed(burst('~5000112637922#', 0, 4, 'Enter'), { stripPrefix: '~', stripSuffix: '#' }).scans).toMatchObject([{ code: '5000112637922', valid: true }])
    expect(feed(burst('~5000112637922#', 0, 4, 'Enter')).scans).toMatchObject([{ code: '~5000112637922#', valid: false }]) // not set: refused, not guessed
    expect(cleanCode(']C1ABC', { stripPrefix: 'A', stripSuffix: 'C' })).toBe('B')
    expect(cleanCode('12345')).toBe('12345')
  })

  it('a scan arriving in the middle of typing is only the scan', () => {
    // The cashier has typed "2" and "5" by hand, then scans: the code must not start with 25.
    const out = feed([{ key: '2', t: 0 }, { key: '5', t: 400 }, ...burst('5000112637922', 900, 4, 'Enter')])
    expect(out.scans.map((s) => s.code)).toEqual(['5000112637922'])
    expect(out.typed).toBe('25') // what was typed by hand is still there for the screen to deal with
  })

  it('a scan with no ending key is finished by silence', () => {
    const out = feed(burst('5000112637922', 0, 4))
    expect(out.scans).toEqual([])
    expect(flushScan(out.state, 60).scan).toBeUndefined() // too soon: more may be coming
    expect(flushScan(out.state, 140)).toMatchObject({ state: idleScan, scan: { code: '5000112637922', ending: 'none' } })
  })

  it('a key arriving long after an unfinished scan finishes it first', () => {
    const out = feed([...burst('5000112637922', 0, 4), { key: '7', t: 2000 }])
    expect(out.scans.map((s) => [s.code, s.ending])).toEqual([['5000112637922', 'none']])
    expect(out.typed).toBe('7')
  })

  it('a hiccup inside a scan does not split it', () => {
    const keys = [...burst('500011', 0, 4), ...burst('2637922', 20 + 60, 4, 'Enter')] // a 60 ms pause after it was already a scan
    expect(feed(keys).scans.map((s) => s.code)).toEqual(['5000112637922'])
  })

  it('a hiccup after the third character does not split the barcode, but slow first keys are still typing', () => {
    const keys = [...burst('500', 0, 4), ...burst('0112637922', 8 + 50, 4, 'Enter')] // a 50 ms pause after three fast keys
    expect(feed(keys).scans.map((s) => s.code)).toEqual(['5000112637922'])
    const typed = feed([...burst('50', 0, 4), ...burst('00112637922', 4 + 50, 4, 'Enter')]) // only two fast keys before the pause
    expect(typed.scans.map((s) => s.code)).toEqual(['00112637922'])
    expect(typed.typed).toBe('50')
  })

  it('two scans one after the other are two scans', () => {
    const out = feed([...burst('5000112637922', 0, 4, 'Enter'), ...burst('0012345678905', 400, 4, 'Tab')])
    expect(out.scans.map((s) => s.code)).toEqual(['5000112637922', '0012345678905'])
  })

  it('refuses a runaway scan rather than guessing', () => {
    expect(feed(burst('1'.repeat(40), 0, 2, 'Enter')).scans).toMatchObject([{ valid: false }])
  })
})

describe('the scanner check in Setup', () => {
  it('says Good for a normal scanner', () => {
    expect(checkScan(burst('5000112637922', 0, 4, 'Enter'))).toMatchObject({ raw: '5000112637922', ending: 'Enter', msPerKey: 4, good: true, verdict: 'Good.' })
    expect(checkScan(burst('5000112637922', 0, 4, 'Tab'))).toMatchObject({ good: true, verdict: 'Good. Your scanner ends with Tab, which the till accepts.' })
  })

  it('says what to change for each fault', () => {
    expect(checkScan(burst('5000112637922', 0, 4))?.verdict).toMatch(/does not press Enter after the code/)
    expect(checkScan(burst('5000112637922', 0, 90, 'Enter'))?.verdict).toMatch(/as slowly as typing \(90 ms a key\)/)
    expect(checkScan(burst('123', 0, 4, 'Enter'))?.verdict).toMatch(/Only 3 characters arrived/)
    expect(checkScan(burst('~5000112637922', 0, 4, 'Enter'))?.verdict).toMatch(/characters the till does not expect/)
    expect(checkScan(burst('~5000112637922', 0, 4, 'Enter'), { stripPrefix: '~', stripSuffix: '' })).toMatchObject({ good: true, code: '5000112637922', verdict: 'Good. The till removed the extra characters and reads it as 5000112637922.' })
    expect(checkScan([{ key: 'Enter', t: 0 }])).toBeNull()
  })
})
