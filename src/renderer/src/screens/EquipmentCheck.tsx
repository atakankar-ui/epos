// "Check this till's equipment": one step per screen, big buttons, plain words. It is how the shop
// proves the real printer, drawer, scanner and customer display work, and makes a report to send back.
import { useCallback, useEffect, useState } from 'react'
import { useScanCheck, ScanResult } from './Equipment'
import { allAnswered, emptyCheck, STEP_NAMES, STEPS, type EquipmentCheck, type StepAnswer, type StepId } from '../../../shared/equipment'
import { defaultHardware, type HardwareConfig } from '../../../shared/hardware'
import type { ScanCheck } from '../../../shared/scanner'
import type { ProductIndex } from '../../../shared/products'
import type { ReceiptLine } from '../../../shared/escpos'

type Note = { ok: boolean; text: string } | null
const LINK_WORDS = { online: 'Online', offline: 'Offline', signin: 'Sign-in needed' } as const
const date = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
const clean = (err: unknown) => (err as Error).message.replace(/^Error invoking remote method '[^']+': Error: /, '')

export function EquipmentCheckCard({ link, waiting, index, autoStart }: { link: keyof typeof LINK_WORDS; waiting: number; index: ProductIndex | null; autoStart?: boolean }) {
  const [check, setCheck] = useState<EquipmentCheck | null>(null)
  const [open, setOpen] = useState(!!autoStart)
  useEffect(() => { void window.till.equipment.get().then(setCheck, () => setCheck(emptyCheck)) }, [])
  if (!check) return null
  const failed = STEPS.filter((s) => check.answers[s]?.answer === 'no')

  return (
    <section className="card wide check-card">
      <h2>Check this till's equipment</h2>
      <p className={check.completedAt ? (failed.length ? 'error' : 'good') : 'muted'} data-testid="check-status" role="status">
        {!check.completedAt ? 'Not checked yet. It takes about five minutes and checks the printer, cash drawer, scanner, customer display, card machine routine and internet, one at a time.'
          : failed.length ? `Checked on ${date(check.completedAt)}. Not working: ${failed.map((s) => STEP_NAMES[s].toLowerCase()).join(', ')}.`
            : `Checked on ${date(check.completedAt)}. Everything worked.`}
      </p>
      <div className="bar-buttons">
        <button className="primary" onClick={() => setOpen(true)} data-testid="check-start">{check.completedAt ? 'Check again' : 'Start the check'}</button>
      </div>
      {open && <Wizard start={check} link={link} waiting={waiting} index={index} onClose={(next) => { setCheck(next); setOpen(false) }} />}
    </section>
  )
}

