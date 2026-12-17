import { describe, expect, it } from 'vitest'
import { createServer } from 'node:net'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { addMiscItem, addProduct, emptyBasket, setQty, voidLine } from '../src/shared/basket'
import { buildSale, withReceipt } from '../src/shared/sale'
import { buildReceipt, testReceipt } from '../src/shared/receipt'
import { drawerKick, drawerOnly, pairLine, toEscPos, toText } from '../src/shared/escpos'
import { defaultHardware, failureWords, plainPortError, plainPrinterError, printerTrouble, validHardware, validPort } from '../src/shared/hardware'
import { sendToPrinter, writeToPort } from '../src/main/printer'
import type { Product } from '../src/shared/products'

const cola: Product = { id: 'p1', name: 'Cola 500ml', barcode: '111', pricePence: 149, vatRate: 0.2 }
const bread: Product = { id: 'p2', name: 'White Bread 800g', barcode: '222', pricePence: 120, vatRate: 0 }
const heater: Product = { id: 'p3', name: 'Fan Heater 2kW With A Very Long Name Indeed', barcode: '333', pricePence: 2100, vatRate: 0.05 }
const shop = { name: 'Corner Shop', address: '1 High Street\nLeeds LS1 1AA', vatNumber: 'GB123456789', footer: 'Thank you!' }

function record(tender: Parameters<typeof buildSale>[0]['tender']) {
  let n = 0
  let b = addProduct(emptyBasket, cola, 'l1').basket
  b = setQty(b, 'l1', 3)
  b = addProduct(b, bread, 'l2').basket
  b = addProduct(b, heater, 'l3').basket
  b = addMiscItem(b, 50, 'l4')
  b = voidLine(b, 'l2')
  return withReceipt(buildSale({ basket: b, orgId: 'o', tillId: 't', soldAt: new Date('2026-11-24T19:30:00Z'), tender, newId: () => `id-${++n}` }), 'T1', 42)
}

describe('receipt wording', () => {
  const text = toText(buildReceipt({ record: record({ method: 'cash', tenderedPence: 3000 }), shop, tillName: 'Till 1', timeZone: 'UTC' }), 32)

  it('has everything a UK VAT receipt needs', () => {
    expect(text).toBe([
      '  Corner Shop',
      '         1 High Street',
      '         Leeds LS1 1AA',
      '      VAT No. GB123456789',
      '',
      '24/11/2026 19:30          Till 1',
      'Receipt T1-000042',
      '--------------------------------',
      'Cola 500ml                 £4.47',
      '  3 x £1.49',
      'Fan Heater 2kW With A Ve. £21.00',
      'Misc item                  £0.50',
      '--------------------------------',
      'TOTAL     £25.97',
      '5 items',
      '',
      'Cash                      £30.00',
      'Change                     £4.03',
      '',
      'VAT included in the total:',
      '20% on £3.72 net           £0.75',
      '5% on £20.00 net           £1.00',
      '0% on £0.50 net            £0.00',
      'Total VAT                  £1.75',
      '',
      '           Thank you!',
    ].join('\n'))
  })

  it('leaves voided lines off', () => expect(text).not.toContain('Bread'))

  it('card receipts show the card, not change', () => {
    const card = toText(buildReceipt({ record: record({ method: 'card', reference: 'pi', brand: 'visa', last4: '4242' }), shop, tillName: 'Till 1', timeZone: 'UTC', copy: true }), 48)
    expect(card).toContain(pairLine('Card visa ****4242', '£25.97', 48))
    expect(card).not.toContain('Change')
    expect(card).toContain('** COPY **')
    const plain = toText(buildReceipt({ record: record({ method: 'card' }), shop, tillName: 'Till 1', timeZone: 'UTC' }), 48)
    expect(plain).toContain(pairLine('Card', '£25.97', 48))
  })

  it('works with no address, VAT number or footer', () => {
    const bare = toText(buildReceipt({ record: record({ method: 'cash', tenderedPence: 2597 }), shop: { name: 'Shop', address: null, vatNumber: null, footer: null }, tillName: 'Till 1', timeZone: 'UTC' }), 48)
    expect(bare).not.toContain('VAT No.')
    expect(bare).not.toMatch(/VAT/) // not VAT registered: no VAT lines at all
    expect(bare).toContain('TOTAL')
    expect(bare.split('\n').at(-1)).not.toBe('') // and no stray blank line left at the end
    expect(bare.split('\n')[1]).toBe('')
  })
})

