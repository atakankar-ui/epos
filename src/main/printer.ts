// Getting bytes to the receipt printer. Three ways, none needing anything extra installed:
//   network  straight to the printer over the shop's network (port 9100)
//   system   a printer installed in Windows, sent "raw" through Windows' own print system
//   (tests)  TILL_PRINT_TO_FILE=<folder> writes each job to a file instead of printing
import { connect } from 'node:net'
import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { plainPortError, plainPrinterError, printerTrouble, validPort, type PortInfo, type PrinterChoice } from '../shared/hardware'
import { HELPER_SCRIPT, HelperDown, POWERSHELL_ARGS, powershellHelper, RAW_PRINTER_CLASS, viaHelper, WinHelper, type HelperCommand, type HelperReply } from './winhelper'
import { spawn } from 'node:child_process'

function sendOnceToNetwork(host: string, port: number, bytes: Uint8Array): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port })
    const fail = (message: string) => { socket.destroy(); reject(new Error(message)) }
    socket.setTimeout(4000, () => fail(`The printer at ${host} did not answer. Is it switched on and on the network?`))
    socket.once('error', (err: NodeJS.ErrnoException) => fail(
      err.code === 'ECONNREFUSED' ? `Something answered at ${host} but refused the print job. Check the address and port.`
        : err.code === 'ENOTFOUND' ? `No device called ${host} was found on the network.`
          : err.code === 'EHOSTUNREACH' || err.code === 'ENETUNREACH' || err.code === 'ETIMEDOUT' ? `The printer at ${host} is offline. Is it switched on, with its network cable in?`
            : `Could not reach the printer at ${host} (${err.code ?? err.message}).`))
    socket.once('connect', () => socket.end(Buffer.from(bytes), () => resolve()))
  })
}

// The drawer's job and the receipt now go as two jobs, one straight after the other. Many network
// printers take one connection at a time and need a moment to let go of the first, so a refusal is
// tried once more after a short wait before it is reported.
async function sendToNetwork(host: string, port: number, bytes: Uint8Array): Promise<void> {
  try {
    await sendOnceToNetwork(host, port, bytes)
  } catch (err) {
    if (!/refused the print job/.test((err as Error).message)) throw err
    await new Promise((r) => setTimeout(r, 500))
    await sendOnceToNetwork(host, port, bytes)
  }
}

// Windows keeps a queue for every installed printer. This hands it our bytes untouched ("RAW").
// It is the one-shot way: it starts PowerShell and compiles the class for this one job. Since v0.20.0
// it is only the fallback, for when the long-running helper (winhelper.ts) is not there.
const WINDOWS_RAW_PRINT = `
param([string]$PrinterName, [string]$DataFile)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
${RAW_PRINTER_CLASS}
"@
[TillRawPrinter]::Send($PrinterName, [System.IO.File]::ReadAllBytes($DataFile))
`

function run(command: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    // Arguments go as a list, never through a shell, so a printer's name cannot be read as a command.
    execFile(command, args, { timeout: 15000, windowsHide: true }, (error, _stdout, stderr) => {
      if (!error) return resolve()
      const detail = String(stderr || error.message).split('\n').map((l) => l.trim()).filter(Boolean)
      const line = detail.find((l) => /Windows could not|error|not found|unknown|No such/i.test(l)) ?? detail[0] ?? 'unknown problem'
      reject(new Error(line.replace(/^.*Exception calling "Send" with "2" argument\(s\): "?/, '').replace(/"$/, '')))
    })
  })
}

// The helper that stays running for the life of the till (Windows only). null = every job goes one-shot.
let helper: WinHelper | null = null

// Start it with the till and wake it with a ping, so the first sale of the day is not the slow one.
export function startWindowsHelper(folder: string): void {
  if (process.platform !== 'win32' || process.env.TILL_PRINT_TO_FILE || helper) return
  helperFolder = folder
  try {
    helper = new WinHelper({ start: powershellHelper(folder) })
    helper.start()
    void helper.request({ cmd: 'ping' }, 30000).catch(() => undefined) // the first start compiles: allow it longer
  } catch {
    helper = null // the till still prints, the one-shot way
  }
}

export function stopWindowsHelper(): void {
  helper?.stop()
  helper = null
  displayHelper?.stop()
  displayHelper = null
}

// The customer display has a helper of its own. A display's port that hangs (a lead pulled out, a
// Bluetooth port that has gone away) can hold its helper for seconds: the cash drawer and the printer
// must never be waiting behind that. If it stops answering it is left alone for a minute, then tried
// with a fresh helper. Display writes are never retried or done another way: the next view replaces them.
let helperFolder: string | null = null
let displayHelper: WinHelper | null = null
let displayDownAt = 0
async function writeDisplayPort(command: HelperCommand): Promise<void> {
  if (!helperFolder) throw new Error('The customer display cannot be reached on this PC.')
  if (displayHelper?.givenUp) {
    if (Date.now() - displayDownAt < 60_000) throw new Error('The customer display is not answering. Check its lead; the till will try again in a minute.')
    displayHelper.stop()
    displayHelper = null
  }
  if (!displayHelper) displayHelper = new WinHelper({ start: powershellHelper(helperFolder), timeoutMs: 5000, maxStrikes: 2 })
  try {
    await displayHelper.request(command, displayHelper.running ? 5000 : 30000) // its first start compiles: allow longer
  } catch (err) {
    if (displayHelper.givenUp) displayDownAt = Date.now()
    if (err instanceof HelperDown) throw new Error('The customer display did not answer.')
    throw err
  }
}

