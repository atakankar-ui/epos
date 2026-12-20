// The helper that talks to Windows, tested against a small Node script standing in for PowerShell.
// Every case must end in one of two ways: the helper's answer, or the one-shot fallback.
import { afterEach, describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { asciiJson, HelperDown, powershellHelper, viaHelper, WinHelper, type HelperCommand } from '../src/main/winhelper'

const fake = join(__dirname, 'fixtures', 'fake-helper.cjs')
const dir = mkdtempSync(join(tmpdir(), 'till-helper-'))
const job = join(dir, 'job.bin')
writeFileSync(job, Buffer.from([1, 2, 3, 4, 5]))
const print: HelperCommand = { cmd: 'printRaw', printer: 'Café Printer', file: job }

let helper: WinHelper | null = null
function start(mode: string, extra: Record<string, string> = {}, timeoutMs = 400): WinHelper {
  helper = new WinHelper({ timeoutMs, start: () => spawn(process.execPath, [fake], { env: { ...process.env, FAKE_HELPER: mode, ...extra }, stdio: ['pipe', 'pipe', 'pipe'] }) })
  helper.start()
  return helper
}
afterEach(() => { helper?.stop(); helper = null })

// What the till does with every job: the helper first, the one-shot way if the helper lets it down.
const run = (h: WinHelper, command: HelperCommand = print) => viaHelper(h, command, async () => 'one-shot', (reply) => `helper:${String(reply.bytes ?? 'ok')}`)

describe('the Windows helper', () => {
  it('sends non-ASCII names as plain ASCII', () => {
    expect(asciiJson({ printer: 'Café £' })).toBe('{"printer":"Caf\\u00e9 \\u00a3"}')
    expect(JSON.parse(asciiJson({ printer: 'Café £' }))).toEqual({ printer: 'Café £' })
  })

  it('answers a normal job, and keeps answering', async () => {
    const h = start('good')
    expect(await run(h, { cmd: 'ping' })).toBe('helper:ok')
    expect(await run(h)).toBe('helper:5')
    expect(await h.request({ cmd: 'writePort', port: 'COM3', baud: 9600, file: job })).toMatchObject({ ok: true, port: 'COM3', baud: 9600, bytes: 5 })
    expect((await h.request({ cmd: 'listPorts' })).ports).toHaveLength(2)
    expect(await h.request(print)).toMatchObject({ printer: 'Café Printer' }) // the name arrived whole
  })

  it('matches each reply to its own question', async () => {
    const h = start('good')
    const replies = await Promise.all([h.request({ cmd: 'writePort', port: 'COM1', baud: 9600, file: job }), h.request({ cmd: 'writePort', port: 'COM2', baud: 19200, file: job })])
    expect(replies.map((r) => r.port)).toEqual(['COM1', 'COM2'])
  })

  // From v0.20.2: a print that was handed over and never answered may have printed. It is not printed
  // a second time; the cashier is told to look. (A question like "list the ports" still falls back.)
  it('a reply with the wrong id is ignored: a print is not done twice, a question falls back', async () => {
    const h = start('wrong-id')
    await expect(run(h)).rejects.toThrow(/cannot tell whether this went through/)
    await new Promise((r) => setTimeout(r, 50))
    expect(await viaHelper(h, { cmd: 'listPorts' }, async () => 'one-shot', () => 'helper')).toBe('one-shot')
  })

  it('a crash mid-job falls back, and a fresh helper is ready for the next job', async () => {
    const once = join(dir, 'crashed-once')
    const h = start('crash', { FAKE_HELPER_ONCE: once })
    expect(await run(h)).toBe('one-shot')
    expect(existsSync(once)).toBe(true)
    await new Promise((r) => setTimeout(r, 50)) // the fresh one starts by itself
    expect(await run(h)).toBe('helper:5')
  })

  it('no answer in time: the print is not sent a second time, and the stuck helper is replaced', async () => {
    const once = join(dir, 'silent-once'), log = join(dir, 'silent.log')
    const h = start('silent', { FAKE_HELPER_ONCE: once, FAKE_HELPER_LOG: log }, 250)
    const began = Date.now()
    let oneShots = 0
    await expect(viaHelper(h, print, async () => { oneShots++; return 'one-shot' }, () => 'helper')).rejects.toThrow(/cannot tell whether this went through/)
    expect(oneShots).toBe(0)
    expect(Date.now() - began).toBeLessThan(2000)
    await new Promise((r) => setTimeout(r, 50))
    expect(await run(h)).toBe('helper:5')
    expect(readFileSync(log, 'utf8').split('\n').filter((l) => l === 'start')).toHaveLength(2) // started twice
  })

  it('when Windows itself says no, that is the answer: no fallback, no second try', async () => {
    const h = start('refuse')
    let oneShots = 0
    await expect(viaHelper(h, print, async () => { oneShots++; return 'one-shot' }, () => 'helper')).rejects.toThrow(/Windows could not open the printer \(error 1801\)/)
    expect(oneShots).toBe(0)
    expect(h.running).toBe(true)
  })

  it('a helper that cannot start at all falls back every time, then stops trying', async () => {
    helper = new WinHelper({ timeoutMs: 200, start: () => spawn(join(dir, 'no-such-program'), [], { stdio: ['pipe', 'pipe', 'pipe'] }) })
    for (let i = 0; i < 4; i++) expect(await run(helper)).toBe('one-shot')
    expect(helper.givenUp).toBe(true)
    await expect(helper.request({ cmd: 'ping' })).rejects.toBeInstanceOf(HelperDown)
  })

  it('with no helper (not Windows) every job goes the one-shot way', async () => {
    expect(await viaHelper(null, print, async () => 'one-shot', () => 'helper')).toBe('one-shot')
  })
})

// On a real Windows machine (the installer's build machine runs these): the real PowerShell helper.
describe.runIf(process.platform === 'win32')('the real helper on Windows', () => {
  it('starts, compiles, answers, and reports Windows refusals in plain words', async () => {
    helper = new WinHelper({ timeoutMs: 60000, start: powershellHelper(join(dir, 'real')) })
    helper.start()
    expect(await helper.request({ cmd: 'ping' })).toMatchObject({ ok: true })
    const ports = (await helper.request({ cmd: 'listPorts' })).ports
    expect(Array.isArray(ports)).toBe(true)
    await expect(helper.request({ cmd: 'printRaw', printer: 'No Such Printer é 123', file: job })).rejects.toThrow(/Windows could not open the printer/)
    await expect(helper.request({ cmd: 'writePort', port: 'COM250', baud: 9600, file: job })).rejects.toThrow()
    expect(await helper.request({ cmd: 'printerState', printer: 'No Such Printer 123' })).toMatchObject({ found: false })
    expect(await helper.request({ cmd: 'ping' })).toMatchObject({ ok: true }) // still alive after the refusals
  }, 120000)
})

afterEach(() => undefined)
process.on('exit', () => rmSync(dir, { recursive: true, force: true }))