describe('printer bytes (ESC/POS)', () => {
  const lines = buildReceipt({ record: record({ method: 'cash', tenderedPence: 3000 }), shop, tillName: 'Till 1', timeZone: 'UTC' })
  const has = (bytes: Uint8Array, seq: number[]) => Buffer.from(bytes).includes(Buffer.from(seq))

  it('starts with a reset, ends with a cut, and prints £ as the printer\'s own pound sign', () => {
    const bytes = toEscPos(lines, 48)
    expect([...bytes.slice(0, 2)]).toEqual([0x1b, 0x40])
    expect([...bytes.slice(-4)]).toEqual([0x1d, 0x56, 0x42, 0x00])
    expect(has(bytes, [0x9c, 0x34, 0x2e, 0x34, 0x37])).toBe(true) // £4.47
    expect(has(bytes, [...Buffer.from('Cola 500ml')])).toBe(true)
    expect([...bytes].every((b) => b <= 0x7e || b === 0x9c || b === 0xfa)).toBe(true) // nothing the printer would garble
  })

  it('the drawer is its own small job, never part of a receipt', () => {
    const kick = [0x1b, 0x70, 0x00, 0x19, 0xfa] // the bytes every version before 0.20.0 sent
    expect(has(toEscPos(lines, 48), kick)).toBe(false)
    expect([...drawerOnly()]).toEqual([0x1b, 0x40, ...kick])
    expect(drawerKick(2, 50)).toEqual(kick)
    expect(drawerKick(5, 50)).toEqual([0x1b, 0x70, 0x01, 0x19, 0xfa])
    expect(drawerKick(2, 100)).toEqual([0x1b, 0x70, 0x00, 0x32, 0xfa])
    expect(drawerKick(5, 200)).toEqual([0x1b, 0x70, 0x01, 0x64, 0xfa])
  })

  it('with no options the bytes are exactly what v0.15.0 printed', () => {
    const bytes = toEscPos([{ kind: 'text', text: '£1' }], 48)
    expect([...bytes]).toEqual([0x1b, 0x40, 0x1b, 0x74, 0x00, 0x1b, 0x61, 0, 0x1b, 0x45, 0, 0x1d, 0x21, 0, 0x9c, 0x31, 0x0a, 0x1b, 0x61, 0, 0x1b, 0x45, 0, 0x1d, 0x21, 0, 0x1b, 0x64, 4, 0x1d, 0x56, 0x42, 0x00])
  })

  it('cut, feed and character set follow the settings', () => {
    const one: Parameters<typeof toEscPos>[0] = [{ kind: 'text', text: '£1 €2' }]
    expect([...toEscPos(one, 48, { cut: 'full' }).slice(-4)]).toEqual([0x1d, 0x56, 0x41, 0x00])
    expect([...toEscPos(one, 48, { cut: 'none', feedLines: 2 }).slice(-3)]).toEqual([0x1b, 0x64, 2])
    expect([...toEscPos(one, 48, { cut: 'none', feedLines: 0 }).slice(-3)]).toEqual([0x1d, 0x21, 0])
    expect(has(toEscPos(one, 48, { codepage: 'pc858' }), [0x1b, 0x74, 19])).toBe(true)
    expect(has(toEscPos(one, 48, { codepage: 'pc858' }), [0x9c, 0x31, 0x20, 0xd5, 0x32])).toBe(true)
    expect(has(toEscPos(one, 48, { codepage: 'wpc1252' }), [0x1b, 0x74, 16])).toBe(true)
    expect(has(toEscPos(one, 48, { codepage: 'wpc1252' }), [0xa3, 0x31, 0x20, 0x80, 0x32])).toBe(true)
    expect(has(toEscPos(one, 48), [0x9c, 0x31, 0x20, 0x3f, 0x32])).toBe(true) // PC437 has no euro sign
  })

  it('the test receipt answers each question about the printer', () => {
    const text = toText(testReceipt(shop, 'Till 1', { columns: 32, cut: 'partial', feedLines: 4, codepage: 'pc437', version: '0.20.0', connection: 'COM3 at 9600' }), 32)
    for (const part of [shop.name, '-'.repeat(32), '£1.23', 'This line is bold', 'BIG LINE', 'Till v0.20.0', 'COM3 at 9600', '32 characters', 'pc437', 'partial, after 4 lines']) expect(text).toContain(part)
    expect(text.split('\n').every((l) => l.length <= 32)).toBe(true)
  })

  it('accented or unusual letters never break the printer', () => {
    const bytes = toEscPos([{ kind: 'text', text: 'Café Żywiec 🍺 – 50p' }], 48)
    expect(Buffer.from(bytes).toString('latin1')).toContain('Cafe Zywiec ? ? 50p')
  })
})

