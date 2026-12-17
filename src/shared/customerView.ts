// What the customer sees on the display facing them. One source of truth: a pure function from the
// selling screen's state to a CustomerView, which the second screen draws and the two-line display
// prints as two rows of 20 characters.
//
// It never shows the cashback hand-over, refund details, staff names or anything from the Dashboard.
import { lineTotalPence, totals, type Basket } from './basket'

export type CustomerLine = { name: string; qty: number; pence: number }

export type CustomerView =
  | { kind: 'idle'; shopName: string }
  // The line just added or changed (null when a line was just voided: only the new total shows).
  | { kind: 'item'; shopName: string; line: CustomerLine | null; lines: CustomerLine[]; itemCount: number; totalPence: number }
  // The payment page is open. For cash: what was handed over and the change, once known.
  | { kind: 'total'; shopName: string; lines: CustomerLine[]; totalPence: number; method: 'cash' | 'card' | null; givenPence: number | null; changePence: number | null; paid: boolean }
  | { kind: 'thanks'; shopName: string } // for 6 seconds after a sale, then idle
  | { kind: 'identify' } // Setup only: "This is the customer screen"

// Where the payment has got to (reported by the payment page).
export type PayProgress = { method: 'cash' | 'card' | null; givenPence: number | null; changePence: number | null; paid: boolean }

export type SellingState = {
  shopName: string
  basket: Basket // with offers applied
  focusId: string | null // the line last added or changed
  paying: PayProgress | null // null = the payment page is closed
  thanks: boolean
}

const LINES_SHOWN = 5

export function customerView(state: SellingState): CustomerView {
  const { shopName, basket } = state
  if (state.thanks) return { kind: 'thanks', shopName }
  const live = basket.lines.filter((l) => !l.voided)
  if (live.length === 0) return { kind: 'idle', shopName }
  const sums = totals(basket)
  const lines = live.slice(-LINES_SHOWN).map((l) => ({ name: l.name, qty: l.qty, pence: lineTotalPence(l) }))
  if (state.paying) {
    const p = state.paying
    return { kind: 'total', shopName, lines, totalPence: sums.totalPence, method: p.method, givenPence: p.givenPence, changePence: p.changePence, paid: p.paid }
  }
  const focus = live.find((l) => l.id === state.focusId)
  return {
    kind: 'item', shopName, lines, itemCount: sums.itemCount, totalPence: sums.totalPence,
    line: focus ? { name: focus.name, qty: focus.qty, pence: lineTotalPence(focus) } : null,
  }
}

// What arrives from the screen is checked before the main program draws or prints it.
export function cleanView(value: unknown): CustomerView {
  const v = value as Record<string, unknown> | null
  const text = (x: unknown, max = 80) => String(x ?? '').replace(/[\u0000-\u001f]/g, ' ').slice(0, max)
  const pence = (x: unknown) => (Number.isSafeInteger(x) ? (x as number) : 0)
  const maybe = (x: unknown) => (Number.isSafeInteger(x) ? (x as number) : null)
  const line = (x: unknown): CustomerLine => { const l = x as Record<string, unknown>; return { name: text(l?.name), qty: Number.isFinite(l?.qty) ? Number(l.qty) : 1, pence: pence(l?.pence) } }
  const lines = (x: unknown) => (Array.isArray(x) ? x.slice(-LINES_SHOWN).map(line) : [])
  const shopName = text(v?.shopName)
  switch (v?.kind) {
    case 'item': return { kind: 'item', shopName, line: v.line ? line(v.line) : null, lines: lines(v.lines), itemCount: pence(v.itemCount), totalPence: pence(v.totalPence) }
    case 'total': return { kind: 'total', shopName, lines: lines(v.lines), totalPence: pence(v.totalPence), method: v.method === 'cash' || v.method === 'card' ? v.method : null, givenPence: maybe(v.givenPence), changePence: maybe(v.changePence), paid: v.paid === true }
    case 'thanks': return { kind: 'thanks', shopName }
    case 'identify': return { kind: 'identify' }
    default: return { kind: 'idle', shopName }
  }
}

// ---------- the two-line display: 2 rows of 20 characters ----------

// Plain ASCII only: accents are dropped, anything else becomes "?".
function ascii(text: string): string {
  let out = ''
  for (const ch of text.normalize('NFD').replace(/[\u0300-\u036f]/g, '')) {
    const code = ch.codePointAt(0)!
    out += ch === '£' ? '£' : code >= 0x20 && code <= 0x7e ? ch : ch === '’' || ch === '‘' ? "'" : '?'
  }
  return out
}

function money(pence: number, pound: string): string {
  const abs = Math.abs(pence)
  return `${pence < 0 ? '-' : ''}${pound}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`
}

// "COLA 500ML     £1.49": the name cut to fit, the amount always whole, on the right.
function row(left: string, right: string, columns: number): string {
  const r = right.slice(-columns)
  const room = Math.max(0, columns - r.length - (r ? 1 : 0))
  return (ascii(left).slice(0, room).padEnd(columns - r.length, ' ') + r).slice(0, columns).padEnd(columns, ' ')
}

const centre = (text: string, columns: number): string => {
  const t = ascii(text).slice(0, columns)
  return (' '.repeat(Math.floor((columns - t.length) / 2)) + t).padEnd(columns, ' ')
}

// pound: the text standing for the pound sign. "£" where the display has one, "GBP" where it may not.
export function lineDisplayRows(view: CustomerView, columns = 20, pound = '£'): [string, string] {
  switch (view.kind) {
    case 'idle': return [centre(view.shopName, columns), centre('Welcome', columns)]
    case 'thanks': return [centre('Thank you', columns), centre(view.shopName, columns)]
    case 'identify': return [centre('This is the', columns), centre('customer display', columns)]
    case 'item': return [
      view.line ? row(view.line.qty === 1 ? view.line.name : `${view.line.qty}x ${view.line.name}`, money(view.line.pence, pound), columns) : ' '.repeat(columns),
      row('TOTAL', money(view.totalPence, pound), columns),
    ]
    case 'total': return [
      row('TOTAL', money(view.totalPence, pound), columns),
      view.changePence !== null ? row('CHANGE', money(view.changePence, pound), columns)
        : view.givenPence !== null && view.givenPence > 0 ? row('CASH', money(view.givenPence, pound), columns)
          : view.paid ? centre('Thank you', columns) : view.method === 'card' ? centre('Card', columns) : ' '.repeat(columns),
    ]
  }
}

export type LineCommand = 'escpos' | 'cd5220'
// Epson-style displays have a pound sign at 0x9C. CD5220-style ones only have one in a UK character
// set they may not be switched to, so they get "GBP" instead.
export const LINE_POUND: Record<LineCommand, string> = { escpos: '£', cd5220: 'GBP' }

// Clear the display (0x0C), then both rows: after 20 characters the display moves to the second row itself.
export function lineDisplayBytes(view: CustomerView, command: LineCommand, columns = 20): Uint8Array {
  const rows = lineDisplayRows(view, columns, LINE_POUND[command])
  const out: number[] = [0x0c]
  for (const ch of rows[0] + rows[1]) out.push(ch === '£' ? 0x9c : ch.charCodeAt(0))
  return Uint8Array.from(out)
}
