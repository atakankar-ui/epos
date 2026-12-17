// Setup cards for the barcode scanner and the customer display, and the guided equipment check.
import { useEffect, useRef, useState } from 'react'
import { useHardware } from './Hardware'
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
