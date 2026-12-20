// Start of day (the float), and the X and Z reports.
import { useCallback, useEffect, useRef, useState } from 'react'
import { createScanFilter, SCAN_IGNORED } from '../lib/scanFilter'
import { formatPence, keyedPence } from '../../../shared/money'
import { toText } from '../../../shared/escpos'
import { buildReport, reportLines, type DayInfo, type Report } from '../../../shared/report'
import { auditRow } from '../../../shared/audit'
import type { Binding } from '../../../shared/local'
import type { TillTools } from './Till'
import type { UpdateState } from '../../../shared/updates'

const KEYS = ['7', '8', '9', '4', '5', '6', '1', '2', '3', '0', '00', 'C']
const BIG_FLOAT_PENCE = 100_000 // £1,000
const clean = (err: unknown) => (err as Error).message.replace(/^Error invoking remote method '[^']+': Error: /, '')
const date = (iso: string) => new Date(iso).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

// A keypad for typing an amount of money in pence. Stray keys go here, not to the basket. A barcode scan
// is not an amount: it is recognised by its speed and ignored, and its Enter starts nothing.
function MoneyPad({ value, onChange, onEnter }: { value: string; onChange: (v: string) => void; onEnter: () => void }) {
  const filter = useRef(createScanFilter())
  const beforeBurst = useRef('')
  const [note, setNote] = useState(false)
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      event.stopPropagation()
      const key = filter.current.feed(event)
      if (key.kind === 'hold') { event.preventDefault(); if (key.confirmed) { onChange(beforeBurst.current); setNote(true) } return }
      if (key.kind === 'scan') { event.preventDefault(); setNote(true); return }
      if (key.begins) beforeBurst.current = value
      if (/^\d$/.test(event.key)) { setNote(false); onChange((value + event.key).slice(0, 7)) }
      else if (event.key === 'Backspace') onChange(value.slice(0, -1))
      else if (event.key === 'Enter') { event.preventDefault(); onEnter() }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onChange, onEnter, value])
  return (
    <>
      <div className="entry" data-testid="money">{formatPence(keyedPence(value) ?? 0)}</div>
      {note && <p className="error" role="status" data-testid="scan-ignored">{SCAN_IGNORED}</p>}
      <div className="keys">
        {KEYS.map((key) => <button key={key} className={key === 'C' ? 'key clear' : 'key'} onClick={() => { setNote(false); onChange(key === 'C' ? '' : (value + key).slice(0, 7)) }}>{key}</button>)}
      </div>
    </>
  )
}

