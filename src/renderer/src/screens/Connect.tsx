// Shown once after sign-in on a new till PC: says which shop this PC is about to join, and only when
// that is confirmed registers the till and downloads the products.
import { useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { STAFF_LOGIN, connectTill, findShop } from '../lib/connect'
import type { ShopInfo } from '../lib/shop'
import type { Binding } from '../../../shared/local'

export function Connect({ userId, email, onDone }: { userId: string; email: string; onDone: (b: Binding) => void }) {
  const [shop, setShop] = useState<ShopInfo | null>(null)
  const [progress, setProgress] = useState<string | null>(null) // null = waiting for the person to say yes
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const busy = useRef(false)

  // Find the shop first. Nothing is registered yet.
  useEffect(() => {
    let live = true
    setError(null)
    findShop(userId).then((found) => { if (live) setShop(found) }, (err: Error) => { if (live) setError(err.message) })
    return () => { live = false }
  }, [attempt, userId])

  async function connect() {
    if (!shop || busy.current) return // never register the till twice
    busy.current = true
    setError(null)
    setProgress('Starting…')
    try {
      onDone(await connectTill(shop, userId, email, setProgress))
    } catch (err) {
      setError((err as Error).message)
      setProgress(null)
    }
    busy.current = false
  }

  const offline = error && /failed to fetch|timed out/i.test(error)
  return (
    <main className="centre">
      <div className="card">
        <h1>{progress ? 'Setting up this till' : 'Connect this till'}</h1>
        {error && <p className="error" role="alert">{offline ? 'No internet connection.' : error}</p>}
        {progress ? (
          <p className="big">{progress}</p>
        ) : shop && shop.role !== 'buyer' ? (
          <>
            <p className="error" role="alert" data-testid="connect-staff">{STAFF_LOGIN}</p>
            <p className="muted">This sign-in is a Staff login for {shop.name}. Nothing has been registered.</p>
            <button className="primary" onClick={() => void supabase.auth.signOut()}>Sign out</button>
            <button onClick={() => { setShop(null); setAttempt((n) => n + 1) }}>Check again</button>
          </>
        ) : shop ? (
          <>
            <p className="big" data-testid="connect-shop">Connect this PC to <strong>{shop.name}</strong>?</p>
            <p className="muted">It becomes one of that shop's tills, and every sale made on it goes into that shop's records. A till cannot be removed from a shop afterwards. To practise, use a test shop.</p>
            {/test/i.test(shop.name) ? <p className="good">This is a test shop: practice sales here stay out of any real shop's figures.</p>
              : <p className="error" role="status">This is a real shop. Practice sales made here will count as real ones.</p>}
            <button className="primary" onClick={() => void connect()} data-testid="connect-yes">{error ? 'Try again' : `Yes, connect to ${shop.name}`}</button>
            <button onClick={() => void supabase.auth.signOut()}>No, sign out</button>
          </>
        ) : error ? (
          <>
            <button className="primary" onClick={() => setAttempt((n) => n + 1)}>Try again</button>
            <button onClick={() => void supabase.auth.signOut()}>Sign out</button>
          </>
        ) : (
          <p className="big">Finding the shop…</p>
        )}
      </div>
    </main>
  )
}
