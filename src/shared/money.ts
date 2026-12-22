// All sums on the till are done in whole pence, never in pounds with decimals,
// so 0.1 + 0.2 style rounding slips cannot happen.

// The database holds pounds (1.49). Turn that into pence (149).
export function poundsToPence(pounds: number | string | null | undefined): number | null {
  if (pounds === null || pounds === undefined || pounds === '') return null
  const value = typeof pounds === 'string' ? Number(pounds) : pounds
  if (!Number.isFinite(value)) return null
  return Math.round(value * 100)
}

export function formatPence(pence: number): string {
  const sign = pence < 0 ? '-' : ''
  const abs = Math.abs(pence)
  const pounds = Math.floor(abs / 100).toLocaleString('en-GB')
  return `${sign}£${pounds}.${String(abs % 100).padStart(2, '0')}`
}

// Keys typed on the keypad are pence: "149" means £1.49, "5" means £0.05.
export function keyedPence(digits: string): number | null {
  if (!/^\d{1,7}$/.test(digits)) return null
  return Number(digits)
}

// A price typed in the product form. Like the keypad, plain digits are PENCE: "175" is £1.75. Typed
// with a point it is pounds: "1.75" is £1.75 too. (Before v0.20.3 the form took pounds only, so 175
// meant £175.00 while everywhere else on the till it meant £1.75.)
export function typedPrice(text: string): number | null {
  const t = text.trim().replace(/^£/, '')
  if (/^\d{1,7}$/.test(t)) return Number(t) > 0 ? Number(t) : null
  return t.includes('.') ? typedPounds(t) : null
}

// A price typed in a form, in pounds: "1.49", "1.5" or "2" -> 149, 150, 200. Anything else is refused.
export function typedPounds(text: string): number | null {
  const t = text.trim().replace(/^£/, '')
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(t)) return null
  const pence = Math.round(Number(t) * 100)
  return pence > 0 ? pence : null
}

// 0.2 -> "20%", 0.05 -> "5%", 0 -> "0%"
export function formatRate(rate: number): string {
  return `${Math.round(rate * 10000) / 100}%`
}

// Handy "cash given" buttons: the next £5, £10, £20 and £50 at or above the total.
// For £12.34 that is £15, £20 and £50.
export function cashSuggestions(totalPence: number): number[] {
  if (totalPence <= 0) return []
  const out: number[] = []
  for (const note of [500, 1000, 2000, 5000]) {
    const amount = Math.ceil(totalPence / note) * note
    if (amount !== totalPence && !out.includes(amount)) out.push(amount)
  }
  return out.sort((a, b) => a - b).slice(0, 4)
}
