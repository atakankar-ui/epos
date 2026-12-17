// The till's dashboard: today's figures at the top, then every job that is not "sell an item",
// grouped by what it is for. It replaced the long Menu list (v0.15.0).
// It only reads: opening it writes nothing to the log (unlike an X report).
import { useEffect, useState } from 'react'
import { formatPence } from '../../../shared/money'
import { buildReport, type Report } from '../../../shared/report'
import { vatRegistered } from '../../../shared/receipt'

export type DashAction = {
  id: string // also the test id: dash-<id>
  title: string
  hint: string
  onPress: () => void
  tone?: 'danger'
}
export type DashGroup = { name: string; actions: DashAction[] }

export function Dashboard({ dayId, tillName, who, seeFigures, waiting, parked, groups, onSetup, onClose }: {
  dayId: string
  tillName: string
  who: string | null // the name of whoever is signed in
  seeFigures: boolean // takings are for managers (or everyone, while the shop has no staff set up)
  waiting: number // records not yet sent to the shop's database
  parked: number
  groups: DashGroup[]
  onSetup: () => void
  onClose: () => void
}) {
  const [report, setReport] = useState<Report | null>(null)
  const [failed, setFailed] = useState(false)
  const [registered, setRegistered] = useState(false) // the shop has a VAT number
  useEffect(() => { void window.till.hardware.getShopDetails().then((shop) => setRegistered(vatRegistered(shop)), () => undefined) }, [])

  useEffect(() => {
    if (!seeFigures) return
    let live = true
    window.till.local.dayData(dayId)
      .then((data) => { if (live) setReport(buildReport({ kind: 'X', tillName, ...data, at: new Date() })) })
      .catch(() => { if (live) setFailed(true) })
    return () => { live = false }
  }, [dayId, seeFigures, tillName])

  // Escape closes it, like every other page on the till. Nothing typed here reaches the basket.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const money = (pence: number | undefined) => (report && pence !== undefined ? formatPence(pence) : failed ? '?' : '…')
  const opened = report ? new Date(report.openedAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : null

  return (
    <div className="overlay" role="dialog" aria-label="Dashboard">
      <div className="dash">
        <header className="dash-head">
          <div>
            <h2>Dashboard</h2>
            <p className="muted">{tillName}{who ? ` · ${who}` : ''}{opened ? ` · day started ${opened}` : ''}</p>
          </div>
          <button className="primary dash-back" onClick={onClose} data-testid="dash-close">Back to selling</button>
        </header>

        {seeFigures ? (
          <section className="dash-figures" aria-label="Today so far" data-testid="dash-figures">
            <div className="figure main"><small>Sales today</small><b>{money(report?.netPence)}</b><span>{report ? `${report.sales.count} ${report.sales.count === 1 ? 'sale' : 'sales'}, after refunds` : '\u00a0'}</span></div>
            <div className="figure cash"><small>Should be in the drawer</small><b>{money(report?.drawer.expectedPence)}</b><span>{report ? `float ${formatPence(report.drawer.floatPence)} + cash ${formatPence(report.drawer.cashSalesPence)}` : '\u00a0'}</span></div>
            <div className="figure by-card"><small>Taken on card</small><b>{money(report?.payments.cardPence)}</b><span>card sales so far</span></div>
            <div className="figure"><small>Refunds</small><b>{money(report?.refunds.totalPence)}</b><span>{report ? `${report.refunds.count} today` : '\u00a0'}</span></div>
            <div className={`figure${waiting > 0 ? ' warn' : ''}`}><small>Waiting to send</small><b>{waiting}</b><span>{waiting > 0 ? 'sends by itself when online' : 'everything is sent'}</span></div>
            <div className="figure"><small>Parked sales</small><b>{parked}</b><span>{parked > 0 ? 'finish before the Z report' : 'none'}</span></div>
            {registered && report && (report.noVat?.count ?? 0) > 0 && (
              <div className="figure warn wide" data-testid="dash-novat"><small>Sold today with no VAT rate</small><b>{report.noVat!.count}</b><span>sold at 0% VAT ({formatPence(report.noVat!.pence)}). Give them a rate in Setup, under "Sold today with no VAT rate".</span></div>
            )}
          </section>
        ) : (
          <p className="dash-private muted" data-testid="dash-private">Today's takings show here when a manager is signed in.</p>
        )}

        <div className="dash-groups">
          {groups.map((group) => (
            <section key={group.name} className="dash-group" aria-label={group.name}>
              <h3>{group.name}</h3>
              {group.actions.map((action) => (
                <button key={action.id} className={`dash-tile${action.tone ? ` ${action.tone}` : ''}`} onClick={action.onPress} data-testid={`dash-${action.id}`}>
                  <b>{action.title}</b>
                  <small>{action.hint}</small>
                </button>
              ))}
            </section>
          ))}
        </div>

        <footer className="dash-foot">
          <button onClick={onSetup} data-testid="dash-setup">Setup<small className="muted"> · printer, staff, buttons, offers, updates</small></button>
        </footer>
      </div>
    </div>
  )
}
