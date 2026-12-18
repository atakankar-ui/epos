// One connection to the shared database (the same one Retail Aid uses).
//
// The address and key below are the PUBLIC ones. They are safe to ship inside the
// app: on their own they open nothing. What a signed-in person may see or change is
// decided by the database's row rules, shop by shop. The secret "service_role" key
// is never used in this app.
import { createClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL ?? 'https://gobbuzoypsfbrkayfuod.supabase.co'
const key = import.meta.env.VITE_SUPABASE_KEY ?? 'sb_publishable_RVYIvEqGIaUGuP_3f9rPaQ_c_QbmAUO'

// Every request gives up after 30 seconds. Without this a request on a half-dead connection could hang
// for ever, and since the till sends one round at a time, nothing would be sent again until a restart.
const TIMEOUT_MS = 30_000
function fetchWithTimeout(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('The request timed out')), TIMEOUT_MS)
  init?.signal?.addEventListener('abort', () => controller.abort())
  return fetch(input, { ...init, signal: controller.signal }).finally(() => clearTimeout(timer))
}

export const supabase = createClient(url, key, {
  global: { fetch: fetchWithTimeout },
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
})
