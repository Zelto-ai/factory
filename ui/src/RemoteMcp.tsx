import { useEffect, useState } from 'react'
import { request, type McpAccessRequest, type McpExpiry } from './api'
import { useAuth } from './Auth'
import { Select } from './Select'
import { useEditor, type RemoteClient } from './editor'
import { Snippet } from './Snippet'
import { describe } from './store'

const permissions = [
  { value: 'preview', label: 'Preview only' },
  { value: 'save', label: 'Save paused routines' },
  { value: 'full', label: 'Full control' },
]

const expirations = [
  { value: '30d', label: '30 days', adjective: '30-day' },
  { value: '90d', label: '90 days', adjective: '90-day' },
  { value: '1y', label: '1 year', adjective: '1-year' },
  { value: 'never', label: 'Never', adjective: 'permanent' },
] as const satisfies readonly { value: McpExpiry; label: string; adjective: string }[]

type Access = {
  path: string
  setup?: { name: string; prompt: string; testPrompt: string; secretName: string }
  keys: {
    id: string
    client: 'grok_bot' | null
    write: boolean
    fullControl: boolean
    expires: number | null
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

export function RemoteMcp({ client }: { client: RemoteClient }) {
  const grok = client === 'Grok Bot'
  const [promptCopy, setPromptCopy] = useState('')
  const { workspace } = useEditor()
  const { local } = useAuth()
  const [base, setBase] = useState(httpsOrigin(location.origin) ?? '')
  const [permission, setPermission] = useState('preview')
  const [expiry, setExpiry] = useState<(typeof expirations)[number]>(expirations[0])
  const [access, setAccess] = useState<Access>()
  const [pending, setPending] = useState(true)
  const [error, setError] = useState('')
  const [revealed, reveal] = useState(false)
  const [copy, setCopy] = useState('')
  const origin = httpsOrigin(base, access?.path)
  const endpoint = origin && access && origin + access.path
  const token = access?.token
  const setup = access?.setup
  const full = token ? access.keys.find((k) => k.id === access.id)?.fullControl : permission === 'full'
  const name = 'factory-' + access?.id?.slice(0, 10)
  function issue() {
    if (!origin || !endpoint || pending) return
    const expires = expiry.value
    if (grok)
      return send({
        operation: 'create_grok_bot',
        origin,
        permission: permission === 'full' || permission === 'save' ? permission : 'preview',
        expires,
      })
    return send(
      full
        ? { operation: 'create_full_control', expires }
        : { operation: 'create', write: permission === 'save', expires },
    )
  }
  async function send(op: McpAccessRequest, signal?: AbortSignal) {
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
          ? { ...next, id: old.id, token: old.token, setup: old.setup }
          : next,
      )
      if (next.token) {
        setPermission('preview')
        setExpiry(expirations[0])
      }
      reveal(false)
      setCopy('')
      setPromptCopy('')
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
        <p>Start Factory without --local-no-auth and create an owner account to connect {client} by URL.</p>
      </section>
    )

  return (
    <section className="install-agent remote-mcp">
      <div>
        <h3>
          Connect {client} to {full ? 'all workspaces' : workspace.name}
        </h3>
        <p>
          {grok
            ? 'Generate a setup prompt for Grok Bot. It adds Factory as a remote connector and checks access. You provide the key privately when Grok asks.'
            : 'T3 needs an HTTPS address that reaches this Factory server. No Factory installation is needed on the T3 machine.'}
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
                Forward <code>{access.path}</code> to Factory with its local Host header and preserve
                Authorization.{' '}
                {grok ? 'Check from a network that can reach this address.' : 'Run this on the T3 machine.'}
              </p>
              <Snippet label="Copy connection check" value={`curl -i -X POST '${endpoint}'`} />
              <p>
                Expect HTTP 401 and “Provide an active Factory MCP key.” A 403 can mean the Host or Origin
                is wrong. For 404, check the proxy path.
              </p>
            </details>
          )}
          <label>
            Key permissions
            <Select
              label="Key permissions"
              value={permission}
              options={permissions}
              disabled={pending}
              onChange={setPermission}
            />
          </label>
          {full ? (
            <p>
              <strong>Owner access to every workspace and the Factory host.</strong> This key can read
              private data, edit workflows, run agents, approve work, manage members and install software.
              Only give it to a trusted client. Manage MCP keys separately in Factory.
            </p>
          ) : (
            <p>
              {permission === 'save'
                ? 'Read this workspace definition and save new schedules. Enable them separately in Factory. Saving may require you to reauthorize agents.'
                : 'Read this workspace definition and preview schedules without saving.'}
            </p>
          )}
          <label>
            Key expiration
            <Select
              label="Key expiration"
              value={expiry.value}
              options={expirations}
              disabled={pending}
              onChange={(value) =>
                setExpiry(expirations.find((item) => item.value === value) ?? expirations[0])
              }
            />
          </label>
          {expiry.value === 'never' && <p>This key stays active until you revoke it.</p>}
          <button className="primary" disabled={pending || !endpoint} onClick={() => void issue()}>
            Create {expiry.adjective} {full ? 'full control key' : 'key'}
            {grok && ' and Grok prompt'}
          </button>
        </>
      ) : (
        <>
          {setup ? (
            <>
              <h3>1. Paste this prompt in Grok Bot</h3>
              <div className="row">
                <button
                  className="primary"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(setup.prompt)
                      setPromptCopy('Copied')
                    } catch {
                      setPromptCopy('Open the prompt below to copy it manually.')
                    }
                  }}
                >
                  Copy Grok Bot prompt
                </button>
                <small role="status">{promptCopy}</small>
              </div>
              <details>
                <summary>Review prompt for {setup.name}</summary>
                <pre>{setup.prompt}</pre>
              </details>
              <h3>2. Enter the key in Grok’s secure secret card</h3>
              <p>
                Look for <code>{setup.secretName}</code>. Paste only the key in the masked field and choose
                Save securely.
              </p>
            </>
          ) : (
            <>
              <h3>1. Paste this request in your T3 project</h3>
              <Snippet
                label="Copy T3 setup request"
                value={`Connect this T3 project to ${full ? 'Factory with owner access to all workspaces' : `Factory workspace "${workspace.id}"`}. Use request_secret to ask me privately for my Factory MCP key. Use t3_mcp_server_update with the current projectId, name "${name}", and server {"url":"${endpoint}","headers":{"Authorization":{"secretRef":"<returned secretRef>","prefix":"Bearer "}}}. Preserve other entries. Verify the project entry with t3_mcp_servers_read. Check for factory_state, factory_design and ${full ? 'factory_run' : 'factory_preview'}. Do not change Factory or run agents during setup. If unavailable, tell me to start a new thread in this project. Never print the key.`}
              />
              <h3>2. Enter the key in T3’s private prompt</h3>
            </>
          )}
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
          {setup ? (
            <>
              <h3>3. Confirm the connection</h3>
              <p>Grok should preview five scheduled times. Refresh access below to check tool discovery.</p>
              <details>
                <summary>If Grok needs another message or a manual connection</summary>
                <Snippet label="Copy test prompt" value={setup.testPrompt} />
                <p>
                  In Grok Bot, open Connect apps → Add a custom connector → Remote HTTPS. Use the URL above
                  and the name <code>{setup.name}</code>. Set the private <code>Authorization</code> header
                  to <code>Bearer</code> followed by a space and the key. Only enter the key in a private
                  field.
                </p>
              </details>
            </>
          ) : (
            <>
              <h3>3. Test in a new T3 thread</h3>
              <Snippet
                label="Copy test prompt"
                value={
                  full
                    ? `Use ${name} to call factory_state and list all workspaces. Check the agents and pending reviews in "${workspace.id}". Use factory_design to preview one improvement. Do not save, run or approve anything.`
                    : `Use ${name} to call factory_state for workspace "${workspace.id}". List the agents. Pick one, check weekdays at 9 AM in ${Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'} with factory_preview, then use factory_design to preview a paused schedule for it. Do not save or run anything.`
                }
              />
            </>
          )}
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
          Full control keys appear in every workspace. Refresh after connecting. “Tools listed” confirms
          that a client requested the tool list with that key.
        </small>
      )}
      {access?.keys.length === 0 && <small>No active keys in this workspace.</small>}
      {access?.keys.map((key) => (
        <div className="row" key={key.id}>
          <div>
            <strong>
              {key.client === 'grok_bot' && 'Grok Bot · '}factory-{key.id.slice(0, 10)} ·{' '}
              {key.fullControl
                ? 'Full control · All workspaces'
                : key.write
                  ? 'Save paused routines'
                  : 'Preview only'}
            </strong>
            <small>
              {key.lastDiscovery
                ? 'Tools listed ' + new Date(key.lastDiscovery * 1000).toLocaleString()
                : key.lastSeen
                  ? 'Connected · waiting for tool discovery'
                  : 'No requests yet'}{' '}
              · {key.lastSeen && <>Last active {new Date(key.lastSeen * 1000).toLocaleString()} · </>}
              {key.expires === null
                ? 'Never expires'
                : 'Expires ' + new Date(key.expires * 1000).toLocaleDateString()}
            </small>
          </div>
          <button
            className="secondary"
            disabled={pending}
            onClick={() => {
              if (
                window.confirm(
                  key.fullControl
                    ? 'Revoke full control for all workspaces? This blocks new requests immediately. Existing changes and queued tasks remain.'
                    : 'Revoke this key? The client will lose access immediately. Saved schedules will remain.',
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