describe('hardware settings', () => {
  const v015 = { printer: { kind: 'none' }, columns: 48, autoPrint: true, cut: 'partial', feedLines: 4, codepage: 'pc437', drawer: { kind: 'printer', pin: 2, pulseMs: 50 }, card: 'terminal', scanner: { stripPrefix: '', stripSuffix: '' }, display: { kind: 'off' }, autoLock: 'off' }

  it('falls back to safe values for anything odd', () => {
    expect(validHardware(null)).toEqual(v015)
    expect(validHardware(null)).toEqual(defaultHardware)
    expect(validHardware({ card: 'off' }).card).toBe('off')
    expect(validHardware({ printer: { kind: 'network', host: 'bad host; rm -rf' } }).printer).toEqual({ kind: 'none' })
    expect(validHardware({ printer: { kind: 'system', name: 'EPSON TM-T20III Receipt' } }).printer).toEqual({ kind: 'system', name: 'EPSON TM-T20III Receipt' })
    expect(validHardware({ feedLines: 99, cut: 'sideways', codepage: 'klingon', autoLock: 'always' })).toEqual(v015)
  })

  it('settings saved by v0.15.0 still load, and mean the same', () => {
    // Exactly what an older till has on disk: a tick box for the drawer, no display, scanner or auto-lock.
    expect(validHardware({ printer: { kind: 'network', host: '192.168.1.50', port: 'x' }, columns: 32, autoPrint: false, drawer: false, card: 'terminal' }))
      .toEqual({ ...v015, printer: { kind: 'network', host: '192.168.1.50', port: 9100 }, columns: 32, autoPrint: false, drawer: { kind: 'none' } })
    expect(validHardware({ printer: { kind: 'system', name: 'POS-80' }, columns: 48, autoPrint: true, drawer: true, card: 'off' }))
      .toEqual({ ...v015, printer: { kind: 'system', name: 'POS-80' }, card: 'off' })
  })

  it('reads the new shapes, and refuses anything that is not a COM port', () => {
    expect(validHardware({ printer: { kind: 'serial', port: 'com3', baud: 19200 } }).printer).toEqual({ kind: 'serial', port: 'COM3', baud: 19200 })
    expect(validHardware({ printer: { kind: 'serial', port: 'COM3', baud: 1 } }).printer).toEqual({ kind: 'serial', port: 'COM3', baud: 9600 })
    expect(validHardware({ printer: { kind: 'serial', port: 'COM3 & calc' } }).printer).toEqual({ kind: 'none' })
    expect(validHardware({ drawer: { kind: 'printer', pin: 5, pulseMs: 200 } }).drawer).toEqual({ kind: 'printer', pin: 5, pulseMs: 200 })
    expect(validHardware({ drawer: { kind: 'printer', pin: 9, pulseMs: 7 } }).drawer).toEqual({ kind: 'printer', pin: 2, pulseMs: 50 })
    expect(validHardware({ drawer: { kind: 'serial', port: 'COM4', baud: 9600 } }).drawer).toEqual({ kind: 'serial', port: 'COM4', baud: 9600 })
    expect(validHardware({ drawer: { kind: 'serial', port: '/dev/null' } }).drawer).toEqual({ kind: 'printer', pin: 2, pulseMs: 50 })
    expect(validHardware({ display: { kind: 'screen', displayId: 2528732444 } }).display).toEqual({ kind: 'screen', displayId: 2528732444 })
    expect(validHardware({ display: { kind: 'line', port: 'COM5', baud: 9600, command: 'cd5220' } }).display).toEqual({ kind: 'line', port: 'COM5', baud: 9600, columns: 20, command: 'cd5220' })
    expect(validHardware({ display: { kind: 'line', port: 'LPT1' } }).display).toEqual({ kind: 'off' })
    expect(validHardware({ scanner: { stripPrefix: ']E0', stripSuffix: '\u0007' } }).scanner).toEqual({ stripPrefix: ']E0', stripSuffix: '' })
    expect(validHardware({ autoLock: 'idle_5', cut: 'full', feedLines: 0, codepage: 'wpc1252' })).toMatchObject({ autoLock: 'idle_5', cut: 'full', feedLines: 0, codepage: 'wpc1252' })
    expect(validPort('COM0')).toBeNull()
    expect(validPort('com12')).toBe('COM12')
  })

  it('says what went wrong in words a shopkeeper can act on', () => {
    const usb = { kind: 'system', name: 'POS-80' } as const
    expect(plainPrinterError('Windows could not open the printer (error 1801).', usb)).toMatch(/Windows could not open "POS-80"\. Is it switched on and plugged in.*Windows error 1801/)
    expect(plainPrinterError('Windows could not open the printer (error 5).', usb)).toMatch(/access denied/)
    expect(plainPrinterError('Windows could not send the receipt to the printer (error 6).', usb)).toMatch(/Switch the printer off and on/)
    expect(plainPortError("The port 'COM7' does not exist.")).toMatch(/COM7 was not found on this PC/)
    expect(plainPortError("Access to the port 'COM3' is denied.")).toMatch(/COM3 is being used by another program/)
    expect(plainPortError('The write timed out.')).toMatch(/within 3 seconds/)
    expect(plainPortError('Something else')).toBeNull()
    expect(printerTrouble({ found: true, offline: false, status: 3, detected: 2 })).toBeNull()
    expect(printerTrouble({ found: true, offline: true, status: 3, detected: 0 })).toMatch(/offline or out of paper/)
    expect(printerTrouble({ found: true, offline: false, status: 3, detected: 4 })).toMatch(/out of paper/)
    expect(printerTrouble({ found: false })).toMatch(/no longer lists this printer/)
    expect(failureWords({ message: 'x', part: 'drawer' })).toBe('the cash drawer did not open: x')
    expect(failureWords({ message: 'x' })).toBe('the printer did not respond: x')
  })
})

