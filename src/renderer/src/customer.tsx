// The screen on the back of the till, facing the customer. It only ever shows what it is sent.
import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { CustomerView } from '../../shared/customerView'
import { formatPence } from '../../shared/money'
import './customer.css'

declare global {
  interface Window { customer?: { onView: (show: (view: CustomerView) => void) => void } }
}

const qty = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(3))

function Lines({ view }: { view: Extract<CustomerView, { kind: 'item' | 'total' }> }) {
  return (
    <ul className="c-lines">
      {view.lines.map((line, i) => (
        <li key={i} className={i === view.lines.length - 1 && view.kind === 'item' ? 'latest' : ''}>
          <span className="c-qty">{qty(line.qty)}</span>
          <span className="c-name">{line.name}</span>
          <span className="c-amount">{formatPence(line.pence)}</span>
        </li>
      ))}
    </ul>
  )
}

function Screen() {
  const [view, setView] = useState<CustomerView>({ kind: 'idle', shopName: '' })
  useEffect(() => { window.customer?.onView(setView) }, [])

  if (view.kind === 'identify') return <main className="c-centre c-identify" data-testid="c-identify"><h1>This is the customer screen</h1><p>If the customer can see this, choose this screen in Setup.</p></main>
  if (view.kind === 'idle') return <main className="c-centre" data-testid="c-idle"><p className="c-shop">{view.shopName}</p><h1>Welcome</h1></main>
  if (view.kind === 'thanks') return <main className="c-centre" data-testid="c-thanks"><h1>Thank you</h1><p className="c-shop">{view.shopName}</p></main>

  return (
    <main className="c-sale">
      <header className="c-head">{view.shopName}</header>
      <Lines view={view} />
      {view.kind === 'item' ? (
        <footer className="c-total">
          <span>{view.itemCount} {view.itemCount === 1 ? 'item' : 'items'}</span>
          <div><small>Total</small><b data-testid="c-total">{formatPence(view.totalPence)}</b></div>
        </footer>
      ) : (
        <footer className="c-total paying">
          <span>{view.paid ? 'Paid, thank you' : view.method === 'card' ? 'Paying by card' : 'To pay'}</span>
          <div><small>Total</small><b data-testid="c-total">{formatPence(view.totalPence)}</b></div>
          {view.givenPence !== null && view.givenPence > 0 && <div><small>Cash</small><b data-testid="c-given">{formatPence(view.givenPence)}</b></div>}
          {view.changePence !== null && <div className="c-change"><small>Change</small><b data-testid="c-change">{formatPence(view.changePence)}</b></div>}
        </footer>
      )}
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<StrictMode><Screen /></StrictMode>)
