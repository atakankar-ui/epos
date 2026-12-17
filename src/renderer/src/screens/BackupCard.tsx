// Setup: backups of the till's own file. And, on the sign-in page of a till that is not connected
// to a shop, putting a backup back.
import { useEffect, useState } from 'react'
import { RESTORE_WORD, type BackupInfo, type BackupStatus } from '../../../shared/backup'

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'never')
const clean = (err: unknown) => (err as Error).message.replace(/^Error invoking remote method '[^']+': Error: /, '')

export function BackupCard() {
  const [status, setStatus] = useState<BackupStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  useEffect(() => { void window.till.backup.status().then(setStatus) }, [])
  if (!status) return null

  async function run(work: () => Promise<BackupStatus>, done: string | null) {
    setBusy(true)
    setNote(null)
    try {
      const next = await work()
      setStatus(next)
      if (done && !next.lastError) setNote(done)
    } catch (err) { setNote(clean(err)) }
    setBusy(false)
  }

  return (
    <section className="card wide">
      <h2>Backup</h2>
      <p className="muted">Every sale, receipt and report made on this till is kept in one file on this PC. A copy is made after each Z report (once a day) and the last 14 are kept. Sales are also sent to the shop's records online, so a backup matters most for receipts, reprints and anything not yet sent.</p>
      <ul className="checks">
        <li className={status.lastError ? 'problem' : status.lastAt ? 'ok' : 'todo'}>
          <span className="mark" aria-hidden="true">{status.lastError ? '✕' : status.lastAt ? '✓' : '!'}</span>
          <div>
            <strong data-testid="backup-last">Last backup: {when(status.lastAt)}</strong>
            <p>{status.lastError ?? (status.lastAt ? `${status.count} kept on this PC, in ${status.folder}` : 'None yet. One is made after the next Z report, or press Back up now.')}</p>
          </div>
        </li>
        <li className={status.copyDir ? 'ok' : 'todo'}>
          <span className="mark" aria-hidden="true">{status.copyDir ? '✓' : '!'}</span>
          <div>
            <strong data-testid="backup-copy">{status.copyDir ? `Also copied to: ${status.copyDir}` : 'No second copy'}</strong>
            <p>{status.copyDir ? 'Every backup is also copied there.' : 'A backup on the same PC does not help if the PC dies. Choose a USB stick or a OneDrive folder to keep a second copy.'}</p>
          </div>
        </li>
      </ul>
      <div className="bar-buttons">
        <button onClick={() => void run(window.till.backup.now, 'Backed up.')} disabled={busy} data-testid="backup-now">{busy ? 'Working…' : 'Back up now'}</button>
        <button onClick={() => void run(() => window.till.backup.chooseCopy(), 'Second copy made.')} disabled={busy} data-testid="backup-also">Also copy to…</button>
        {status.copyDir && <button onClick={() => void run(() => window.till.backup.chooseCopy(true), null)} disabled={busy}>Stop the second copy</button>}
      </div>
      {note && <p className="good" role="status" data-testid="backup-note">{note}</p>}
      <p className="muted">Restore: a backup can only be put back on a till that is not connected to a shop, so it is offered on the sign-in page (after "Disconnect this till", or on a new PC). To move this till to a new PC: copy a backup to a USB stick, install the till there, and choose "Restore this till from a backup" on its sign-in page.</p>
    </section>
  )
}

// On the sign-in page: put a backup back. Everything the till holds now is moved aside, not deleted.
export function RestoreBox() {
  const [info, setInfo] = useState<BackupInfo | null>(null)
  const [typed, setTyped] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function choose() {
    setError(null)
    try { setInfo(await window.till.backup.pickRestore()); setTyped('') } catch (err) { setError(clean(err)) }
  }

  async function restore() {
    if (!info) return
    setBusy(true)
    setError(null)
    try {
      await window.till.backup.restore(info.file, typed.trim()) // the till then starts again by itself, as the till in the backup
    } catch (err) { setError(clean(err)); setBusy(false) }
  }

  return (
    <div className="restore">
      {!info ? (
        <button type="button" onClick={() => void choose()} data-testid="restore-choose">Restore this till from a backup</button>
      ) : (
        <>
          <p><b>{info.name}</b>: {info.shop ? `${info.shop}, ${info.till}` : 'a till not connected to a shop'}, {info.sales.toLocaleString('en-GB')} sales, the newest on {when(info.newest)}.</p>
          <p className="muted">Putting it back makes this PC that till again, as it was when the backup was made. What is on this PC now is moved aside, not deleted. Receipt numbers jump ahead so they can never clash with sales made since. Sales made after the backup are not on it: anything already sent is still safe in the shop's records.</p>
          <label>Type {RESTORE_WORD} to confirm<input data-testid="restore-word" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" /></label>
          <div className="bar-buttons">
            <button type="button" className="danger" disabled={busy || typed.trim() !== RESTORE_WORD} onClick={() => void restore()} data-testid="restore-go">{busy ? 'Restoring…' : 'Put this backup back'}</button>
            <button type="button" onClick={() => { setInfo(null); setError(null) }} disabled={busy}>Cancel</button>
          </div>
        </>
      )}
      {error && <p className="error" role="alert" data-testid="restore-error">{error}</p>}
    </div>
  )
}
