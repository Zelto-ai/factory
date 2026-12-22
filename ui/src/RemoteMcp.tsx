import { useEffect, useState } from 'react'
import { request } from './api'
import { useAuth } from './Auth'
import { Toggle } from './controls'
import { useEditor } from './editor'
import { Snippet } from './Snippet'
import { describe } from './store'

type Access = {
  path: string
  keys: {
    id: string
    write: boolean
    expires: number
    lastSeen: number | null
    lastDiscovery: number | null
  }[]
  id?: string
  token?: string
}

function httpsOrigin(input: string, path?: string) {
  try {
    const url = new URL(input)
    if (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      /^[a-z0-9.[\]:-]+$/i.test(url.hostname) &&
      (url.pathname === '/' || url.pathname === path) &&
      !url.search &&
      !url.hash
    )
      return url.origin
  } catch {
    return undefined
  }
}

export function RemoteMcp() {
  const { workspace } = useEditor()
  const { local } = useAuth()
  const [base, setBase] = useState(httpsOrigin(location.origin) ?? '')
  const [write, setWrite] = useState(false)
  const [access, setAccess] = useState<Access>()
  const [pending, setPending] = useState(true)
  const [error, setError] = useState('')
  const [revealed, reveal] = useState(false)
  const [copy, setCopy] = useState('')
  const origin = httpsOrigin(base, access?.path)
  const endpoint = origin && access && origin + access.path
  const token = access?.token
  const name = 'factory-' + access?.id?.slice(0, 10)
  async function send(
    op:
      { operation: 'list' } | { operation: 'create'; write: boolean } | { operation: 'revoke'; id: string },
    signal?: AbortSignal,
  ) {
    setPending(true)
    setError('')
    try {
      const next = await request<Access>(
        { action: 'mcp_access', workspace: workspace.id, request: op },
        signal,
      )
      if (signal?.aborted) return
      setAccess((old) =>
        old?.id && next.keys.some((k) => k.id === old.id) && !next.token
          ? { ...next, id: old.id, token: old.token }
          : next,
      )
      reveal(false)
      setCopy('')
    } catch (e) {
      if (!signal?.aborted) setError(describe(e))
    } finally {
      if (!signal?.aborted) setPending(false)
    }
  }
  useEffect(() => {
    if (local) return
    const controller = new AbortController()
    void send({ operation: 'list' }, controller.signal)
    return () => controller.abort()
  }, [workspace.id, local])

  if (local)
    return (
      <section>
        <h3>Owner account required</h3>
        <p>Start Factory without --local-no-auth and create an owner account to connect T3 by URL.</p>
      </section>
    )

  return (
    <section className="install-agent remote-mcp">
      <div>
        <h3>Connect T3 Code to {workspace.name}</h3>
        <p>
          T3 needs an HTTPS address that reaches this Factory server. No Factory installation is needed on
          the T3 machine.
        </p>
      </div>
      {!token && (
        <label>
          Factory HTTPS address
          <input
            type="url"
            value={base}
            placeholder="https://factory.example.com"
            autoComplete="off"
            disabled={pending}
            onChange={(e) => setBase(e.target.value)}
          />
        </label>
      )}
      {base && !origin && (
        <small>Enter an HTTPS origin or the full MCP URL without credentials or a query.</small>
      )}
      {endpoint && <Snippet value={endpoint} label="Copy MCP URL" />}
      {!token ? (
        <>
          {endpoint && (
            <details>
              <summary>Check the HTTPS connection before creating a key</summary>
              <p>
                Your proxy must forward only <code>{access.path}</code> to Factory with its local Host
                header and preserve Authorization. Run this on the T3 machine.
              </p>
              <Snippet label="Copy connection check" value={`curl -i -X POST '${endpoint}'`} />
              <p>
                Expect HTTP 401 and “Provide an active Factory MCP key.” A 403 can mean the Host or Origin
                is wrong. For 404, check the proxy path.
              </p>
            </details>
          )}
          <Toggle
            label="Save paused routines"
            checked={write}
            disabled={pending}
            onChange={setWrite}
            hint={
              write
                ? 'Can read the workspace definition and save new schedules. Enable them separately in Factory. Saving may require you to reauthorize agents.'
                : 'Can read this workspace definition and preview schedules. Cannot save.'
            }
          />
          <button
            className="primary"
            disabled={pending || !endpoint}
            onClick={() => void send({ operation: 'create', write })}
          >
            Create 30-day key
          </button>
        </>
      ) : (
        <>
          <h3>1. Paste this request in your T3 project</h3>
          <Snippet
            label="Copy T3 setup request"
            value={`Connect this T3 project to Factory workspace "${workspace.id}". Use request_secret to ask me privately for my Factory MCP key. Use t3_mcp_server_update with the current projectId, name "${name}", and server {"url":"${endpoint}","headers":{"Authorization":{"secretRef":"<returned secretRef>","prefix":"Bearer "}}}. Preserve other entries. Verify the project entry with t3_mcp_servers_read. Check for factory_state, factory_preview and factory_design. If unavailable, tell me to start a new thread in this project. Never print the key.`}
          />
          <h3>2. Enter the key in T3’s private prompt</h3>
          <small>Keep it out of chat. You can only copy this key until you close this setup.</small>
          <div className="row">
            <button
              className="primary"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(token)
                  setCopy('Copied')
                } catch {
                  reveal(true)
                  setCopy('Select the key and copy it manually.')
                }
              }}
            >
              Copy private key
            </button>
            <button className="link" onClick={() => reveal(!revealed)}>
              {revealed ? 'Hide key' : 'Show key'}
            </button>
            <small role="status">{copy}</small>
          </div>
          {revealed && (
            <input
              readOnly
              aria-label="Private MCP key"
              autoComplete="off"
              value={token}
              onFocus={(e) => e.target.select()}
            />
          )}
          <h3>3. Test in a new T3 thread</h3>
          <Snippet
            label="Copy test prompt"
            value={`Use ${name} to call factory_state for workspace "${workspace.id}". List the agents. Pick one, check weekdays at 9 AM in ${Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'} with factory_preview, then use factory_design to preview a paused schedule for it. Do not save or run anything.`}
          />
        </>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <div className="row">
        <h3>Active keys</h3>
        <button className="link" disabled={pending} onClick={() => void send({ operation: 'list' })}>
          Refresh access
        </button>
      </div>
      {access && access.keys.length > 0 && (
        <small>
          Refresh after starting a T3 thread. “Tools listed” confirms that a client requested the tool list
          with that key.
        </small>
      )}
      {access?.keys.length === 0 && <small>No active keys in this workspace.</small>}
      {access?.keys.map((key) => (
        <div className="row" key={key.id}>
          <div>
            <strong>
              factory-{key.id.slice(0, 10)} · {key.write ? 'Save paused routines' : 'Preview only'}
            </strong>
            <small>
              {key.lastDiscovery
                ? 'Tools listed ' + new Date(key.lastDiscovery * 1000).toLocaleString()
                : key.lastSeen
                  ? 'Connected · waiting for tool discovery'
                  : 'No requests yet'}{' '}
              · Expires {new Date(key.expires * 1000).toLocaleDateString()}
            </small>
          </div>
          <button
            className="secondary"
            disabled={pending}
            onClick={() => {
              if (
                window.confirm(
                  'Revoke this key? T3 will lose access immediately. Saved schedules will remain.',
                )
              )
                void send({ operation: 'revoke', id: key.id })
            }}
          >
            Revoke
          </button>
        </div>
      ))}
    </section>
  )
}
