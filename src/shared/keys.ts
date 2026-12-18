// Keys that must do nothing on an installed till: reload (which throws the basket away with no void
// entry), close, quit, zoom, print, "view source" and the developer tools. From the developer tools
// anyone at the keyboard could open the drawer or rewrite the staff list with no PIN.
export function blockedKey(input: { key: string; control?: boolean; meta?: boolean; shift?: boolean; alt?: boolean }): boolean {
  const key = input.key.toLowerCase()
  if (key === 'f5' || key === 'f12') return true
  if (!(input.control || input.meta)) return false // Alt+F4, Windows' own way to close a program, stays
  return ['r', 'w', 'q', 'i', 'j', 'c', 'u', 'p', 'o', 's', 'n', 't', '+', '=', '-', '_', '0'].includes(key)
}
