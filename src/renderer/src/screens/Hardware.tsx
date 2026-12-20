// Setup cards for the receipt printer, the cash drawer, the card machine and what the receipt says.
import { useCallback, useEffect, useState } from 'react'
import { saveShopDetails } from '../lib/shopDetails'
import { parsePrinterAddress, BAUDS, defaultHardware, type HardwareConfig, type PortInfo, type PrintResult } from '../../../shared/hardware'
import { CODEPAGES, type Codepage } from '../../../shared/escpos'
import { AUTO_LOCK_WORDS, type AutoLockMode } from '../../../shared/staff'
import type { Binding } from '../../../shared/local'
import type { ShopDetails } from '../../../shared/receipt'

type Note = { kind: 'ok' | 'bad'; text: string } | null

function describe(result: PrintResult, done: string): Note {
  return result.ok ? { kind: 'ok', text: done } : { kind: 'bad', text: result.message }
}

// Several cards share the settings on this PC, so each one saves only the part it changed.
export function useHardware(): [HardwareConfig, (patch: Partial<HardwareConfig>) => void] {
  const [config, setConfig] = useState<HardwareConfig>(defaultHardware)
  useEffect(() => { void window.till.hardware.getConfig().then(setConfig) }, [])
  const patch = useCallback((part: Partial<HardwareConfig>) => {
    setConfig((current) => ({ ...current, ...part })) // straight away, so the screen keeps up with the finger
    void window.till.hardware.patchConfig(part).then(setConfig)
  }, [])
  return [config, patch]
}

// Choose a COM port from the ones Windows lists, and its speed.
export function PortPicker({ port, baud, onChange, testid }: { port: string; baud: number; onChange: (port: string, baud: number) => void; testid?: string }) {
  const [ports, setPorts] = useState<PortInfo[]>([])
  const [looked, setLooked] = useState(false)
  const look = useCallback(() => void window.till.hardware.listPorts().then((list) => { setPorts(list); setLooked(true) }, () => setLooked(true)), [])
  useEffect(look, [look])
  return (
    <>
      <label>
        Which port
        <span className="row">
          <select data-testid={testid} value={port} onChange={(e) => onChange(e.target.value, baud)}>
            {!port && <option value="">Choose a port</option>}
            {port && !ports.some((p) => p.port === port) && <option value={port}>{port} (not found just now)</option>}
            {ports.map((p) => <option key={p.port} value={p.port}>{p.description && p.description !== p.port ? `${p.port}: ${p.description}` : p.port}</option>)}
          </select>
          <button type="button" onClick={look}>Look again</button>
        </span>
        {looked && ports.length === 0 && <small className="muted">Windows lists no COM ports on this PC. Check the cable, then press Look again.</small>}
      </label>
      <label>
        Speed
        <select value={baud} onChange={(e) => onChange(port, Number(e.target.value))}>
          {BAUDS.map((b) => <option key={b} value={b}>{b}{b === 9600 ? ' (most equipment)' : ''}</option>)}
        </select>
      </label>
    </>
  )
}

