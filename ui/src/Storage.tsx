import { useEffect, useRef, useState } from 'react'
import { request } from './api'
import { describe } from './store'

type Mode = 'standard' | 'raspberry'
type StorageStatus = { mode: Mode; confirmSeconds: number }
type Operation = { operation: 'status' } | { operation: 'mode'; mode: Mode }

const send = (operation: Operation) => request<StorageStatus>({ action: 'storage', request: operation })

const modes: [Mode, string, string][] = [
  [
    'standard',
    'Standard',
    'Confirms every change on disk before continuing. Best for a computer or server with a normal disk.',
  ],
  [
    'raspberry',
    'Raspberry Pi',
    'For an SD card or another slow disk. Confirms changes about once a minute, so a power cut can lose the last minute. A task is still confirmed before it starts, so it never starts twice.',
  ],
]

export function Storage() {
  const [status, setStatus] = useState<StorageStatus>()
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const live = useRef(true)

  async function run(operation: Operation) {
    setBusy(true)
    setError('')
    try {
      const next = await send(operation)
      if (live.current) setStatus(next)
    } catch (reason) {
      if (live.current) setError(describe(reason))
    } finally {
      if (live.current) setBusy(false)
    }
  }
  useEffect(() => {
    live.current = true
    void run({ operation: 'status' })
    return () => {
      live.current = false
    }
  }, [])

  return (
    <div className="setup-body updates">
      <h1 tabIndex={-1}>Storage</h1>
      <p>Choose how this Factory server saves task changes to its disk. This applies to every workspace.</p>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {status && (
        <fieldset disabled={busy}>
          <legend>Storage mode</legend>
          {modes.map(([mode, label, copy]) => (
            <label key={mode}>
              <input
                type="radio"
                name="storage-mode"
                checked={status.mode === mode}
                onChange={() => void run({ operation: 'mode', mode })}
              />
              <span>
                {label}
                <small>{copy}</small>
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {!status && !error && <small>Checking this server…</small>}
    </div>
  )
}
