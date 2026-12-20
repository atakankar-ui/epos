// One helper for talking to Windows, kept running for the life of the till.
//
// Before v0.20.0 every print started PowerShell and compiled a small C# class first, which can take
// a second or more, and the cash drawer waited for it. Now one PowerShell process is started with the
// till, compiles the class once, and then reads one JSON command per line and writes one JSON reply
// per line. Each command carries an id and its reply carries the same id back.
//
// Rules:
//   - Bytes always travel as a temp file path, never inside the command.
//   - Names and paths are JSON strings, never part of a command line.
//   - If the helper is not running, has died, or does not answer in time, the caller gets HelperDown
//     and does that one job the old one-shot way. A fresh helper is started for next time.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export type HelperCommand =
  | { cmd: 'ping' }
  | { cmd: 'printRaw'; printer: string; file: string } // hand the bytes in `file` to an installed printer, untouched
  | { cmd: 'listPorts' } // COM port names with Windows' own description of each
  | { cmd: 'writePort'; port: string; baud: number; file: string } // open, write the bytes, close
  | { cmd: 'printerState'; printer: string } // best effort: does Windows think the printer is offline or out of paper?

export type HelperReply = { ok: true } & Record<string, unknown>

// The helper itself let us down (not running, died, no answer). The job may still be done another way.
// `maybeDone`: the command had been handed over and no answer came back in time, so the job may in fact
// have been done (a receipt can print and the reply still be lost). Such a job is never done a second time.
export class HelperDown extends Error {
  constructor(message: string, readonly maybeDone = false) { super(message) }
}

export const NO_ANSWER = 'Windows did not answer in time, so the till cannot tell whether this went through. Look before trying again.'

// JSON with every non-ASCII character written as \uXXXX, so the pipe's character set cannot matter.
export function asciiJson(value: unknown): string {
  return JSON.stringify(value).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
}

type Waiting = { resolve: (reply: HelperReply) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }

export class WinHelper {
  private child: ChildProcessWithoutNullStreams | null = null
  private buffer = ''
  private nextId = 1
  private waiting = new Map<number, Waiting>()
  private strikes = 0 // failures in a row; a good reply clears it
  private stopped = false
  private readonly timeoutMs: number
  private readonly maxStrikes: number

  constructor(private readonly options: { start: () => ChildProcessWithoutNullStreams; timeoutMs?: number; maxStrikes?: number }) {
    this.timeoutMs = options.timeoutMs ?? 8000
    this.maxStrikes = options.maxStrikes ?? 3
  }

  get running(): boolean {
    return this.child !== null
  }

  // After three failures in a row the helper is left off until the till restarts: every job then goes
  // the one-shot way, exactly as before v0.20.0.
  get givenUp(): boolean {
    return this.strikes >= this.maxStrikes
  }

