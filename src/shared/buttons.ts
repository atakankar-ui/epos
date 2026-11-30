// Product buttons: the shop's own choice of products to sell with one tap, grouped under tabs
// it names itself ("Bakery", "Papers"). Each button is a real product, so price, VAT and reports are right.
import type { Product } from './products'

export type QuickButton = { id: string; productId: string; tab: string; colour: string; position: number }

// Soft colours that keep dark text readable.
export const BUTTON_COLOURS = ['#fef3c7', '#e0f2fe', '#dcfce7', '#fce7f3', '#ede9fe', '#fde8d0', '#fee2e2', '#e2e8f0']

// Tab names in the order the shop built them: by their first button's position, then by name.
export function tabsOf(buttons: QuickButton[]): string[] {
  const first = new Map<string, number>()
  for (const b of buttons) first.set(b.tab, Math.min(first.get(b.tab) ?? Infinity, b.position))
  return [...first.entries()].sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0])).map(([tab]) => tab)
}

// The buttons on one tab, in order, each with its product. A button whose product has gone is left out.
export function buttonsOn(buttons: QuickButton[], tab: string, products: Map<string, Product>): Array<{ button: QuickButton; product: Product }> {
  return buttons
    .filter((b) => b.tab === tab)
    .sort((a, b) => a.position - b.position || a.id.localeCompare(b.id))
    .flatMap((button) => { const product = products.get(button.productId); return product ? [{ button, product }] : [] })
}

// Where a new button goes: after everything already on any tab.
export function nextPosition(buttons: QuickButton[]): number {
  return buttons.reduce((max, b) => Math.max(max, b.position), 0) + 1
}
