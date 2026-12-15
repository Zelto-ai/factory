import { useEffect, useRef, useState } from 'react'
import { ArrowUpCircle, CheckCircle2, ExternalLink, RefreshCw, X } from 'lucide-react'
import { request } from './api'
import { useAuth } from './Auth'
import { Icon } from './controls'
import { useEditor } from './editor'
import { describe } from './store'

type Mode = 'auto' | 'notify' | 'off'
interface UpdateStatus {
  version: string
  latest?: string
  notes?: string
  available: boolean
  supported: boolean
  mode: Mode
  state: 'idle' | 'downloading' | 'waiting' | 'restarting' | 'failed'
  message: string
  checkedAt?: number
  last?: { from: string; to: string; at: number; ok: boolean; error?: string }
}
type Operation = { operation: 'status' | 'check' | 'install' } | { operation: 'mode'; mode: Mode }

const send = (operation: Operation) => request<UpdateStatus>({ action: 'update', request: operation })

const modes: [Mode, string, string][] = [
  [
    'auto',
    'Install automatically',
    'Updates between tasks, then restarts. Running work always finishes first.',
  ],
  ['notify', 'Ask me first', 'Factory tells you when a release is ready. You choose when to install it.'],
  ['off', 'Off', 'Factory never contacts the release server unless you check for updates.'],
]

const moment = (seconds: number) =>
  new Date(seconds * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

export function Updates() {
  const [status, setStatus] = useState<UpdateStatus>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const serial = useRef(0)
  const active = !!status && ['downloading', 'waiting', 'restarting'].includes(status.state)

  async function run(operation: Operation, quiet = false) {
    const ticket = ++serial.current
    if (!quiet) {
      setBusy(true)
      setError('')
    }
    try {
      const next = await send(operation)
      if (ticket === serial.current) setStatus(next)
      return true
    } catch (reason) {
      // The server is briefly away while it restarts.
      if (ticket === serial.current && !quiet) setError(describe(reason))
    } finally {
      if (ticket === serial.current && !quiet) setBusy(false)
    }
  }
  async function choose(mode: Mode) {
    const before = status
    if (before) setStatus({ ...before, mode })
    if (!(await run({ operation: 'mode', mode }))) setStatus(before)
  }
  useEffect(() => {
    void run({ operation: 'status' })
    return () => {
      serial.current++
    }
  }, [])
  useEffect(() => {
    if (busy) return
    const timer = setInterval(() => void run({ operation: 'status' }, true), active ? 1500 : 15000)
    return () => clearInterval(timer)
  }, [active, busy])

  return (
    <div className="setup-body updates">
      <h1 tabIndex={-1}>Updates</h1>
      <p>Keep the Factory server on this computer up to date. This setting applies to every workspace.</p>
      {status && (
        <section className="update-version" aria-label="Installed version">
          <div>
            <small>Installed version</small>
            <strong>{status.version}</strong>
          </div>
          {status.available && status.latest ? (
            <div>
              <small>Available</small>
              <strong>{status.latest}</strong>
              {status.notes && (
                <a className="link" href={status.notes} target="_blank" rel="noopener noreferrer">
                  Release notes <ExternalLink size={14} />
                </a>
              )}
            </div>
          ) : (
            status.checkedAt && (
              <span className="row">
                <CheckCircle2 /> Up to date
              </span>
            )
          )}
        </section>
      )}
      {status?.message && (
        <p role="status" className={status.state === 'failed' ? 'error' : 'update-message'}>
          {active && <RefreshCw className="spin" size={15} />} {status.message}
        </p>
      )}
      {status?.last && !status.last.ok && (
        <p role="alert" className="error">
          Factory {status.last.to} could not start, so this server went back to {status.last.from}.{' '}
          {status.last.error}
        </p>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {status?.supported && (
        <fieldset disabled={busy}>
          <legend>New releases</legend>
          {modes.map(([mode, label, copy]) => (
            <label key={mode}>
              <input
                type="radio"
                name="update-mode"
                checked={status.mode === mode}
                onChange={() => void choose(mode)}
              />
              <span>
                {label}
                <small>{copy}</small>
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {status?.supported && (
        <div className="setup-actions">
          <button
            className="secondary"
            disabled={busy || active}
            onClick={() => void run({ operation: 'check' })}
          >
            <RefreshCw /> Check for updates
          </button>
          {status.available && (
            <button
              className="primary"
              disabled={busy || active}
              onClick={() => void run({ operation: 'install' })}
            >
              <ArrowUpCircle /> Update and restart
            </button>
          )}
        </div>
      )}
      {status?.checkedAt && (
        <small className="update-checked">Last checked {moment(status.checkedAt)}</small>
      )}
      {!status && !error && <small>Checking this server…</small>}
    </div>
  )
}

/** A tab opened before an update still runs the old editor. Never reload over a draft. */
export function UpdateNotice() {
  const { snapshot, settings, openSettings } = useEditor()
  const { user } = useAuth()
  const loaded = useRef(snapshot.version)
  const [available, setAvailable] = useState<string>()
  const [dismissed, setDismissed] = useState<string>()
  const updated = !!snapshot.version && snapshot.version !== loaded.current
  useEffect(() => {
    if (!user.owner) return
    const read = () =>
      void send({ operation: 'status' }).then(
        (next) => setAvailable(next.mode === 'notify' && next.available ? next.latest : undefined),
        () => {}, // An older server has no updates to announce.
      )
    read()
    const timer = setInterval(read, 5 * 60 * 1000)
    return () => clearInterval(timer)
  }, [user.owner])
  if (updated)
    return (
      <div role="status" className="toast update-toast">
        <ArrowUpCircle />
        <span>Factory was updated to {snapshot.version}. Reload when you have saved your drafts.</span>
        <button onClick={() => location.reload()}>Reload</button>
      </div>
    )
  if (!available || available === dismissed || settings === 'updates') return null
  return (
    <div role="status" className="toast update-toast">
      <ArrowUpCircle />
      <span>Factory {available} is available.</span>
      <button onClick={() => openSettings('updates')}>View update</button>
      <Icon label="Dismiss update" onClick={() => setDismissed(available)}>
        <X />
      </Icon>
    </div>
  )
}