  start(): void {
    if (this.child || this.stopped || this.givenUp) return
    let child: ChildProcessWithoutNullStreams
    try {
      child = this.options.start()
    } catch {
      this.strikes++
      return
    }
    this.child = child
    this.buffer = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => { if (this.child === child) this.read(chunk) })
    child.stderr.on('data', () => undefined) // never let a full pipe stall it
    child.stdin.on('error', () => undefined)
    const gone = () => { if (this.child === child) this.fail('The Windows helper stopped.') }
    child.once('error', gone)
    child.once('exit', gone)
  }

  private read(chunk: string): void {
    this.buffer += chunk
    for (;;) {
      const end = this.buffer.indexOf('\n')
      if (end < 0) break
      const line = this.buffer.slice(0, end).replace(/^\uFEFF/, '').trim()
      this.buffer = this.buffer.slice(end + 1)
      if (!line) continue
      let reply: { id?: unknown; ok?: unknown; error?: unknown }
      try { reply = JSON.parse(line) } catch { continue } // not ours: ignore
      const waiting = typeof reply.id === 'number' ? this.waiting.get(reply.id) : undefined
      if (!waiting) continue // an answer to a question nobody is waiting on
      this.waiting.delete(reply.id as number)
      clearTimeout(waiting.timer)
      this.strikes = 0
      if (reply.ok === true) waiting.resolve(reply as HelperReply)
      else waiting.reject(new Error(String(reply.error ?? 'Windows reported a problem.').slice(0, 300)))
    }
  }

  // The helper cannot be trusted any more: stop it, tell everyone waiting, start a fresh one for next time.
  private fail(reason: string): void {
    const child = this.child
    this.child = null
    try { child?.kill() } catch { /* already gone */ }
    const waiting = [...this.waiting.values()]
    this.waiting.clear()
    for (const w of waiting) { clearTimeout(w.timer); w.reject(new HelperDown(reason)) }
    this.strikes++
    if (!this.stopped && !this.givenUp) setImmediate(() => this.start())
  }

  // Resolves with the reply, rejects with HelperDown when the helper failed, or with a plain Error
  // when Windows itself said no (wrong printer name, port in use): that answer is final.
  request(command: HelperCommand, timeoutMs = this.timeoutMs): Promise<HelperReply> {
    if (!this.child) this.start()
    const child = this.child
    if (!child) return Promise.reject(new HelperDown('The Windows helper is not running.'))
    const id = this.nextId++
    return new Promise<HelperReply>((resolve, reject) => {
      const timer = setTimeout(() => {
        const mine = this.waiting.get(id)
        if (!mine) return
        this.waiting.delete(id)
        mine.reject(new HelperDown('The Windows helper did not answer in time.', true))
        this.fail('The Windows helper did not answer in time.') // anything queued behind it was never started
      }, timeoutMs)
      this.waiting.set(id, { resolve, reject, timer })
      try {
        child.stdin.write(`${asciiJson({ id, ...command })}\n`)
      } catch {
        this.fail('The Windows helper could not be reached.')
      }
    })
  }

  stop(): void {
    this.stopped = true
    const child = this.child
    this.child = null
    for (const w of this.waiting.values()) { clearTimeout(w.timer); w.reject(new HelperDown('The till is closing.')) }
    this.waiting.clear()
    try { child?.stdin.end() } catch { /* nothing to do */ }
    try { child?.kill() } catch { /* nothing to do */ }
  }
}

// Try the running helper; if the helper itself failed, do this one job the one-shot way.
export async function viaHelper<T>(helper: WinHelper | null, command: HelperCommand, oneShot: () => Promise<T>, read: (reply: HelperReply) => T): Promise<T> {
  if (helper && !helper.givenUp) {
    try {
      return read(await helper.request(command))
    } catch (err) {
      if (!(err instanceof HelperDown)) throw err
      // Printing or writing to a port twice is worse than once too few: say so and let a person look.
      if (err.maybeDone && (command.cmd === 'printRaw' || command.cmd === 'writePort')) throw new Error(NO_ANSWER)
    }
  }
  return oneShot()
}

// The C# class that hands raw bytes to a Windows print queue ("RAW"), the same Windows call any till
// software uses. Shared by the helper and by the one-shot script in printer.ts.
export const RAW_PRINTER_CLASS = String.raw`
using System;
using System.Runtime.InteropServices;
public class TillRawPrinter {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public class DOCINFOW {
    [MarshalAs(UnmanagedType.LPWStr)] public string pDocName;
    [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile;
    [MarshalAs(UnmanagedType.LPWStr)] public string pDataType;
  }
  [DllImport("winspool.drv", EntryPoint = "OpenPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool OpenPrinter(string name, out IntPtr handle, IntPtr defaults);
  [DllImport("winspool.drv", SetLastError = true)] static extern bool ClosePrinter(IntPtr handle);
  [DllImport("winspool.drv", EntryPoint = "StartDocPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern int StartDocPrinter(IntPtr handle, int level, [In] DOCINFOW info);
  [DllImport("winspool.drv", SetLastError = true)] static extern bool EndDocPrinter(IntPtr handle);
  [DllImport("winspool.drv", SetLastError = true)] static extern bool StartPagePrinter(IntPtr handle);
  [DllImport("winspool.drv", SetLastError = true)] static extern bool EndPagePrinter(IntPtr handle);
  [DllImport("winspool.drv", SetLastError = true)] static extern bool WritePrinter(IntPtr handle, byte[] bytes, int count, out int written);
  public static void Send(string printer, byte[] bytes) {
    IntPtr handle;
    if (!OpenPrinter(printer, out handle, IntPtr.Zero)) throw new Exception("Windows could not open the printer (error " + Marshal.GetLastWin32Error() + ").");
    try {
      DOCINFOW info = new DOCINFOW();
      info.pDocName = "Till receipt"; info.pDataType = "RAW";
      if (StartDocPrinter(handle, 1, info) == 0) throw new Exception("Windows could not start the print job (error " + Marshal.GetLastWin32Error() + ").");
      try {
        if (!StartPagePrinter(handle)) throw new Exception("Windows could not start the page (error " + Marshal.GetLastWin32Error() + ").");
        int written;
        bool ok = WritePrinter(handle, bytes, bytes.Length, out written);
        int error = Marshal.GetLastWin32Error();
        EndPagePrinter(handle);
        if (!ok || written != bytes.Length) throw new Exception("Windows could not send the receipt to the printer (error " + error + ").");
      } finally { EndDocPrinter(handle); }
    } finally { ClosePrinter(handle); }
  }
}
`

