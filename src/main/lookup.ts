// Looking a new barcode's name up in the two outside product lists Retail Aid uses, so the cashier does
// not have to type it: UPCitemdb (asked through Retail Aid's own server, which checks the sign-in and the
// shop's daily allowance) and then Open Food Facts. It only ever suggests a NAME; the person still sees
// it, can change it, and types the price and VAT themselves.
//
// It is done here in the Windows program, not on the screen: the screen may only talk to the shop's
// database. The two addresses are fixed, and the barcode is digits only, so nothing typed or scanned can
// send a request anywhere else. A slow or failed look-up is simply "nothing found": it never holds
// up the form.
import { ipcMain } from 'electron'
import type { NameFound } from '../shared/lookup'
import { tidyName } from '../shared/lookup'

const TIMEOUT_MS = 6000

async function getJson(url: string, headers: Record<string, string> = {}): Promise<unknown> {
  const stop = new AbortController()
  const timer = setTimeout(() => stop.abort(), TIMEOUT_MS)
  try {
    const reply = await fetch(url, { headers: { Accept: 'application/json', ...headers }, signal: stop.signal, redirect: 'error' })
    return reply.ok ? await reply.json() : null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

// For tests: TILL_FAKE_LOOKUP="5000112637922=Coca-Cola 330ml;123456=Another" (no internet is touched).
function fake(barcode: string): NameFound | null | undefined {
  const all = process.env.TILL_FAKE_LOOKUP
  if (all === undefined) return undefined
  const hit = all.split(';').map((pair) => pair.split('=')).find(([code]) => code === barcode)
  return hit?.[1] ? { name: hit[1], source: 'UPCitemdb' } : null
}

export async function lookUpName(barcode: string, token: string | null): Promise<NameFound | null> {
  if (!/^\d{6,14}$/.test(barcode)) return null
  const pretend = fake(barcode)
  if (pretend !== undefined) return pretend
  if (token && /^[\w.-]{20,4096}$/.test(token)) {
    const first = await getJson(`https://retailaid.app/api/lookup?upc=${barcode}`, { Authorization: `Bearer ${token}` }) as { found?: boolean; name?: string; brand?: string } | null
    const name = first?.found ? tidyName(first.name, first.brand) : ''
    if (name) return { name, source: 'UPCitemdb' }
  }
  const second = await getJson(`https://world.openfoodfacts.org/api/v2/product/${barcode}.json?fields=product_name,product_name_en,generic_name,brands,quantity`) as
    { status?: number; product?: { product_name?: string; product_name_en?: string; generic_name?: string; brands?: string; quantity?: string } } | null
  if (second?.status === 1 && second.product) {
    const p = second.product
    const name = tidyName(p.product_name || p.product_name_en || p.generic_name, p.brands, p.quantity)
    if (name) return { name, source: 'Open Food Facts' }
  }
  return null
}

export function registerLookup(): void {
  ipcMain.handle('lookup:name', (_e, barcode: unknown, token: unknown) => lookUpName(String(barcode ?? ''), typeof token === 'string' ? token : null))
}
