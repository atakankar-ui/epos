// Automatic updates: what the screen is told about them.
export type UpdateState =
  | { state: 'off'; reason: string } // not an installed copy (a developer run), so nothing to update
  | { state: 'idle'; checkedAt: string | null } // up to date as far as we know
  | { state: 'checking' }
  | { state: 'downloading'; version: string; percent: number }
  | { state: 'ready'; version: string } // downloaded: goes in when the till is next closed, or now if asked
  | { state: 'error'; message: string; checkedAt: string | null }

export type UpdatesApi = {
  status(): Promise<UpdateState>
  check(): Promise<UpdateState>
  // Close the till, put the new version in and open it again. Only does anything when one is ready.
  install(): Promise<boolean>
}
