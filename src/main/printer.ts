// Getting bytes to the receipt printer. Three ways, none needing anything extra installed:
//   network  straight to the printer over the shop's network (port 9100)
//   system   a printer installed in Windows, sent "raw" through Windows' own print system
//   (tests)  TILL_PRINT_TO_FILE=<folder> writes each job to a file instead of printing
import { connect } from 'node:net'
import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PrinterChoice } from '../shared/hardware'
import { powershellHelper, RAW_PRINTER_CLASS, viaHelper, WinHelper } from './winhelper'

function sendToNetwork(host: string, port: number, bytes: Uint8Array): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port })
    const fail = (message: string) => { socket.destroy(); reject(new Error(message)) }
    socket.setTimeout(4000, () => fail(`The printer at ${host} did not answer. Is it switched on and on the network?`))
    socket.once('error', (err: NodeJS.ErrnoException) => fail(
      err.code === 'ECONNREFUSED' ? `Something answered at ${host} but refused the print job. Check the address and port.`
        : err.code === 'ENOTFOUND' ? `No device called ${host} was found on the network.`
          : `Could not reach the printer at ${host} (${err.code ?? err.message}).`))
    socket.once('connect', () => socket.end(Buffer.from(bytes), () => resolve()))
  })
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

let fileJob = 0

export async function sendToPrinter(printer: PrinterChoice, bytes: Uint8Array): Promise<void> {
  if (printer.kind === 'none') throw new Error('No printer has been chosen yet. Choose one in Setup.')
  const testFolder = process.env.TILL_PRINT_TO_FILE
  if (testFolder) {
    await writeFile(join(testFolder, `job-${String(++fileJob).padStart(3, '0')}.bin`), bytes)
    return
  }
  if (printer.kind === 'network') return sendToNetwork(printer.host, printer.port, bytes)
  return sendToSystemPrinter(printer.name, bytes)
}