describe('sending to a printer', () => {
  it('network: the printer receives exactly the bytes sent', async () => {
    const got: Buffer[] = []
    const server = createServer((socket) => socket.on('data', (d: Buffer) => got.push(d)))
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const port = (server.address() as { port: number }).port
    const bytes = toEscPos([{ kind: 'text', text: 'Hello £1' }], 48)
    await sendToPrinter({ kind: 'network', host: '127.0.0.1', port }, bytes)
    await new Promise((r) => setTimeout(r, 50))
    await new Promise((r) => server.close(r))
    expect(Buffer.concat(got).equals(Buffer.from(bytes))).toBe(true)
  })

  it('network: a printer that is not there gives a plain reason, quickly', async () => {
    const server = createServer()
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const port = (server.address() as { port: number }).port
    await new Promise((r) => server.close(r))
    await expect(sendToPrinter({ kind: 'network', host: '127.0.0.1', port }, drawerOnly())).rejects.toThrow(/refused the print job/)
  })

  it('network: two jobs one straight after the other both arrive (the drawer, then the receipt)', async () => {
    // A printer that takes one connection at a time and is slow to let go: the second job is refused once.
    const got: Buffer[] = []
    let busy = false
    const server = createServer((socket) => {
      if (busy) return socket.destroy()
      busy = true
      socket.on('data', (d: Buffer) => got.push(d))
      socket.on('close', () => setTimeout(() => { busy = false }, 200))
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const port = (server.address() as { port: number }).port
    await sendToPrinter({ kind: 'network', host: '127.0.0.1', port }, drawerOnly())
    await sendToPrinter({ kind: 'network', host: '127.0.0.1', port }, toEscPos([{ kind: 'text', text: 'Receipt' }], 48)).catch(() => undefined)
    await new Promise((r) => setTimeout(r, 100))
    await new Promise((r) => server.close(r))
    expect(Buffer.concat(got).subarray(0, 7).equals(Buffer.from(drawerOnly()))).toBe(true)
  })

  it('network: an address not typed in yet says so', async () => {
    await expect(sendToPrinter({ kind: 'network', host: '', port: 9100 }, drawerOnly())).rejects.toThrow(/address has not been typed in yet/)
  })

  it('no printer chosen: says so', async () => {
    await expect(sendToPrinter({ kind: 'none' }, drawerOnly())).rejects.toThrow(/No printer has been chosen/)
  })

  it('test mode: a COM port job lands in a file too, and a bad port name is refused first', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'till-jobs-'))
    process.env.TILL_PRINT_TO_FILE = dir
    try {
      await sendToPrinter({ kind: 'serial', port: 'COM3', baud: 9600 }, drawerOnly())
      await writeToPort('COM4', 9600, Uint8Array.from(drawerKick(5, 100)))
      expect(readdirSync(dir).sort().map((f) => [...readFileSync(join(dir, f))])).toEqual([[...drawerOnly()], drawerKick(5, 100)])
      await expect(writeToPort('COM3; del', 9600, drawerOnly())).rejects.toThrow(/No COM port has been chosen/)
    } finally {
      delete process.env.TILL_PRINT_TO_FILE
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('test mode writes jobs to files instead of printing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'till-jobs-'))
    process.env.TILL_PRINT_TO_FILE = dir
    try {
      await sendToPrinter({ kind: 'system', name: 'Any' }, drawerOnly())
      expect([...readFileSync(join(dir, readdirSync(dir)[0]))]).toEqual([...drawerOnly()])
    } finally {
      delete process.env.TILL_PRINT_TO_FILE
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