// Shown when no trading day is open: the cashier says how much cash is in the drawer, and the day begins.
export function StartDay({ tools, onStarted, onReports, update, equipmentChecked, onEquipment }: {
  tools: TillTools; onStarted: (day: DayInfo) => void; onReports: () => void; update?: UpdateState | null
  equipmentChecked?: boolean // false = the equipment check has never been finished on this PC
  onEquipment?: () => void
}) {
  const [typed, setTyped] = useState('')
  const [error, setError] = useState<string | null>(null)
  // If the last backup failed, say so here: this is the page someone looks at every morning.
  const [backupProblem, setBackupProblem] = useState<string | null>(null)
  useEffect(() => { void window.till.backup.status().then((s) => setBackupProblem(s.lastError), () => undefined) }, [])

  // A float this large is far more likely a slip than the truth: ask once more before opening the day.
  const [sure, setSure] = useState<number | null>(null)
  const start = useCallback(async () => {
    const float = keyedPence(typed) ?? 0
    if (float > BIG_FLOAT_PENCE && sure !== float) { setSure(float); return setError(`${formatPence(float)} is a very large float. If that really is what is in the drawer, press Start the day again. If not, press C and type it again.`) }
    try {
      onStarted(await window.till.local.openDay({ id: crypto.randomUUID(), openedBy: tools.staffId, floatPence: keyedPence(typed) ?? 0, at: new Date().toISOString() }))
    } catch (err) { setError(clean(err)) }
  }, [onStarted, sure, tools.staffId, typed])

  return (
    <main className="centre">
      <div className="card gate">
        {update?.state === 'ready' && (
          <div className="update-ready" data-testid="update-ready">
            <p><strong>A new version of the till is ready (v{update.version}).</strong> It takes about a minute. The till closes and opens again by itself.</p>
            <button className="primary" onClick={() => void window.till.updates.install()}>Update now</button>
          </div>
        )}
        {backupProblem && <p className="error" role="alert" data-testid="backup-problem">Yesterday's backup of this till did not work. {backupProblem} Open Setup, Backup, and press "Back up now".</p>}
        <h1>Start the day</h1>
        <p className="muted">How much cash is in the drawer to start with (the float)? Type it in pence: 5000 is £50.00. Leave it at £0.00 if the drawer is empty.</p>
        <MoneyPad value={typed} onChange={setTyped} onEnter={() => void start()} />
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary take" onClick={() => void start()}>Start the day</button>
        <button onClick={onReports}>Past reports</button>
        {/* A reminder only: it never stops the day being started. */}
        {equipmentChecked === false && onEquipment && (
          <button className="gate-note" onClick={onEquipment} data-testid="equipment-note">Equipment not checked yet<small className="muted"> · check the printer, drawer and scanner (5 minutes)</small></button>
        )}
      </div>
    </main>
  )
}

type View = { report: Report; note?: string }

export function Reports({ binding, day, tools, seeFigures, onClosed, onClose }: {
  binding: Binding
  seeFigures: boolean // false for a cashier: the list of past reports shows no takings
  day: DayInfo | null // the open day, if there is one
  tools: TillTools
  onClosed: () => void // a Z report closed the day
  onClose: () => void
}) {
  const [view, setView] = useState<View | null>(null)
  const [counting, setCounting] = useState(false)
  const [counted, setCounted] = useState('')
  const [countStep, setCountStep] = useState<'cash' | 'card'>('cash')
  const [cashCount, setCashCount] = useState<number | null>(null)
  const [cardOn, setCardOn] = useState(true)
  const [hadCashback, setHadCashback] = useState(false) // cashback was given today: the card check cannot be skipped
  const [past, setPast] = useState<DayInfo[]>([])
  const [columns, setColumns] = useState(48)
  const [shop, setShop] = useState({ name: binding.orgName, address: null as string | null, vatNumber: null as string | null, footer: null as string | null })
  const [error, setError] = useState<string | null>(null)
  const [printNote, setPrintNote] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  const loadPast = useCallback(() => window.till.local.listDays(30).then((days) => setPast(days.filter((d) => d.report))), [])
  useEffect(() => {
    void loadPast()
    void window.till.hardware.getConfig().then((c) => { setColumns(c.columns); setCardOn(c.card !== 'off') })
    void window.till.hardware.getShopDetails().then(setShop)
  }, [loadPast])

  // Reports show the takings, so with staff set up they need a manager.
  const allowed = async (title: string) => !tools.hasStaff || (await tools.ask({ title, manager: true, reasons: [] })) !== null

  async function print(report: Report) {
    setPrintNote(null)
    const result = await window.till.hardware.printLines(reportLines(report, report.shop ?? shop)) // a past report prints as it was that day
    setPrintNote(result.ok ? { ok: true, text: 'Report printed.' } : { ok: false, text: `Not printed: ${result.message}` })
  }

  async function xReport() {
    if (!day || busy || !(await allowed('X report'))) return
    setBusy(true)
    setError(null)
    try {
      const report = buildReport({ kind: 'X', tillName: binding.tillName, ...(await window.till.local.dayData(day.id)), at: new Date() })
      await tools.log({ action: 'x_report', reason: null, amountPence: report.netPence, details: { z_number: report.zNumber, report } })
      setView({ report })
      void print(report)
    } catch (err) { setError(clean(err)) }
    setBusy(false)
  }

  // Step 1: the cash count (or skip). Step 2, when the till takes cards: the card machine's own total (or skip).
  function cashStepDone(countedPence: number | null) {
    setCashCount(countedPence)
    setCounted('')
    if (cardOn) {
      // On a day with cashback the card machine's total is the only check that the cash handed over
      // matches what the cards were charged, so that step cannot be skipped.
      if (day) void window.till.local.dayData(day.id).then((data) => setHadCashback(data.sales.some((s) => (s.cashbackPence ?? 0) > 0)), () => undefined)
      setCountStep('card')
    } else void zReport(countedPence, null)
  }

  async function zReport(countedPence: number | null, cardMachinePence: number | null) {
    if (!day || busy) return
    setBusy(true)
    setError(null)
    try {
      const at = new Date()
      const report: Report = { ...buildReport({ kind: 'Z', tillName: binding.tillName, ...(await window.till.local.dayData(day.id)), at, countedPence, cardMachinePence }), shop }
      // The day is closed and its log entry written in one step on the till: never one without the other.
      await window.till.local.closeDay({ id: day.id, closedBy: tools.staffId, countedPence, at: at.toISOString(), report }, auditRow({
        id: crypto.randomUUID(), orgId: binding.orgId, tillId: binding.tillId, at, staffId: tools.staffId,
        action: 'z_report', reason: null, amountPence: report.netPence, details: { z_number: report.zNumber, day_session_id: day.id },
      }))
      // From here the day is closed whatever else happens, so the till must leave the selling screen now.
      onClosed()
      setCounting(false)
      setCounted('')
      setCountStep('cash')
      setView({ report, note: 'The day is closed. Start a new day when you are ready to sell again.' })
      void loadPast()
      void print(report)
    } catch (err) { setError(clean(err)) }
    setBusy(false)
  }

  if (view) {
    return (
      <div className="overlay" role="dialog" aria-label={`${view.report.kind} report`}>
        <div className="tender report">
          <header className="tender-top">
            <h2>{view.report.kind} report · Z number {view.report.zNumber}</h2>
            <span className="row3">
              <button onClick={() => void print(view.report)}>Print</button>
              <button className="primary" onClick={() => { setView(null); setPrintNote(null) }}>Back</button>
            </span>
          </header>
          {view.note && <p className="good">{view.note}</p>}
          {printNote && <p className={printNote.ok ? 'good' : 'error'} role="status">{printNote.text}</p>}
          <pre className="paper" data-testid="report">{toText(reportLines(view.report, view.report.shop ?? shop), columns)}</pre>
        </div>
      </div>
    )
  }

  if (counting) {
    return (
      <div className="overlay" role="dialog" aria-label="Count the cash">
        <div className="tender approval">
          {countStep === 'cash' ? (
            <>
              <h2>Z report: count the cash</h2>
              <p className="muted">Count all the cash in the drawer, float included, and type the total in pence. The report will show whether it is over or short.</p>
              <MoneyPad value={counted} onChange={setCounted} onEnter={() => undefined} />
              {error && <p className="error" role="alert">{error}</p>}
              <button className="primary take" onClick={() => cashStepDone(keyedPence(counted))} disabled={busy || !counted}>{cardOn ? 'Next' : 'Close the day'}</button>
              <button onClick={() => cashStepDone(null)} disabled={busy}>Skip the cash count</button>
            </>
          ) : (
            <>
              <h2>Z report: the card machine's total</h2>
              <p className="muted">Run the end-of-day report on the card machine and type its total for today in pence (sales less refunds; cashback is already part of the card machine's total). The report will show whether the till and the card machine agree.</p>
              <MoneyPad value={counted} onChange={setCounted} onEnter={() => undefined} />
              {error && <p className="error" role="alert">{error}</p>}
              <button className="primary take" onClick={() => void zReport(cashCount, keyedPence(counted))} disabled={busy || !counted}>Close the day</button>
              {hadCashback
                ? <p className="muted" data-testid="card-check-needed">Cashback was given today, so the card machine's total is needed to close the day.</p>
                : <button onClick={() => void zReport(cashCount, null)} disabled={busy}>Skip the card check and close the day</button>}
            </>
          )}
          <button onClick={() => { setCounting(false); setCounted(''); setCountStep('cash') }} disabled={busy}>Cancel</button>
        </div>
      </div>
    )
  }

  return (
    <div className="overlay" role="dialog" aria-label="Reports">
      <div className="tender approval">
        <header className="tender-top"><h2>Reports</h2><button onClick={onClose}>Close</button></header>
        {error && <p className="error" role="alert">{error}</p>}
        {day ? (
          <div className="reasons">
            <button onClick={() => void xReport()} disabled={busy}>X report<small className="muted"> · the day so far, nothing is reset</small></button>
            <button disabled={busy} onClick={async () => {
              const waiting = (await window.till.local.getParked()).length
              if (waiting > 0) return setError(`${waiting} parked ${waiting === 1 ? 'sale is' : 'sales are'} still waiting. Bring ${waiting === 1 ? 'it' : 'them'} back and finish or void ${waiting === 1 ? 'it' : 'them'} before closing the day.`)
              if (await allowed('Z report: close the day')) setCounting(true)
            }}>Z report<small className="muted"> · end of day, closes the day</small></button>
          </div>
        ) : <p className="muted">No day is open. Start the day to sell and to run an X or Z report.</p>}
        <p className="muted">Past Z reports on this till:</p>
        <ul className="results">
          {past.map((d) => (
            <li key={d.id}><button onClick={async () => { if (await allowed(`Z report ${d.zNumber}`)) setView({ report: d.report! }) }}>
              <span className="name">Z number {d.zNumber}<small>{date(d.openedAt)} to {date(d.closedAt!)}</small></span>
              {seeFigures && <span className="amount">{formatPence(d.report!.netPence)}</span>}
            </button></li>
          ))}
          {past.length === 0 && <li className="muted none">None yet.</li>}
        </ul>
      </div>
    </div>
  )
}
