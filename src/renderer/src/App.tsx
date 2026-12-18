import { useCallback, useEffect, useState } from 'react'
import type { Session } from '@supabase/supabase-js'
import { supabase } from './lib/supabase'
import type { Binding } from '../../shared/local'
import { SignIn } from './screens/SignIn'
import { Connect } from './screens/Connect'
import { Till } from './screens/Till'

export function App() {
  // undefined = still finding out
  const [binding, setBinding] = useState<Binding | null | undefined>(undefined)
  const [session, setSession] = useState<Session | null | undefined>(undefined)

  useEffect(() => {
    // What this PC already knows comes first: a connected till opens with no internet.
    void window.till.local.getState().then((state) => setBinding(state.binding))
    void supabase.auth.getSession().then(({ data }) => setSession(data.session), () => setSession(null))
    const { data } = supabase.auth.onAuthStateChange((_event, next) => setSession(next))
    return () => data.subscription.unsubscribe()
  }, [])

  // The till is worked by touch and by a scanner, which is a keyboard that presses Enter or Tab. A key
  // must never press a button: Enter and Space "click" whichever button has the focus, and Tab moves the
  // focus onto one. So outside text boxes those three keys do nothing by themselves (the pages still hear
  // them and act on them where they mean to), and a button gives up the focus as soon as it has been tapped.
  useEffect(() => {
    const typing = (target: EventTarget | null) => target instanceof HTMLElement && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
    const guard = (event: KeyboardEvent) => { if ((event.key === 'Enter' || event.key === ' ' || event.key === 'Tab') && !typing(event.target)) event.preventDefault() }
    const letGo = () => setTimeout(() => { const el = document.activeElement; if (el instanceof HTMLButtonElement) el.blur() }, 0)
    window.addEventListener('keydown', guard, true)
    window.addEventListener('keyup', guard, true)
    window.addEventListener('click', letGo, true)
    return () => { window.removeEventListener('keydown', guard, true); window.removeEventListener('keyup', guard, true); window.removeEventListener('click', letGo, true) }
  }, [])

  const disconnected = useCallback(() => setBinding(null), [])

  if (binding === undefined) return <main className="centre muted">Starting…</main>
  if (binding) return <Till binding={binding} onDisconnected={disconnected} />
  if (session === undefined) return <main className="centre muted">Starting…</main>
  if (!session) return <SignIn />
  return <Connect userId={session.user.id} email={session.user.email ?? ''} onDone={setBinding} />
}
