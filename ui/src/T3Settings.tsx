import { useEffect, useState, useRef } from 'react'
import { CheckCircle2, ExternalLink, RefreshCw, Unplug, Plus } from 'lucide-react'
import { request } from './api'
import { useEditor } from './editor'
import { describe } from './store'
import type { T3Status, T3Connection } from './t3'

function authLink(raw?: string) {
  if (!raw) return
  try {
    const url = new URL(raw)
    if (
      url.protocol === 'https:' ||
      (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    )
      return url.href
  } catch {
    /* An invalid link cannot be opened. */
  }
}

function connections(status?: T3Status): T3Connection[] {
  if (status?.connections) return status.connections
  if (!status?.pending && !status?.connected) return []
  return [{ ...status, id: 'default', name: 'Default' }]
}

function Connection({
  row,
  busy,
  authorization,
  send,
}: {
  row: T3Connection
  busy: boolean
  authorization?: string
  send: (operation: 'status' | 'refresh' | 'disconnect', connection?: string) => void
}) {
  const { workspace } = useEditor()
  return (
    <section className="t3-connection" aria-label={row.name}>
      <div className="t3-heading">
        <h2>{row.name}</h2>
        {row.connected && (
          <span className="row">
            <CheckCircle2 />
            Connected
          </span>
        )}
      </div>
      {row.url && <small>{row.url}</small>}
      {row.error && (
        <p className="error" role="alert">
          {row.error}
        </p>
      )}
      {row.pending ? (
        <div className="t3-pending">
          <strong>Waiting for approval in T3 Code</strong>
          <p>Approve access in the new tab. This page updates automatically.</p>
          {authorization && (
            <a className="link" href={authorization} target="_blank" rel="noopener noreferrer">
              Open authorization <ExternalLink size={14} />
            </a>
          )}
        </div>
      ) : (
        row.connected && (
          <>
            {row.environments.map((env) => (
              <details key={env.id} className="t3-env">
                <summary>{env.name}</summary>
                <h3>Repositories</h3>
                {env.projects.map((p) => (
                  <p key={p.id}>
                    {p.name}
                    <small>{p.path}</small>
                  </p>
                ))}
                {!env.projects.length && <small>No repositories available</small>}
                <h3>Providers and models</h3>
                {env.providers.map((p) => (
                  <p key={p.id}>
                    {p.name}
                    <small>{p.models.map((m) => m.name).join(' · ') || 'No models available'}</small>
                  </p>
                ))}
                {!env.providers.length && <small>No providers available</small>}
              </details>
            ))}
            {!row.environments.length && (
              <small>No environments available. Check T3 Code and refresh.</small>
            )}
          </>
        )
      )}
      <div className="setup-actions">
        <button
          disabled={busy}
          className="secondary"
          onClick={() => (row.connected ? send('refresh', row.id) : send('status'))}
        >
          <RefreshCw />
          {row.connected ? 'Refresh' : 'Check status'}
        </button>
        <button
          className="danger"
          disabled={busy}
          onClick={() => {
            if (
              row.pending ||
              window.confirm(
                'Disconnect ' +
                  row.name +
                  ' from ' +
                  workspace.name +
                  '? Agents using this connection will stop receiving new runs.',
              )
            )
              send('disconnect', row.id)
          }}
        >
          <Unplug /> {row.pending ? 'Cancel' : 'Disconnect'}
        </button>
      </div>
    </section>
  )
}

export function T3Settings() {
  const { workspace, dirty } = useEditor()
  const [status, setStatus] = useState<T3Status>()
  const [url, setUrl] = useState('')
  const [name, setName] = useState('')
  const [adding, setAdding] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const serial = useRef(0)
  const [links, setLinks] = useState<Map<string, string>>(() => new Map())
  const rows = connections(status)
  const waiting = rows.some((row) => row.pending)
  const id = name.trim() || 'default'
  const duplicate = rows.some((row) => (row.connected || row.pending) && row.id === id)
  const invalid = !/^[\p{L}\p{N} _.-]{1,48}$/u.test(id)
  const renewing = rows.some((row) => !row.connected && !row.pending && row.id === id)
  const canConnect = !busy && !!url.trim() && !duplicate && !invalid
  useEffect(() => {
    dirty(!!url || !!name)
    return () => dirty(false)
  }, [dirty, url, name])
  function reset() {
    setName('')
    setUrl('')
    setAdding(false)
  }
  async function send(operation: 'status' | 'connect' | 'disconnect' | 'refresh', connection?: string) {
    const ticket = ++serial.current
    if (operation !== 'status') setBusy(true)
    setError('')
    try {
      const data = await request<T3Status>(
        operation === 'connect'
          ? { action: 't3', workspace: workspace.id, operation, url: url.trim(), connection }
          : { action: 't3', workspace: workspace.id, operation, connection },
        AbortSignal.timeout(60000),
      )
      if (ticket !== serial.current) return
      setStatus(data)
      const pending = connections(data).filter((row) => row.pending)
      const href = operation === 'connect' ? authLink(data.authorizationUrl) : undefined
      setLinks((prev) => {
        const next = new Map<string, string>()
        for (const row of pending) {
          const link = connection === row.id && href ? href : prev.get(row.id)
          if (link) next.set(row.id, link)
        }
        return next
      })
      if (operation === 'connect' && !data.error) {
        reset()
        if (href) window.open(href, '_blank', 'noopener,noreferrer')
      }
    } catch (reason) {
      if (ticket === serial.current) setError(describe(reason))
    } finally {
      if (ticket === serial.current) setBusy(false)
    }
  }
  useEffect(() => {
    void send('status')
    return () => {
      serial.current++
    }
  }, [workspace.id])
  useEffect(() => {
    if (!waiting || busy || error) return
    const timer = setTimeout(() => void send('status'), 2000)
    return () => clearTimeout(timer)
  }, [status, busy, error, waiting])

  return (
    <div className="setup-body t3-settings">
      <h1 tabIndex={-1}>
        <img alt="" width="32" height="32" src="/assets/client-t3.png" />
        T3 Code
      </h1>
      <p>
        Connect {workspace.name} to one or more T3 servers. Choose an environment, repository and model for
        each agent.
      </p>
      {(error || (status?.error && !rows.length)) && (
        <p role="alert" className="error">
          {error || status?.error}
        </p>
      )}
      {!status ? (
        error ? (
          <button className="secondary" onClick={() => void send('status')}>
            Check status
          </button>
        ) : (
          <small>Checking connections…</small>
        )
      ) : (
        <>
          {rows.length > 0 && !adding && (
            <button type="button" className="secondary" disabled={busy} onClick={() => setAdding(true)}>
              <Plus />
              Add connection
            </button>
          )}
          {(adding || !rows.length) && (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                if (canConnect) void send('connect', id)
              }}
            >
              <section className="t3-tutorial" aria-label="T3 connection guide">
                <strong>In T3 Code</strong>
                <div>
                  <b>1</b>
                  <span>
                    Open <strong>Settings → Sharing &amp; access</strong>.
                  </span>
                </div>
                <figure>
                  <img
                    src="/assets/t3-sharing.png"
                    width="239"
                    alt="Sharing &amp; access selected under Connections"
                  />
                  <figcaption>T3 Code · Settings screenshot</figcaption>
                </figure>
                <div>
                  <b>2</b>
                  <span>
                    Under <strong>Authorized clients</strong>, choose{' '}
                    <strong>Use in another app (MCP)</strong> and copy your MCP URL.
                  </span>
                </div>
                <figure>
                  <img
                    src="/assets/t3-clients.png"
                    width="490"
                    alt="Use in another app (MCP) beside Authorized clients"
                  />
                  <figcaption>T3 Code · Authorized clients screenshot</figcaption>
                </figure>
              </section>
              <div className="t3-return">
                <strong>Back in Factory</strong>
                <small>Paste your URL below, select Connect T3 Code, then approve access in T3 Code.</small>
              </div>

              <label>
                Connection name
                <input
                  autoComplete="off"
                  spellCheck={false}
                  value={name}
                  maxLength={48}
                  disabled={busy}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={rows.length ? 'e.g. studio' : 'default'}
                />
              </label>
              {duplicate && name.trim() ? (
                <small role="alert">This name is already in use. Choose another name.</small>
              ) : invalid ? (
                <small role="alert">Use letters, numbers, spaces, dots, hyphens or underscores.</small>
              ) : (
                <small>
                  {duplicate
                    ? 'Choose a unique name for this connection.'
                    : renewing
                      ? 'This reconnects agents configured for ' + id + '.'
                      : 'Use this name to identify the server in the environment list.'}
                </small>
              )}
              <label>
                MCP URL
                <input
                  type="url"
                  required
                  disabled={busy}
                  autoComplete="off"
                  spellCheck={false}
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="Paste the T3 MCP URL"
                />
              </label>
              <small>
                Use a trusted T3 server. Connected agents can start threads in the selected projects.
              </small>
              <div className="row">
                <button className="primary" disabled={!canConnect}>
                  {busy ? 'Connecting…' : 'Connect T3 Code'}
                </button>
                {rows.length > 0 && (
                  <button type="button" className="secondary" disabled={busy} onClick={reset}>
                    Cancel
                  </button>
                )}
              </div>
            </form>
          )}
          {rows.map((row) => (
            <Connection key={row.id} row={row} busy={busy} send={send} authorization={links.get(row.id)} />
          ))}
        </>
      )}
    </div>
  )
}
