// Setup cards for the barcode scanner and the customer display, and the guided equipment check.
import { useEffect, useRef, useState } from 'react'
import { PortPicker, useHardware } from './Hardware'
import type { DisplayInfo } from '../../../shared/hardware'
import { checkScan, type ScanCheck, type ScanKey } from '../../../shared/scanner'
import { findByBarcode, type ProductIndex } from '../../../shared/products'

const QUIET_MS = 400 // nothing more for this long: the scanner has finished

// Listen for one scan, swallowing every key so nothing else on the page reacts to it.
export function useScanCheck(listening: boolean, settings: { stripPrefix: string; stripSuffix: string }, onDone: (result: ScanCheck | null) => void) {
  const done = useRef(onDone)
  done.current = onDone
  useEffect(() => {
    if (!listening) return
    const keys: ScanKey[] = []
    let timer: ReturnType<typeof setTimeout> | null = null
    const finish = () => { if (timer) clearTimeout(timer); timer = null; done.current(checkScan(keys, settings)) }
    function onKey(event: KeyboardEvent) {
      event.preventDefault()
      event.stopPropagation()
      if (event.key === 'Escape') { if (timer) clearTimeout(timer); return done.current(null) }
      if (event.key === 'Shift') return
      keys.push({ key: event.key, t: event.timeStamp })
      if (timer) clearTimeout(timer)
      if ((event.key === 'Enter' || event.key === 'Tab') && keys.length > 1) return finish()
      if (event.key.length === 1) timer = setTimeout(finish, QUIET_MS)
    }
    window.addEventListener('keydown', onKey, true)
    return () => { window.removeEventListener('keydown', onKey, true); if (timer) clearTimeout(timer) }
  }, [listening, settings])
}

const ENDING = { Enter: 'Enter', Tab: 'Tab', none: 'nothing (it just stopped)' }

export function ScanResult({ result, index }: { result: ScanCheck; index: ProductIndex | null }) {
  const product = index && result.good ? findByBarcode(index, result.code) : undefined
  return (
    <div data-testid="scan-result">
      <ul className="faults">
        <li>What arrived: <b data-testid="scan-raw">{result.raw}</b></li>
        <li>It ended with: <b>{ENDING[result.ending]}</b></li>
        <li>Speed: <b>{result.msPerKey} ms a key</b> (a scanner is under 35)</li>
        {result.good && <li>{product ? <>The till knows this as: <b>{product.name}</b></> : 'No product has this barcode yet, which is fine for this check.'}</li>}
      </ul>
      <p className={result.good ? 'good' : 'error'} role="status" data-testid="scan-verdict">{result.verdict}</p>
    </div>
  )
}

export function ScannerCard({ index }: { index: ProductIndex | null }) {
  const [config, change] = useHardware()
  const [listening, setListening] = useState(false)
  const [result, setResult] = useState<ScanCheck | null>(null)
  useScanCheck(listening, config.scanner, (r) => { setListening(false); setResult(r) })

  return (
    <section className="card wide">
      <h2>Barcode scanner</h2>
      <p className="muted">A USB scanner needs no setting up: plug it in and scan. This check shows exactly what the scanner sends, so a fault can be found in a minute.</p>
      <div className="bar-buttons">
        {listening
          ? <button className="primary" onClick={() => setListening(false)} data-testid="scan-stop">Scan any product now… (press here to stop)</button>
          : <button onClick={() => { setResult(null); setListening(true) }} data-testid="scan-start">Scanner check</button>}
      </div>
      {result && <ScanResult result={result} index={index} />}
      <div className="add-offer">
        <label>Extra characters at the start of every scan
          <input data-testid="scan-prefix" value={config.scanner.stripPrefix} maxLength={8} placeholder="usually none" onChange={(e) => change({ scanner: { ...config.scanner, stripPrefix: e.target.value } })} />
        </label>
        <label>Extra characters at the end of every scan
          <input data-testid="scan-suffix" value={config.scanner.stripSuffix} maxLength={8} placeholder="usually none" onChange={(e) => change({ scanner: { ...config.scanner, stripSuffix: e.target.value } })} />
        </label>
      </div>
      <small className="muted">Leave both empty unless the check shows the same extra characters on every scan. The till removes them before looking the barcode up.</small>
    </section>
  )
}

