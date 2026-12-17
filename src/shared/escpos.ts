// ESC/POS: the simple command language nearly every thermal receipt printer understands.
// A receipt is described as a list of plain "lines" first (so it can be shown on screen and
// tested), then turned into the bytes the printer wants.

export type ReceiptLine =
  | { kind: 'text'; text: string; align?: 'left' | 'centre' | 'right'; bold?: boolean; big?: boolean }
  | { kind: 'pair'; left: string; right: string; bold?: boolean; big?: boolean } // name on the left, amount on the right
  | { kind: 'rule' }
  | { kind: 'blank' }

const ESC = 0x1b
const GS = 0x1d

// Receipt printers do not speak Unicode: they print from a "character table" picked with ESC t.
// Plain ASCII is the same in all of them; the £ sign is not, and a printer set to a different table
// prints a wrong letter for it. Setup lets the shop pick the one its printer uses.
export type Codepage = 'pc437' | 'pc858' | 'wpc1252'
export const CODEPAGES: Record<Codepage, { table: number; pound: number; euro: number | null; label: string }> = {
  pc437: { table: 0, pound: 0x9c, euro: null, label: 'PC437 (most printers)' },
  pc858: { table: 19, pound: 0x9c, euro: 0xd5, label: 'PC858 (Western Europe with the euro sign)' },
  wpc1252: { table: 16, pound: 0xa3, euro: 0x80, label: 'Windows-1252' },
}

function encode(text: string, codepage: Codepage = 'pc437'): number[] {
  const page = CODEPAGES[codepage]
  const out: number[] = []
  for (const ch of text.normalize('NFD').replace(/[\u0300-\u036f]/g, '')) {
    const code = ch.codePointAt(0)!
    if (ch === '£') out.push(page.pound)
    else if (ch === '€' && page.euro !== null) out.push(page.euro)
    else if (code >= 0x20 && code <= 0x7e) out.push(code)
    else if (ch === '·' || ch === '•') out.push(0x2d)
    else if (ch === '’' || ch === '‘') out.push(0x27)
    else out.push(0x3f) // "?"
  }
  return out
}

function fit(text: string, width: number): string {
  return text.length <= width ? text : text.slice(0, Math.max(0, width - 1)) + '.'
}

// "COLA 500ML            £2.98" across exactly `width` characters.
export function pairLine(left: string, right: string, width: number): string {
  const room = Math.max(1, width - right.length - 1)
  return fit(left, room).padEnd(width - right.length, ' ') + right
}

// The receipt as plain text, for showing on screen and for tests.
export function toText(lines: ReceiptLine[], columns: number): string {
  return lines.map((line) => {
    const width = 'big' in line && line.big ? Math.floor(columns / 2) : columns
    switch (line.kind) {
      case 'rule': return '-'.repeat(columns)
      case 'blank': return ''
      case 'pair': return pairLine(line.left, line.right, width)
      case 'text': {
        const text = fit(line.text, width)
        if (line.align === 'centre') return ' '.repeat(Math.floor((width - text.length) / 2)) + text
        if (line.align === 'right') return text.padStart(width, ' ')
        return text
      }
    }
  }).join('\n')
}

// Opening the cash drawer: ESC p m t1 t2. m picks the wire (0 = pin 2, the usual one; 1 = pin 5),
// t1 is how long the pulse lasts in units of 2 ms. Pin 2 for 50 ms is 1B 70 00 19 FA, what every
// version before v0.20.0 sent.
export function drawerKick(pin: 2 | 5 = 2, pulseMs: 50 | 100 | 200 = 50): number[] {
  return [ESC, 0x70, pin === 5 ? 1 : 0, Math.round(pulseMs / 2), 0xfa]
}

export type PrintOptions = { cut?: 'partial' | 'full' | 'none'; feedLines?: number; codepage?: Codepage }

export function toEscPos(lines: ReceiptLine[], columns: number, options: PrintOptions = {}): Uint8Array {
  const codepage = options.codepage ?? 'pc437'
  const cut = options.cut ?? 'partial'
  const feed = Math.max(0, Math.min(8, Math.floor(options.feedLines ?? 4)))
  const out: number[] = []
  out.push(ESC, 0x40) // reset the printer
  out.push(ESC, 0x74, CODEPAGES[codepage].table) // character table
  for (const line of lines) {
    const big = 'big' in line && !!line.big
    const bold = 'bold' in line && !!line.bold
    const width = big ? Math.floor(columns / 2) : columns
    const align = line.kind === 'text' ? line.align ?? 'left' : 'left'
    out.push(ESC, 0x61, align === 'centre' ? 1 : align === 'right' ? 2 : 0)
    out.push(ESC, 0x45, bold ? 1 : 0)
    out.push(GS, 0x21, big ? 0x11 : 0x00) // double width + height, or normal
    if (line.kind === 'rule') out.push(...encode('-'.repeat(columns), codepage))
    else if (line.kind === 'pair') out.push(...encode(pairLine(line.left, line.right, width), codepage))
    else if (line.kind === 'text') out.push(...encode(fit(line.text, width), codepage))
    out.push(0x0a)
  }
  out.push(ESC, 0x61, 0, ESC, 0x45, 0, GS, 0x21, 0)
  if (feed > 0) out.push(ESC, 0x64, feed) // feed so the text clears the cutter
  if (cut === 'partial') out.push(GS, 0x56, 0x42, 0x00) // cut, leaving a small tab (printers with no cutter ignore this)
  else if (cut === 'full') out.push(GS, 0x56, 0x41, 0x00) // cut right through
  return Uint8Array.from(out)
}

// The drawer's own small job, sent before the receipt so the drawer opens at once.
export function drawerOnly(pin: 2 | 5 = 2, pulseMs: 50 | 100 | 200 = 50): Uint8Array {
  return Uint8Array.from([ESC, 0x40, ...drawerKick(pin, pulseMs)])
}