function Wizard({ start, link, waiting, index, onClose }: { start: EquipmentCheck; link: keyof typeof LINK_WORDS; waiting: number; index: ProductIndex | null; onClose: (check: EquipmentCheck) => void }) {
  const [check, setCheck] = useState<EquipmentCheck>({ completedAt: null, answers: {} })
  const [at, setAt] = useState(0) // which step; STEPS.length = the summary
  const [config, setConfig] = useState<HardwareConfig>(defaultHardware)
  const [note, setNote] = useState<Note>(null)
  const [busy, setBusy] = useState(false)
  const [help, setHelp] = useState(false) // "No" was pressed: show what to try
  const [scanning, setScanning] = useState(false)
  const [scan, setScan] = useState<ScanCheck | null>(null)
  const [report, setReport] = useState<string[] | null>(null)
  const [saved, setSaved] = useState<Note>(null)
  const step: StepId | undefined = STEPS[at]

  useEffect(() => { void window.till.hardware.getConfig().then(setConfig) }, [])
  useScanCheck(scanning, config.scanner, (result) => { setScanning(false); setScan(result) })

  // Every answer is saved as it is given, so a check that is interrupted is not lost.
  const answer = useCallback(async (id: StepId, value: StepAnswer, detail?: string) => {
    const next: EquipmentCheck = { completedAt: null, answers: { ...check.answers, [id]: { answer: value, at: new Date().toISOString(), ...(detail ? { detail } : {}) } } }
    // Steps not reached yet keep their answers from the last check until they are redone.
    const merged: EquipmentCheck = { completedAt: null, answers: { ...start.answers, ...next.answers } }
    setCheck(next)
    setNote(null); setHelp(false); setScan(null); setScanning(false)
    const stored = await window.till.equipment.save(allAnswered(next) ? { ...next, completedAt: new Date().toISOString() } : merged).catch(() => merged)
    if (allAnswered(next)) setCheck(stored)
    setAt((n) => n + 1)
  }, [check, start])

  useEffect(() => {
    if (at === STEPS.length) void window.till.equipment.report(LINK_WORDS[link]).then(setReport, () => setReport(null))
  }, [at, link])

  async function run(work: () => Promise<{ ok: boolean; message?: string }>, done: string) {
    setBusy(true)
    setNote(null)
    try {
      const result = await work()
      setNote(result.ok ? { ok: true, text: done } : { ok: false, text: result.message ?? 'It did not work.' })
    } catch (err) { setNote({ ok: false, text: clean(err) }) }
    setBusy(false)
  }

  const yesNo = (id: StepId, yes = 'Yes, it worked', detail?: string) => (
    <div className="check-answers">
      <button className="primary" onClick={() => void answer(id, 'yes', detail)} data-testid="check-yes">{yes}</button>
      <button className="danger" onClick={() => setHelp(true)} data-testid="check-no">No</button>
    </div>
  )
  const whenNo = (id: StepId, tips: string[], retry: () => void) => help && (
    <div className="check-help" data-testid="check-help">
      <p><b>Try this, one thing at a time:</b></p>
      <ul className="faults">{tips.map((t) => <li key={t}>{t}</li>)}</ul>
      <div className="check-answers">
        <button onClick={() => { setHelp(false); setNote(null); retry() }} data-testid="check-retry">Try again</button>
        <button onClick={() => void answer(id, 'no', note && !note.ok ? note.text : undefined)} data-testid="check-give-up">Still not working: carry on</button>
      </div>
      <p className="muted">To change a setting, press "Stop the check", change it in the card further down this page, and start the check again.</p>
    </div>
  )
  const notFitted = (id: StepId, words: string) => <button className="check-skip" onClick={() => void answer(id, 'none')} data-testid="check-none">{words}</button>

  const hasPrinter = config.printer.kind !== 'none'
  const hasDrawer = config.drawer.kind === 'serial' || (config.drawer.kind === 'printer' && hasPrinter)
  const hasDisplay = config.display.kind !== 'off'
  const testPrint = () => void run(window.till.hardware.testPrint, 'Sent to the printer.')
  const testDrawer = () => void run(window.till.hardware.testDrawer, 'The open signal was sent.')
  const testDisplay = () => void run(window.till.display.test, 'Sent to the customer display.')

  return (
    <div className="overlay" role="dialog" aria-label="Equipment check">
      <div className="tender check" data-testid="check">
        <header className="tender-top">
          <div>
            <span className="muted">{step ? `Step ${at + 1} of ${STEPS.length}` : 'Finished'}</span>
            <h2>{step ? STEP_NAMES[step] : 'The equipment report'}</h2>
          </div>
          <button onClick={() => void window.till.equipment.get().then(onClose, () => onClose(start))} data-testid="check-close">{step ? 'Stop the check' : 'Done'}</button>
        </header>

        {step === 'printer' && (hasPrinter ? (
          <>
            <p className="big">Press the button. A short test receipt should print.</p>
            <button className="check-do" onClick={testPrint} disabled={busy}>{busy ? 'Printing…' : 'Print the test receipt'}</button>
            {note && <p className={note.ok ? 'good' : 'error'} role="status" data-testid="check-note">{note.text}</p>}
            <p className="big">Did it print, with a proper £ sign and the row of dashes on one line?</p>
            {yesNo('printer')}
            {whenNo('printer', [
              'Nothing came out: check the printer is switched on, has paper, and its cable is in at both ends.',
              'A USB printer must be listed in Windows first (Settings, Printers & scanners). Then choose it in the Receipt printer card.',
              'The dashes wrap onto a second line: choose a narrower paper width.',
              'The £ is a strange letter: choose the next character set.',
              'The paper is not cut, or cut through the words: change the cutting or the blank lines before the cut.',
            ], testPrint)}
          </>
        ) : (
          <>
            <p className="big">No printer has been chosen on this till yet.</p>
            <p className="muted">If the till has a printer: stop the check, choose how it is connected in the Receipt printer card, then start the check again.</p>
            {notFitted('printer', 'This till has no receipt printer: carry on')}
          </>
        ))}

        {step === 'drawer' && (hasDrawer ? (
          <>
            <p className="big">Press the button. The cash drawer should spring open.</p>
            <button className="check-do" onClick={testDrawer} disabled={busy}>{busy ? 'Opening…' : 'Open the drawer'}</button>
            {note && <p className={note.ok ? 'good' : 'error'} role="status" data-testid="check-note">{note.text}</p>}
            <p className="big">Did the drawer open?</p>
            {yesNo('drawer')}
            {whenNo('drawer', [
              'Check the drawer is unlocked with its key (the lock must be upright, not turned).',
              "Check the drawer's cable is in the socket on the back of the printer (marked DK or with a drawer symbol), not in a phone or network socket.",
              'In the Cash drawer card try the other pin, then the longer pulse.',
              'If the drawer plugs into the till itself and not the printer, choose "Into the till itself" in the Cash drawer card.',
            ], testDrawer)}
          </>
        ) : (
          <>
            <p className="big">No cash drawer is set up on this till{config.drawer.kind === 'printer' ? ' (it opens through the printer, and no printer is chosen)' : ''}.</p>
            <p className="muted">If the till has a drawer: stop the check, say where it is plugged in in the Cash drawer card, then start the check again.</p>
            {notFitted('drawer', 'This till has no cash drawer: carry on')}
          </>
        ))}

        {step === 'scanner' && (
          <>
            <p className="big">{scanning ? 'Scan any product now…' : scan ? 'This is what the scanner sent:' : 'Press the button, then scan any product.'}</p>
            {!scanning && <button className="check-do" onClick={() => { setScan(null); setHelp(false); setScanning(true) }} data-testid="check-scan">{scan ? 'Scan again' : 'Ready to scan'}</button>}
            {scan && <ScanResult result={scan} index={index} />}
            {scan && (scan.good ? yesNo('scanner', 'Yes, that is the barcode I scanned', `${scan.msPerKey} ms a key, ends with ${scan.ending}`) : (
              <div className="check-answers">
                <button onClick={() => { setScan(null); setScanning(true) }} data-testid="check-retry">Try again</button>
                <button onClick={() => void answer('scanner', 'no', scan.verdict.slice(0, 200))} data-testid="check-give-up">Still not working: carry on</button>
              </div>
            ))}
            {whenNo('scanner', ['Scan a normal product barcode, held about a hand away from the scanner.', 'If the number shown is different from the one printed under the barcode, tell Atakan what both say.'], () => { setScan(null); setScanning(true) })}
            {!scan && !scanning && notFitted('scanner', 'This till has no scanner: carry on')}
          </>
        )}

        {step === 'display' && (hasDisplay ? (
          <>
            <p className="big">Press the button, then look at the customer's side.</p>
            <button className="check-do" onClick={testDisplay} disabled={busy}>Show a test on the customer display</button>
            {note && <p className={note.ok ? 'good' : 'error'} role="status" data-testid="check-note">{note.text}</p>}
            <p className="big">Can the customer see "Test item" and a total of £2.98?</p>
            {yesNo('display')}
            {whenNo('display', [
              'A second screen: check its cable, and that Windows is set to "Extend these displays" (right-click the desktop, Display settings).',
              'A second screen showing the till itself: in the Customer display card press Show on each screen and choose the one facing the customer.',
              'A two-line display: try the next port, then the other speed, then the other kind.',
            ], testDisplay)}
          </>
        ) : (
          <>
            <p className="big">No customer display is set up on this till.</p>
            <p className="muted">If the till has one: stop the check, choose it in the Customer display card, then start the check again.</p>
            {notFitted('display', 'This till has no customer display: carry on')}
          </>
        ))}

        {step === 'card' && (config.card === 'off' ? (
          <>
            <p className="big">Card payments are switched off on this till.</p>
            {notFitted('card', 'This till does not take cards: carry on')}
          </>
        ) : (
          <>
            <p className="big">The till and the card machine are not connected. This is the routine for every card sale:</p>
            <ol className="check-list">
              <li>Press <b>Card</b> on the till. It shows the amount.</li>
              <li>Type that amount into the card machine and let the customer pay.</li>
              <li>Wait until the card machine says <b>APPROVED</b>.</li>
              <li>Only then press <b>Yes, approved</b> on the till. If it was declined, press <b>No</b>: nothing is saved.</li>
            </ol>
            <p className="muted">At the end of the day the Z report asks for the card machine's own total and shows any difference.</p>
            <div className="check-answers">
              <button className="primary" onClick={() => void answer('card', 'yes')} data-testid="check-yes">Yes, everyone who uses the till knows this</button>
              <button onClick={() => void answer('card', 'none')} data-testid="check-none">This till does not take cards</button>
            </div>
          </>
        ))}

        {step === 'internet' && (
          <>
            <p className="big">The till says: <b data-testid="check-link">{LINK_WORDS[link]}</b>{waiting > 0 ? `, with ${waiting} waiting to send` : ', and everything has been sent'}.</p>
            <p className="muted">The till sells with no internet and sends its sales when the connection is back. This step only checks that it can reach the shop's records today.</p>
            <div className="check-answers">
              <button className="primary" disabled={link !== 'online'} onClick={() => void answer('internet', 'yes')} data-testid="check-yes">Yes, it says Online</button>
              <button className="danger" onClick={() => setHelp(true)} data-testid="check-no">No</button>
            </div>
            {help && (
              <div className="check-help" data-testid="check-help">
                <ul className="faults">
                  <li>Offline: check the network cable or Wi-Fi on this PC. Can it open a website?</li>
                  <li>Sign-in needed: stop the check and sign in again in the "Sign in again" card on this page.</li>
                </ul>
                <div className="check-answers"><button onClick={() => void answer('internet', 'no', LINK_WORDS[link])} data-testid="check-give-up">Still not online: carry on</button></div>
              </div>
            )}
          </>
        )}

        {!step && (
          <>
            <p className={STEPS.some((s) => check.answers[s]?.answer === 'no') ? 'error' : 'good'} data-testid="check-summary">
              {STEPS.some((s) => check.answers[s]?.answer === 'no') ? 'Some things did not work. Send this report to Atakan so they can be put right.' : 'Everything that was checked worked. Send this report to Atakan so he knows.'}
            </p>
            <pre className="paper" data-testid="check-report">{report ? report.join('\n') : 'Making the report…'}</pre>
            <div className="check-answers">
              <button disabled={!report || !hasPrinter} onClick={() => void window.till.hardware.printLines((report ?? []).map((text): ReceiptLine => (text ? { kind: 'text', text } : { kind: 'blank' }))).then((r) => setSaved(r.ok ? { ok: true, text: 'Report printed.' } : { ok: false, text: `Not printed: ${r.message}` }))} data-testid="check-print">Print the report</button>
              <button disabled={!report} onClick={() => void window.till.equipment.saveReport(LINK_WORDS[link]).then((file) => setSaved({ ok: true, text: `Saved on the Desktop: ${file.split(/[\\/]/).pop()}` }), (err) => setSaved({ ok: false, text: `Not saved: ${clean(err)}` }))} data-testid="check-save">Save the report on the Desktop</button>
            </div>
            {saved && <p className={saved.ok ? 'good' : 'error'} role="status" data-testid="check-saved">{saved.text}</p>}
            <p className="muted">Photograph the printed report, or send the saved file. It holds settings and answers only: no passwords, PINs or sales figures.</p>
          </>
        )}
      </div>
    </div>
  )
}
