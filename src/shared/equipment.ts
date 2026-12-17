// "Check this till's equipment": the guided check in Setup, and the report it makes for sending to
// whoever supports the shop. The report holds settings and yes/no answers only: never a password,
// a PIN or a sales figure.
import type { HardwareConfig } from './hardware'

export const STEPS = ['printer', 'drawer', 'scanner', 'display', 'card', 'internet'] as const
export type StepId = (typeof STEPS)[number]
export type StepAnswer = 'yes' | 'no' | 'none' // none = this till has no such equipment

export const STEP_NAMES: Record<StepId, string> = {
  printer: 'Receipt printer', drawer: 'Cash drawer', scanner: 'Barcode scanner', display: 'Customer display', card: 'Card machine routine', internet: 'Internet',
}

export type EquipmentCheck = {
  completedAt: string | null // when every step was last answered
  answers: Partial<Record<StepId, { answer: StepAnswer; at: string; detail?: string }>>
}

export const emptyCheck: EquipmentCheck = { completedAt: null, answers: {} }

export function validCheck(value: unknown): EquipmentCheck {
  const v = value as Partial<EquipmentCheck> | null
  const answers: EquipmentCheck['answers'] = {}
  for (const step of STEPS) {
    const a = v?.answers?.[step]
    if (a && (a.answer === 'yes' || a.answer === 'no' || a.answer === 'none')) {
      answers[step] = { answer: a.answer, at: String(a.at ?? '').slice(0, 40), ...(a.detail ? { detail: String(a.detail).slice(0, 300) } : {}) }
    }
  }
  return { completedAt: typeof v?.completedAt === 'string' ? v.completedAt.slice(0, 40) : null, answers }
}

export const allAnswered = (check: EquipmentCheck): boolean => STEPS.every((s) => check.answers[s])

export type EquipmentFacts = {
  check: EquipmentCheck
  at: string
  shopName: string
  tillName: string
  tillVersion: string
  windows: string
  hardware: HardwareConfig
  drawerMs: number | null
  printMs: number | null
  errors: { printer: string | null; drawer: string | null; display: string | null }
  link: string // Online, Offline or Sign-in needed
  waiting: number
  lastSentAt: string | null
}

const ANSWER: Record<StepAnswer, string> = { yes: 'Worked', no: 'DID NOT WORK', none: 'Not fitted on this till' }
const when = (iso: string | null, timeZone?: string): string => (iso ? new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZone }).format(new Date(iso)) : 'never')

export function hardwareWords(c: HardwareConfig): string[] {
  const p = c.printer
  const d = c.drawer
  const s = c.display
  return [
    `Printer: ${p.kind === 'system' ? `USB / Windows printer "${p.name}"` : p.kind === 'network' ? `network, ${p.host || 'no address'} port ${p.port}` : p.kind === 'serial' ? `${p.port || 'no port'} at ${p.baud}` : 'none'}`,
    `Paper: ${c.columns} characters, cut ${c.cut} after ${c.feedLines} lines, character set ${c.codepage}`,
    `Receipt for every sale: ${c.autoPrint ? 'yes' : 'no'}`,
    `Cash drawer: ${d.kind === 'printer' ? `on the printer, pin ${d.pin}, ${d.pulseMs} ms pulse` : d.kind === 'serial' ? `${d.port || 'no port'} at ${d.baud}` : 'none'}`,
    `Scanner: remove at start "${c.scanner.stripPrefix}", at end "${c.scanner.stripSuffix}"`,
    `Customer display: ${s.kind === 'screen' ? `second screen (number ${s.displayId})` : s.kind === 'line' ? `two-line on ${s.port || 'no port'} at ${s.baud}, ${s.command}` : 'none'}`,
    `Card payments: ${c.card === 'off' ? 'off' : "the shop's own card machine"}`,
    `Auto-lock: ${c.autoLock}`,
  ]
}

// The report as plain lines of text: printed, shown on screen and saved as a file.
export function equipmentReport(f: EquipmentFacts, timeZone?: string): string[] {
  const ms = (n: number | null) => (n === null ? 'not used since the till was started' : `${n} ms`)
  return [
    'TILL EQUIPMENT REPORT',
    `${f.shopName} - ${f.tillName}`,
    `Made: ${when(f.at, timeZone)}`,
    `Till version: ${f.tillVersion}`,
    `Windows: ${f.windows}`,
    `Check completed: ${when(f.check.completedAt, timeZone)}`,
    '',
    'THE CHECK',
    ...STEPS.map((step) => {
      const a = f.check.answers[step]
      return `${STEP_NAMES[step]}: ${a ? ANSWER[a.answer] : 'Not checked yet'}${a?.detail ? ` (${a.detail})` : ''}`
    }),
    '',
    'SETTINGS',
    ...hardwareWords(f.hardware),
    '',
    'LAST RESULTS',
    `Last print job took: ${ms(f.printMs)}`,
    `Last drawer command took: ${ms(f.drawerMs)}`,
    `Last printer problem: ${f.errors.printer ?? 'none'}`,
    `Last drawer problem: ${f.errors.drawer ?? 'none'}`,
    `Last customer display problem: ${f.errors.display ?? 'none'}`,
    `Internet: ${f.link}. Waiting to send: ${f.waiting}. Last sent: ${when(f.lastSentAt, timeZone)}`,
  ]
}

export type EquipmentApi = {
  get(): Promise<EquipmentCheck>
  save(check: EquipmentCheck): Promise<EquipmentCheck>
  report(link: string): Promise<string[]> // the report's lines, as of now
  saveReport(link: string): Promise<string> // writes it to the Desktop and returns where
}