export function PrinterCard() {
  const [config, change] = useHardware()
  const [printers, setPrinters] = useState<string[]>([])
  const [hostText, setHostText] = useState<string | null>(null) // the address box as typed; the saved setting is what could be read from it
  const [note, setNote] = useState<Note>(null)
  const [busy, setBusy] = useState(false)
  const hw = window.till.hardware

  useEffect(() => { void hw.listPrinters().then(setPrinters, () => setPrinters([])) }, [hw])

  async function test() {
    setBusy(true)
    setNote(null)
    setNote(describe(await hw.testPrint(), 'Sent to the printer. Check the test receipt came out and the dashes fit on one line.'))
    setBusy(false)
  }

  const kind = config.printer.kind

  return (
    <section className="card wide">
      <h2>Receipt printer</h2>
      <label>
        How is the printer connected?
        <select
          data-testid="printer-kind" value={kind}
          onChange={(e) => {
            const k = e.target.value
            setNote(null)
            change({ printer: k === 'system' ? { kind: 'system', name: printers[0] ?? '' } : k === 'network' ? { kind: 'network', host: '', port: 9100 } : k === 'serial' ? { kind: 'serial', port: '', baud: 9600 } : { kind: 'none' } })
          }}
        >
          <option value="none">No printer</option>
          <option value="system">USB (it shows in Windows printers)</option>
          <option value="network">Network cable or Wi-Fi</option>
          <option value="serial">Built into the till or on a COM port</option>
        </select>
      </label>

      {config.printer.kind === 'system' && (
        <label>
          Which one
          <span className="row">
            <select value={config.printer.name} onChange={(e) => change({ printer: { kind: 'system', name: e.target.value } })}>
              {printers.length === 0 && <option value="">No printers found on this PC</option>}
              {config.printer.name && !printers.includes(config.printer.name) && <option value={config.printer.name}>{config.printer.name} (not found)</option>}
              {printers.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
            <button type="button" onClick={() => void hw.listPrinters().then(setPrinters)}>Look again</button>
          </span>
          <small className="muted">The printer must first be added in Windows (Settings, Printers &amp; scanners).</small>
        </label>
      )}

      {config.printer.kind === 'network' && (
        <label>
          Printer's address on the network
          <input
            data-testid="printer-host" placeholder="for example 192.168.1.50" value={hostText ?? (config.printer.port === 9100 ? config.printer.host : `${config.printer.host}:${config.printer.port}`)}
            onChange={(e) => { setHostText(e.target.value); change({ printer: { kind: 'network', ...parsePrinterAddress(e.target.value) } }) }}
          />
          <small className="muted">Most receipt printers print this address on their self-test page.</small>
        </label>
      )}

      {config.printer.kind === 'serial' && (
        <PortPicker testid="printer-port" port={config.printer.port} baud={config.printer.baud} onChange={(port, baud) => change({ printer: { kind: 'serial', port, baud } })} />
      )}

      {kind !== 'none' && (
        <>
          <label>
            Paper width
            <select data-testid="printer-columns" value={config.columns} onChange={(e) => change({ columns: Number(e.target.value) as HardwareConfig['columns'] })}>
              <option value={48}>80mm paper (48 characters a line, most printers)</option>
              <option value={42}>80mm paper (42 characters a line)</option>
              <option value={32}>58mm paper (32 characters a line)</option>
            </select>
          </label>
          <div className="three">
            <label>
              Character set
              <select data-testid="printer-codepage" value={config.codepage} onChange={(e) => change({ codepage: e.target.value as Codepage })}>
                {(Object.keys(CODEPAGES) as Codepage[]).map((c) => <option key={c} value={c}>{CODEPAGES[c].label}</option>)}
              </select>
            </label>
            <label>
              Cutting the paper
              <select data-testid="printer-cut" value={config.cut} onChange={(e) => change({ cut: e.target.value as HardwareConfig['cut'] })}>
                <option value="partial">Cut, leaving a small tab (most printers)</option>
                <option value="full">Cut right through</option>
                <option value="none">Do not cut (tear by hand)</option>
              </select>
            </label>
            <label>
              Blank lines before the cut
              <select data-testid="printer-feed" value={config.feedLines} onChange={(e) => change({ feedLines: Number(e.target.value) })}>
                {[0, 1, 2, 3, 4, 5, 6, 7, 8].map((n) => <option key={n} value={n}>{n}{n === 4 ? ' (most printers)' : ''}</option>)}
              </select>
            </label>
          </div>
          <label className="tick">
            <input type="checkbox" checked={config.autoPrint} onChange={(e) => change({ autoPrint: e.target.checked })} />
            Print a receipt for every sale
          </label>
          <div className="bar-buttons">
            <button onClick={() => void test()} disabled={busy}>Print test receipt</button>
          </div>
          {note && <p className={note.kind === 'ok' ? 'good' : 'error'} role="status" data-testid="printer-note">{note.text}</p>}
          <ul className="faults muted">
            <li><b>Nothing came out:</b> check the power, the paper and the cable. A USB printer must be listed in Windows first.</li>
            <li><b>The row of dashes wraps onto a second line:</b> choose a narrower paper width.</li>
            <li><b>The £ is a strange letter:</b> try the next character set, then print again.</li>
            <li><b>The paper is cut through the words, or not cut:</b> change the cutting, or add blank lines before the cut.</li>
            <li><b>Rubbish letters from a printer on a COM port:</b> try a different speed.</li>
          </ul>
        </>
      )}
    </section>
  )
}

export function DrawerCard() {
  const [config, change] = useHardware()
  const [note, setNote] = useState<Note>(null)
  const [busy, setBusy] = useState(false)
  const drawer = config.drawer

  async function test() {
    setBusy(true)
    setNote(null)
    setNote(describe(await window.till.hardware.testDrawer(), drawer.kind === 'serial' ? `Sent to ${drawer.port}. The drawer should have opened.` : 'Sent to the printer. The drawer should have opened.'))
    setBusy(false)
  }

  return (
    <section className="card wide">
      <h2>Cash drawer</h2>
      <label>
        Where is the cash drawer plugged in?
        <select
          data-testid="drawer-kind" value={drawer.kind}
          onChange={(e) => {
            const k = e.target.value
            setNote(null)
            change({ drawer: k === 'printer' ? { kind: 'printer', pin: 2, pulseMs: 50 } : k === 'serial' ? { kind: 'serial', port: '', baud: 9600 } : { kind: 'none' } })
          }}
        >
          <option value="printer">Into the back of the receipt printer (most drawers)</option>
          <option value="serial">Into the till itself (Windows shows it as a COM port)</option>
          <option value="none">There is no cash drawer</option>
        </select>
        <small className="muted">It opens on cash sales, cash refunds, cashback, paid out, cash lifts and an approved "Open drawer".</small>
      </label>

      {drawer.kind === 'printer' && (
        <div className="add-offer">
          <label>
            Which wire
            <select data-testid="drawer-pin" value={drawer.pin} onChange={(e) => change({ drawer: { ...drawer, pin: Number(e.target.value) === 5 ? 5 : 2 } })}>
              <option value={2}>Pin 2 (most drawers)</option>
              <option value={5}>Pin 5</option>
            </select>
          </label>
          <label>
            Length of the pulse
            <select data-testid="drawer-pulse" value={drawer.pulseMs} onChange={(e) => change({ drawer: { ...drawer, pulseMs: (Number(e.target.value) === 200 ? 200 : Number(e.target.value) === 100 ? 100 : 50) } })}>
              <option value={50}>Short (most drawers)</option>
              <option value={100}>Longer</option>
              <option value={200}>Longest</option>
            </select>
          </label>
        </div>
      )}
      {drawer.kind === 'printer' && config.printer.kind === 'none' && <p className="muted">Choose the receipt printer above first: the drawer is opened through it.</p>}

      {drawer.kind === 'serial' && (
        <PortPicker testid="drawer-port" port={drawer.port} baud={drawer.baud} onChange={(port, baud) => change({ drawer: { kind: 'serial', port, baud } })} />
      )}

      {drawer.kind !== 'none' && (
        <>
          <div className="bar-buttons">
            <button onClick={() => void test()} disabled={busy}>Test drawer</button>
          </div>
          {note && <p className={note.kind === 'ok' ? 'good' : 'error'} role="status" data-testid="drawer-note">{note.text}</p>}
          <p className="muted">Nothing happened? {drawer.kind === 'printer' ? 'Try the other pin, then the longer pulse. Check the drawer is unlocked with its key and its cable is in the printer socket marked DK or with a drawer symbol.' : 'Try the next port in the list. Check the drawer is unlocked with its key.'}</p>
        </>
      )}
    </section>
  )
}

export function CardMachineCard() {
  const [config, change] = useHardware()
  return (
    <section className="card wide">
      <h2>Card machine</h2>
      <label>
        Card payments
        <select data-testid="card-mode" value={config.card} onChange={(e) => change({ card: e.target.value === 'off' ? 'off' : 'terminal' })}>
          <option value="terminal">The shop's own card machine (any provider)</option>
          <option value="off">No card payments on this till</option>
        </select>
        <small className="muted">The cashier types the amount into the card machine and confirms on the till that it was approved. At the end of the day the Z report compares the till's card total with the card machine's.</small>
      </label>
    </section>
  )
}

export function LockCard({ hasStaff }: { hasStaff: boolean }) {
  const [config, change] = useHardware()
  return (
    <section className="card wide">
      <h2>Locking the till</h2>
      <label>
        Lock the till by itself
        <select data-testid="auto-lock" value={config.autoLock} onChange={(e) => change({ autoLock: e.target.value as AutoLockMode })}>
          {(Object.keys(AUTO_LOCK_WORDS) as AutoLockMode[]).map((mode) => <option key={mode} value={mode}>{AUTO_LOCK_WORDS[mode]}</option>)}
        </select>
        <small className="muted">
          A locked till shows "Who is using the till?" and needs a PIN. It never locks with items in the basket or while taking payment.
          {!hasStaff && ' This does nothing until staff have been added above: with no staff the till has no PINs.'}
        </small>
      </label>
    </section>
  )
}

export function ReceiptDetailsCard({ binding }: { binding: Binding }) {
  const [details, setDetails] = useState<ShopDetails | null>(null)
  const [note, setNote] = useState<Note>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => { void window.till.hardware.getShopDetails().then(setDetails) }, [])
  if (!details) return null

  const set = (patch: Partial<ShopDetails>) => { setDetails({ ...details, ...patch }); setNote(null) }

  async function save() {
    if (!details) return
    setBusy(true)
    try {
      await saveShopDetails(binding, details)
      setNote({ kind: 'ok', text: 'Saved. Every till in this shop will print these.' })
    } catch (err) {
      setNote({ kind: 'bad', text: (err as Error).message })
    }
    setBusy(false)
  }

  return (
    <section className="card wide">
      <h2>What the receipt says</h2>
      <label>Shop name<input data-testid="shop-name" value={details.name} maxLength={80} onChange={(e) => set({ name: e.target.value })} /></label>
      <label>Address<textarea data-testid="shop-address" rows={3} value={details.address ?? ''} maxLength={300} onChange={(e) => set({ address: e.target.value })} /></label>
      <label>VAT number<input data-testid="shop-vat" value={details.vatNumber ?? ''} maxLength={30} placeholder="leave empty if not VAT registered" onChange={(e) => set({ vatNumber: e.target.value })} /></label>
      <label>Message at the bottom<input data-testid="shop-footer" value={details.footer ?? ''} maxLength={300} placeholder="for example: Thank you for shopping with us" onChange={(e) => set({ footer: e.target.value })} /></label>
      <div className="bar-buttons"><button className="primary" onClick={() => void save()} disabled={busy}>{busy ? 'Saving…' : 'Save receipt details'}</button></div>
      {note && <p className={note.kind === 'ok' ? 'good' : 'error'} role="status" data-testid="details-note">{note.text}</p>}
    </section>
  )
}
