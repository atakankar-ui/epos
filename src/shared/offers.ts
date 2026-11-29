// Multi-buy offers: "3 for £2.50" on one product, or across a group ("any 3 of these").
// Worked out fresh every time the basket changes; nothing here is typed by the cashier.
import type { Basket, Line } from './basket'

export type Offer = {
  id: string
  name: string // what the customer sees: "3 for £2.50"
  quantity: number
  pricePence: number // for the whole set
  productIds: string[]
}

// The saving an offer gives on one line.
export type LineOffer = { name: string; pence: number }

export function offerName(quantity: number, pricePence: number): string {
  const pounds = pricePence % 100 === 0 ? String(pricePence / 100) : (pricePence / 100).toFixed(2)
  return `${quantity} for £${pounds}`
}

// Give every line its offer saving (or none). Rules:
//  - a product counts towards the first offer that lists it, and only that one;
//  - the dearest items are put into sets first, so the customer gets the best of a mixed group;
//  - leftovers that do not make a full set are charged at the normal price;
//  - a set that would cost MORE on offer than at normal prices is left alone;
//  - a line whose price a manager changed by hand is left out of offers.
export function applyOffers(basket: Basket, offers: Offer[]): Basket {
  const saving = new Map<string, LineOffer>()
  const taken = new Set<string>() // line ids already used by an earlier offer

  for (const offer of offers) {
    if (offer.quantity < 2 || offer.pricePence <= 0) continue
    const products = new Set(offer.productIds)
    const units: Array<{ lineId: string; pence: number }> = []
    for (const line of basket.lines) {
      if (line.voided || !line.productId || !products.has(line.productId) || taken.has(line.id) || line.originalUnitPence !== undefined) continue
      taken.add(line.id)
      for (let i = 0; i < line.qty; i++) units.push({ lineId: line.id, pence: line.unitPence })
    }
    units.sort((a, b) => b.pence - a.pence)
    for (let start = 0; start + offer.quantity <= units.length; start += offer.quantity) {
      const set = units.slice(start, start + offer.quantity)
      const normal = set.reduce((sum, u) => sum + u.pence, 0)
      const off = normal - offer.pricePence
      if (off <= 0) continue
      // Share the saving between the items in the set by price; spare pennies go on the first.
      let shared = 0
      const parts = set.map((u) => { const part = Math.floor((off * u.pence) / normal); shared += part; return part })
      parts[0] += off - shared
      set.forEach((u, i) => {
        const had = saving.get(u.lineId)
        saving.set(u.lineId, { name: offer.name, pence: (had?.pence ?? 0) + parts[i] })
      })
    }
  }

  return {
    lines: basket.lines.map((line): Line => {
      const { offer: _old, ...rest } = line
      const now = saving.get(line.id)
      return now && now.pence > 0 ? { ...rest, offer: now } : rest
    }),
  }
}
