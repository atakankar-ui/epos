// Past receipts on this till: look at one, print a copy, or print a gift receipt.
import { useEffect, useState } from 'react'
import { formatPence } from '../../../shared/money'
import { normaliseReceiptNo } from '../../../shared/refund'
import type { SaleRecord } from '../../../shared/sale'
import type { Binding } from '../../../shared/local'

const time = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

// seeFigures is false for a cashier: the list then shows receipt numbers and times, not every sale's amount.
export function Receipts({ binding, seeFigures, onClose }: { binding: Binding; seeFigures: boolean; onClose: () => void }) {
  const [recent, setRecent] = useState<SaleRecord[]>([])
  const [typed, setTyped] = useState('')
  const [open, setOpen] = useState<{ record: SaleRecord; text: string } | null>(null)
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => { void window.till.local.recentSales(40).then(setRecent) }, [])

  async function show(record: SaleRecord) {
    setNote(null)
    setOpen({ record, text: await window.till.hardware.receiptText(record.sale.id) })
  }

  async function find() {
    const number = normaliseReceiptNo(typed, binding.receiptPrefix)
    const record = await window.till.local.findSale(number)
    if (record) void show(record)
    else setNote({ ok: false, text: `No receipt ${number} on this till. Only receipts made on this till can be reprinted here.` })
  }

  async function print(gift: boolean) {
    if (!open) return
    setNote(null)
    const result = await window.till.hardware.printReceipt(open.record.sale.id, true, gift)
    setNote(result.ok ? { ok: true, text: gift ? 'Gift receipt printed.' : 'Copy printed.' } : { ok: false, text: result.message })
  }

  return (
    <div className="overlay" role="dialog" aria-label="Receipts">
      <div className="tender report">
        <header className="tender-top">
          <h2>{open ? `Receipt ${open.record.sale.receipt_no}` : 'Receipts'}</h2>
          <button onClick={open ? () => { setOpen(null); setNote(null) } : onClose}>{open ? 'Back to the list' : 'Close'}</button>
        </header>
        {note && <p className={note.ok ? 'good' : 'error'} role="status">{note.text}</p>}
        {open ? (
          <>
            <div className="split two">
              <button className="primary" onClick={() => void print(false)}>Print a copy</button>
              <button onClick={() => void print(true)}>Print a gift receipt (no prices)</button>
            </div>
            <pre className="paper" data-testid="receipt-text">{open.text}</pre>
          </>
        ) : (
          <>
            <form className="row" onSubmit={(e) => { e.preventDefault(); if (typed.trim()) void find() }}>
              <input data-testid="receipt-number" placeholder={`Receipt number, for example ${binding.receiptPrefix}-000123 or just 123`} value={typed}
                onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
              <button className="primary" type="submit" disabled={!typed.trim()}>Find</button>
            </form>
            <ul className="results">
              {recent.map((s) => (
                <li key={s.sale.id}><button onClick={() => void show(s)}>
                  <span className="name">{s.sale.receipt_no}<small>{time(s.sale.sold_at)} · {s.payments.map((p) => p.method).join(' + ')}</small></span>
                  {seeFigures && <span className="amount">{formatPence(Math.round(s.sale.total * 100))}</span>}
                </button></li>
              ))}
              {recent.length === 0 && <li className="muted none">No sales have been made on this till yet.</li>}
            </ul>
          </>
        )}
      </div>
    </div>
  )
}
