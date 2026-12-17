// A stand-in for the PowerShell helper, for tests: reads one JSON command per line, answers one JSON
// reply per line. FAKE_HELPER says how it should misbehave. FAKE_HELPER_LOG (a file) records what it saw.
const fs = require('node:fs')
const readline = require('node:readline')
const mode = process.env.FAKE_HELPER || 'good'
const log = process.env.FAKE_HELPER_LOG
const say = (o) => process.stdout.write(JSON.stringify(o) + '\n')
if (log) fs.appendFileSync(log, 'start\n')
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return
  if (!/^[\x20-\x7e]*$/.test(line)) return say({ id: null, ok: false, error: 'not ASCII' })
  const c = JSON.parse(line)
  if (log) fs.appendFileSync(log, `${c.cmd}\n`)
  if (c.cmd === 'ping') return say({ id: c.id, ok: true })
  // Misbehave once, then behave: the marker file remembers that the bad turn has been had.
  const once = process.env.FAKE_HELPER_ONCE
  const bad = mode !== 'good' && (!once || !fs.existsSync(once))
  if (bad && once) fs.writeFileSync(once, 'done')
  if (bad && mode === 'wrong-id') return say({ id: c.id + 1000, ok: true })
  if (bad && mode === 'crash') return process.exit(3)
  if (bad && mode === 'silent') return
  if (bad && mode === 'refuse') return say({ id: c.id, ok: false, error: 'Windows could not open the printer (error 1801).' })
  if (c.cmd === 'printRaw') return say({ id: c.id, ok: true, bytes: fs.readFileSync(c.file).length, printer: c.printer })
  if (c.cmd === 'listPorts') return say({ id: c.id, ok: true, ports: [{ port: 'COM3', description: 'USB Serial Port (COM3)' }, { port: 'COM1', description: '' }] })
  if (c.cmd === 'writePort') return say({ id: c.id, ok: true, bytes: fs.readFileSync(c.file).length, port: c.port, baud: c.baud })
  if (c.cmd === 'printerState') return say({ id: c.id, ok: true, found: true, offline: false, status: 3, detected: 0 })
  say({ id: c.id, ok: false, error: 'Unknown command.' })
})
