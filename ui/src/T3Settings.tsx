import { useEffect, useState, useRef } from 'react'
import { CheckCircle2, ExternalLink, RefreshCw, Unplug, Plug, Copy, ArrowDown } from 'lucide-react'
import { request } from './api'
import { useEditor } from './editor'
import { describe } from './store'
import type { T3Status } from './t3'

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

export function T3Settings() {
  const { workspace, dirty } = useEditor()
  const [status, setStatus] = useState<T3Status>()
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const serial = useRef(0)
  const authorization = authLink(status?.authorizationUrl)
  const waiting = !!status?.pending
  useEffect(() => {
    dirty(!!url)
    return () => dirty(false)
  }, [dirty, url])
  async function send(operation: 'status' | 'connect' | 'disconnect' | 'refresh') {
    const id = ++serial.current
    if (operation !== 'status') setBusy(true)
    setError('')
    try {
      const data = await request<T3Status>(
        operation === 'connect'
          ? { action: 't3', workspace: workspace.id, operation, url: url.trim() }
          : { action: 't3', workspace: workspace.id, operation },
        AbortSignal.timeout(60000),
      )
      if (id !== serial.current) return
      setStatus((prev) =>
        data.pending && !data.authorizationUrl
          ? { ...data, authorizationUrl: prev?.authorizationUrl }
          : data,
      )
      if (operation === 'connect' && !data.error) {
        setUrl('')
        const href = authLink(data.authorizationUrl)
        if (href) window.open(href, '_blank', 'noopener,noreferrer')
      }
    } catch (reason) {
      if (id === serial.current) setError(describe(reason))
    } finally {
      if (id === serial.current) setBusy(false)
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
        Connect {workspace.name} to T3 Code. Each agent can choose a repository, environment and model from
        this connection.
      </p>
      {(error || status?.error) && (
        <p role="alert" className="error">
          {error || status?.error}
        </p>
      )}
      {!status && !error ? (
        <small>Checking connection…</small>
      ) : waiting ? (
        <>
          <strong>Waiting for approval in T3 Code</strong>
          <p>Approve access in the new tab. This page updates automatically.</p>
          {authorization && (
            <a className="link" href={authorization} target="_blank" rel="noopener noreferrer">
              Open authorization <ExternalLink size={14} />
            </a>
          )}
        </>
      ) : status?.connected ? (
        <>
          <div className="row">
            <CheckCircle2 /> <strong>Connected</strong>
          </div>
          {status.url && <p>{status.url}</p>}
          {status.environments.map((env) => (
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
          {!status.environments.length && (
            <small>No environments available. Check T3 Code and refresh.</small>
          )}
        </>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (!busy && url.trim()) void send('connect')
          }}
        >
          <div className="t3-tutorial" aria-label="T3 connection guide">
            <div>
              <b>1</b>
              <span>
                In T3 Code, open <strong>Settings → Sharing &amp; access</strong>.
              </span>
            </div>
            <figure aria-label="Example of the T3 authorized clients menu">
              <span>Authorized clients</span>
              <strong>
                <Plug />
                Use in another app (MCP)
              </strong>
            </figure>
            <div>
              <b>2</b>
              <span>
                Choose <strong>Use in another app (MCP)</strong> and copy the MCP URL.
              </span>
            </div>
            <figure>
              <code>https://your-environment…/mcp</code>
              <Copy />
            </figure>
            <div>
              <b>3</b>
              <span>Paste the URL here, then approve Factory in T3 Code.</span>
            </div>
            <ArrowDown />
          </div>
          <label>
            MCP URL
            <input
              type="url"
              required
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
          <button className="primary" disabled={busy || !url.trim()}>
            {busy ? 'Connecting…' : 'Connect T3 Code'}
          </button>
        </form>
      )}
      {(waiting || status?.connected || error) && (
        <div className="setup-actions">
          <button
            disabled={busy}
            className="secondary"
            onClick={() => void send(!waiting && status?.connected ? 'refresh' : 'status')}
          >
            <RefreshCw />
            {waiting || !status?.connected ? 'Check status' : 'Refresh'}
          </button>
          {(waiting || status?.connected) && (
            <button
              className="danger"
              disabled={busy}
              onClick={() => {
                if (
                  waiting ||
                  window.confirm(
                    'Disconnect T3 Code from ' +
                      workspace.name +
                      '? Agents using it will stop receiving new runs.',
                  )
                )
                  void send('disconnect')
              }}
            >
              <Unplug />
              {waiting ? 'Cancel' : 'Disconnect'}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