// The helper's own program. It never builds a command from what it is sent: each field is used as data.
export const HELPER_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
${RAW_PRINTER_CLASS}
"@
function Reply($reply) {
  $json = $reply | ConvertTo-Json -Compress -Depth 5
  $json = [regex]::Replace($json, '[^\x20-\x7e]', { param($m) '\u{0:x4}' -f [int][char]$m.Value })
  [Console]::Out.WriteLine($json)
  [Console]::Out.Flush()
}
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if (-not $line.Trim()) { continue }
  $id = $null
  try {
    $c = $line | ConvertFrom-Json
    $id = $c.id
    $reply = @{ id = $id; ok = $true }
    switch ([string]$c.cmd) {
      'ping' { }
      'printRaw' {
        [TillRawPrinter]::Send([string]$c.printer, [System.IO.File]::ReadAllBytes([string]$c.file))
      }
      'listPorts' {
        $names = @{}
        foreach ($n in [System.IO.Ports.SerialPort]::GetPortNames()) { $names[[string]$n] = '' }
        try {
          Get-CimInstance Win32_PnPEntity -Filter "Name LIKE '%(COM%'" -ErrorAction Stop | ForEach-Object {
            if ([string]$_.Name -match '\((COM\d+)\)') { $names[$Matches[1]] = [string]$_.Name }
          }
        } catch { }
        $reply.ports = @($names.Keys | ForEach-Object { @{ port = [string]$_; description = [string]$names[$_] } })
      }
      'writePort' {
        $bytes = [System.IO.File]::ReadAllBytes([string]$c.file)
        $port = New-Object System.IO.Ports.SerialPort ([string]$c.port), ([int]$c.baud), ([System.IO.Ports.Parity]::None), 8, ([System.IO.Ports.StopBits]::One)
        $port.WriteTimeout = 3000
        $port.Open()
        try { $port.Write($bytes, 0, $bytes.Length) } finally { $port.Close() }
      }
      'printerState' {
        $name = [string]$c.printer
        $p = Get-CimInstance Win32_Printer -ErrorAction Stop | Where-Object { [string]$_.Name -eq $name } | Select-Object -First 1
        if ($p) {
          $reply.found = $true
          $reply.offline = [bool]$p.WorkOffline
          $reply.status = [int]$p.PrinterStatus
          $reply.detected = [int]$p.DetectedErrorState
        } else { $reply.found = $false }
      }
      default { throw "Unknown command." }
    }
  } catch {
    $e = $_.Exception
    while ($e.InnerException) { $e = $e.InnerException }
    $reply = @{ id = $id; ok = $false; error = [string]$e.Message }
  }
  Reply $reply
}
`

export const POWERSHELL_ARGS = ['-NoProfile', '-NonInteractive', '-NoLogo', '-ExecutionPolicy', 'Bypass', '-File']

// Write the helper's program into the till's own data folder and return how to start it.
export function powershellHelper(folder: string): () => ChildProcessWithoutNullStreams {
  mkdirSync(folder, { recursive: true })
  const script = join(folder, 'till-helper.ps1')
  writeFileSync(script, HELPER_SCRIPT, 'utf8')
  return () => spawn('powershell.exe', [...POWERSHELL_ARGS, script], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
}
