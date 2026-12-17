// The equipment report: what the friend sends back from the real till.
import { describe, expect, it } from 'vitest'
import { allAnswered, emptyCheck, equipmentReport, hardwareWords, validCheck, type EquipmentFacts } from '../src/shared/equipment'
import { defaultHardware, validHardware } from '../src/shared/hardware'

const facts = (more: Partial<EquipmentFacts> = {}): EquipmentFacts => ({
  check: emptyCheck, at: '2026-12-18T10:30:00Z', shopName: 'Corner Shop', tillName: 'Till 1', tillVersion: '0.20.0', windows: 'Windows 11 Pro (10.0.22631)',
  hardware: defaultHardware, drawerMs: null, printMs: null, errors: { printer: null, drawer: null, display: null }, link: 'Online', waiting: 0, lastSentAt: null, ...more,
})

describe('the equipment check', () => {
  it('is complete only when every step has an answer', () => {
    expect(allAnswered(emptyCheck)).toBe(false)
    const at = '2026-12-18T10:00:00Z'
    const all = validCheck({ completedAt: at, answers: { printer: { answer: 'yes', at }, drawer: { answer: 'no', at, detail: 'x' }, scanner: { answer: 'yes', at }, display: { answer: 'none', at }, card: { answer: 'yes', at }, internet: { answer: 'yes', at } } })
    expect(allAnswered(all)).toBe(true)
    expect(allAnswered({ ...all, answers: { ...all.answers, card: undefined } })).toBe(false)
  })

  it('throws away anything that is not an answer', () => {
    expect(validCheck(null)).toEqual(emptyCheck)
    expect(validCheck({ completedAt: 5, answers: { printer: { answer: 'maybe' }, drawer: { answer: 'yes', at: 'now', pin: '1234' }, safe: { answer: 'yes' } } }))
      .toEqual({ completedAt: null, answers: { drawer: { answer: 'yes', at: 'now' } } })
  })

  it('the report says what was checked, every setting, and how the equipment last behaved', () => {
    const at = '2026-12-18T10:00:00Z'
    const hardware = validHardware({ printer: { kind: 'serial', port: 'COM3', baud: 19200 }, columns: 42, cut: 'full', feedLines: 2, codepage: 'pc858', drawer: { kind: 'printer', pin: 5, pulseMs: 100 }, display: { kind: 'line', port: 'COM5', baud: 9600, command: 'cd5220' }, scanner: { stripPrefix: '~', stripSuffix: '' }, autoLock: 'idle_2' })
    const text = equipmentReport(facts({
      hardware, drawerMs: 41, printMs: 230, errors: { printer: null, drawer: 'COM9 was not found on this PC.', display: null }, link: 'Offline', waiting: 3, lastSentAt: at,
      check: { completedAt: at, answers: { printer: { answer: 'yes', at }, drawer: { answer: 'no', at, detail: 'did not open' }, scanner: { answer: 'yes', at, detail: '4 ms a key, ends with Enter' }, display: { answer: 'none', at } } },
    }), 'UTC').join('\n')
    for (const part of [
      'TILL EQUIPMENT REPORT', 'Corner Shop - Till 1', 'Made: 18 Dec 2026, 10:30', 'Till version: 0.20.0', 'Windows: Windows 11 Pro (10.0.22631)', 'Check completed: 18 Dec 2026, 10:00',
      'Receipt printer: Worked', 'Cash drawer: DID NOT WORK (did not open)', 'Barcode scanner: Worked (4 ms a key, ends with Enter)', 'Customer display: Not fitted on this till', 'Card machine routine: Not checked yet', 'Internet: Not checked yet',
      'Printer: COM3 at 19200', 'Paper: 42 characters, cut full after 2 lines, character set pc858', 'Cash drawer: on the printer, pin 5, 100 ms pulse', 'Scanner: remove at start "~", at end ""', 'Customer display: two-line on COM5 at 9600, cd5220', "Card payments: the shop's own card machine", 'Auto-lock: idle_2',
      'Last print job took: 230 ms', 'Last drawer command took: 41 ms', 'Last drawer problem: COM9 was not found on this PC.', 'Last printer problem: none', 'Internet: Offline. Waiting to send: 3. Last sent: 18 Dec 2026, 10:00',
    ]) expect(text).toContain(part)
  })

  it('a till that has never used its equipment says so plainly', () => {
    const text = equipmentReport(facts(), 'UTC').join('\n')
    expect(text).toContain('Check completed: never')
    expect(text).toContain('Last print job took: not used since the till was started')
    expect(hardwareWords(defaultHardware)).toContain('Cash drawer: on the printer, pin 2, 50 ms pulse')
  })

  it('has no place for a PIN, a password or a sales figure', () => {
    const text = equipmentReport(facts({ check: validCheck({ answers: { printer: { answer: 'yes', at: 'x', pin: '123456', password: 'secret' } } }) })).join('\n')
    expect(text).not.toMatch(/123456|secret|password|£/i) // "pin 2" is the drawer's wire, not a PIN
  })
})