export function DisplayCard() {
  const [config, change] = useHardware()
  const [screens, setScreens] = useState<DisplayInfo[]>([])
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)
  const display = config.display
  const look = () => void window.till.display.list().then(setScreens, () => setScreens([]))
  useEffect(look, [])

  // After a change, ask the main program how the display is doing (unplugged, wrong screen, port in use).
  const settle = () => setTimeout(() => void window.till.display.status().then((st) => setNote(st.ok ? null : { ok: false, text: st.message })), 400)
  useEffect(() => { const timer = settle(); return () => clearTimeout(timer) }, [display.kind, display.kind === 'screen' ? display.displayId : display.kind === 'line' ? display.port : ''])

  async function test() {
    setNote(null)
    const result = await window.till.display.test()
    setNote({ ok: result.ok, text: result.message })
  }

  const others = screens.filter((s) => !s.tillScreen)

  return (
    <section className="card wide">
      <h2>Customer display</h2>
      <label>
        What does the customer look at?
        <select
          data-testid="display-kind" value={display.kind}
          onChange={(e) => {
            const k = e.target.value
            setNote(null)
            look()
            change({ display: k === 'screen' ? { kind: 'screen', displayId: others[0]?.id ?? 0 } : k === 'line' ? { kind: 'line', port: '', baud: 9600, columns: 20, command: 'escpos' } : { kind: 'off' } })
          }}
        >
          <option value="off">Nothing (no customer display)</option>
          <option value="screen">A second screen (often on the back of the till)</option>
          <option value="line">A small two-line display on a pole</option>
        </select>
        <small className="muted">It shows each item as it is scanned, the total, and the change. Never cashback, refunds or anything from the Dashboard.</small>
      </label>

      {display.kind === 'screen' && (
        <>
          <p className="muted">Windows reports these screens. Press Show on each one and look which lights up, then choose the one facing the customer.</p>
          <ul className="staff">
            {screens.map((s) => (
              <li key={s.id}>
                <span className="name">{s.label}<small>{s.width} x {s.height}{s.tillScreen ? " · the till's own screen" : ''}{display.displayId === s.id ? ' · chosen for customers' : ''}</small></span>
                <span className="row3">
                  <button onClick={() => void window.till.display.identify(s.id)} data-testid={`display-show-${s.id}`}>Show "This is the customer screen" for 5 seconds</button>
                  <button className={display.displayId === s.id ? 'primary' : ''} disabled={s.tillScreen} onClick={() => change({ display: { kind: 'screen', displayId: s.id } })} data-testid={`display-choose-${s.id}`}>{display.displayId === s.id ? 'Chosen' : 'Choose'}</button>
                </span>
              </li>
            ))}
          </ul>
          {others.length === 0 && <p className="error" role="status">Windows only reports one screen. Check the second screen's cable and that Windows is set to "Extend these displays" (not "Duplicate"), then press Look again.</p>}
          <div className="bar-buttons"><button onClick={look}>Look again</button><button onClick={() => void test()} data-testid="display-test">Test the customer display</button></div>
        </>
      )}

      {display.kind === 'line' && (
        <>
          <PortPicker testid="display-port" port={display.port} baud={display.baud} onChange={(port, baud) => change({ display: { ...display, port, baud } })} />
          <label>
            Kind of display
            <select data-testid="display-command" value={display.command} onChange={(e) => change({ display: { ...display, command: e.target.value === 'cd5220' ? 'cd5220' : 'escpos' } })}>
              <option value="escpos">Epson style (ESC/POS), the most common</option>
              <option value="cd5220">CD5220 style (shows GBP in place of the pound sign)</option>
            </select>
          </label>
          <div className="bar-buttons"><button onClick={() => void test()} data-testid="display-test">Test the customer display</button></div>
          <p className="muted">Nothing on the display? Try the next port, then the other speed (9600 and 19200 are the usual two). Strange letters? Try the other kind.</p>
        </>
      )}
      {note && <p className={note.ok ? 'good' : 'error'} role="status" data-testid="display-note">{note.text}</p>}
    </section>
  )
}