async function withTempFile<T>(bytes: Uint8Array, work: (file: string, folder: string) => Promise<T>): Promise<T> {
  const folder = await mkdtemp(join(tmpdir(), 'till-print-'))
  try {
    const data = join(folder, 'job.bin')
    await writeFile(data, bytes)
    return await work(data, folder)
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

async function sendToSystemPrinter(name: string, bytes: Uint8Array): Promise<void> {
  await withTempFile(bytes, async (data, folder) => {
    if (process.platform !== 'win32') return run('lp', ['-d', name, '-o', 'raw', data]) // Mac and Linux, for trying things out
    const oneShot = async () => {
      const script = join(folder, 'print.ps1')
      await writeFile(script, WINDOWS_RAW_PRINT, 'utf8')
      await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, name, data])
    }
    await viaHelper(helper, { cmd: 'printRaw', printer: name, file: data }, oneShot, () => undefined)
  })
}

// One job done by a helper started just for it, then stopped: the fallback for COM port jobs.
async function oneShotHelper(command: HelperCommand, folder: string): Promise<HelperReply> {
  const script = join(folder, 'till-helper.ps1')
  await writeFile(script, HELPER_SCRIPT, 'utf8')
  const once = new WinHelper({ timeoutMs: 20000, maxStrikes: 1, start: () => spawn('powershell.exe', [...POWERSHELL_ARGS, script], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }) })
  try {
    return await once.request(command)
  } finally {
    once.stop()
  }
}

let fileJob = 0
const testFile = (prefix: string) => join(process.env.TILL_PRINT_TO_FILE!, `${prefix}-${String(++fileJob).padStart(3, '0')}.bin`)

// Write bytes to a COM port: a printer built into the till, a drawer socket, or a two-line display.
// 8 data bits, no parity, 1 stop bit, and it gives up after 3 seconds.
export async function writeToPort(port: string, baud: number, bytes: Uint8Array, testPrefix = 'job'): Promise<void> {
  const name = validPort(port)
  if (!name) throw new Error('No COM port has been chosen yet. Choose one in Setup.')
  if (process.env.TILL_PRINT_TO_FILE) return writeFile(testFile(testPrefix), bytes)
  if (process.platform !== 'win32') throw new Error('COM ports only work on Windows.')
  try {
    await withTempFile(bytes, async (data, folder) => {
      const command: HelperCommand = { cmd: 'writePort', port: name, baud, file: data }
      if (testPrefix === 'display') return writeDisplayPort(command)
      await viaHelper(helper, command, () => oneShotHelper(command, folder), (reply) => reply)
    })
  } catch (err) {
    throw new Error(plainPortError((err as Error).message) ?? `${name}: ${(err as Error).message}`)
  }
}

// The COM ports Windows knows about, each with Windows' own description ("USB Serial Port (COM3)").
export async function listPorts(): Promise<PortInfo[]> {
  if (process.env.TILL_FAKE_PORTS) return process.env.TILL_FAKE_PORTS.split(',').map((port) => ({ port, description: `Test port (${port})` }))
  if (process.platform !== 'win32') return []
  const read = (reply: HelperReply): PortInfo[] => (Array.isArray(reply.ports) ? reply.ports : [])
    .map((p) => ({ port: validPort((p as PortInfo).port) ?? '', description: String((p as PortInfo).description ?? '').slice(0, 120) }))
    .filter((p) => p.port)
    .sort((a, b) => Number(a.port.slice(3)) - Number(b.port.slice(3)))
  try {
    return await withTempFile(new Uint8Array(), (_data, folder) => viaHelper(helper, { cmd: 'listPorts' }, async () => read(await oneShotHelper({ cmd: 'listPorts' }, folder)), read))
  } catch {
    return []
  }
}

// Best effort, and only where it is asked for (the test receipt and the equipment check): does Windows
// think an installed printer is offline or out of paper? Many receipt printers never tell Windows, so
// "no trouble known" is all a null means.
export async function installedPrinterTrouble(printer: PrinterChoice): Promise<string | null> {
  if (printer.kind !== 'system' || !helper || helper.givenUp || process.env.TILL_PRINT_TO_FILE) return null
  try {
    return printerTrouble(await helper.request({ cmd: 'printerState', printer: printer.name }, 5000) as Record<string, unknown>)
  } catch {
    return null
  }
}

export async function sendToPrinter(printer: PrinterChoice, bytes: Uint8Array): Promise<void> {
  if (printer.kind === 'none') throw new Error('No printer has been chosen yet. Choose one in Setup.')
  if (process.env.TILL_PRINT_TO_FILE) return writeFile(testFile('job'), bytes)
  if (printer.kind === 'network') {
    if (!printer.host) throw new Error("The printer's network address has not been typed in yet. Add it in Setup.")
    return sendToNetwork(printer.host, printer.port, bytes)
  }
  if (printer.kind === 'serial') return writeToPort(printer.port, printer.baud, bytes)
  try {
    await sendToSystemPrinter(printer.name, bytes)
  } catch (err) {
    throw new Error(plainPrinterError((err as Error).message, printer))
  }
}
