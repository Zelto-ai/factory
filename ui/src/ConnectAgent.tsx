import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Cable, Check, Copy, PlugZap, X } from 'lucide-react'
import { request } from './api'
import { useAuth } from './Auth'
import { Icon, Toggle } from './controls'
import { useEditor } from './editor'

type Profile = { mcpServers: Record<string, { command: string; args: string[] }> }
const clients = ['Codex', 'Claude Code', 'T3 Code', 'Other MCP'] as const
type Client = (typeof clients)[number]

function quote(value: string) {
  return /^[a-zA-Z0-9_./-]+$/.test(value) ? value : "'" + value.replaceAll("'", "'\\''") + "'"
}

export function setupText(profile: Profile, client: Client, write: boolean) {
  const [name, server] = Object.entries(profile.mcpServers)[0]
  const args = server.args.filter((arg) => !write || arg !== '--read-only')
  if (client === 'T3 Code')
    return `Use t3_mcp_server_update to add this MCP server to the current T3 Code project only. Keep other servers unchanged. Confirm with t3_mcp_servers_read.\n${JSON.stringify({ name, server: { command: server.command, args } }, null, 2)}`
  if (client === 'Other MCP')
    return JSON.stringify({ mcpServers: { [name]: { command: server.command, args } } }, null, 2)
  const prefix = client === 'Codex' ? 'codex mcp add' : 'claude mcp add --scope local'
  return [prefix, quote(name), '--', ...[server.command, ...args].map(quote)].join(' ')
}

function Snippet({ value, label }: { value: string; label: string }) {
  const [status, setStatus] = useState('')
  useEffect(() => {
    if (!status) return
    const timer = setTimeout(() => setStatus(''), 2500)
    return () => clearTimeout(timer)
  }, [status])
  return (
    <div className="agent-snippet">
      <pre>{value}</pre>
      <Icon
        label={label}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value)
            setStatus('Copied')
          } catch {
            setStatus('Select and copy manually')
          }
        }}
      >
        {status === 'Copied' ? <Check /> : <Copy />}
      </Icon>
      {status && <span role="status">{status}</span>}
    </div>
  )
}

function Setup() {
  const { workspace, factory } = useEditor()
  const [client, choose] = useState<Client>('Codex')
  const [write, allowWrite] = useState(false)
  const [profile, setProfile] = useState<Profile>()
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    request<Profile>({ action: 'connection' }, controller.signal)
      .then(setProfile)
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message)
      })
    return () => controller.abort()
  }, [])
  if (error)
    return (
      <section>
        <p className="error">{error}</p>
        <p>
          Run <code>factory connect</code> from your project folder for the MCP configuration.
        </p>
      </section>
    )
  if (!profile) return <section>Loading project settings…</section>
  const name = Object.keys(profile.mcpServers)[0]
  const t3 = client === 'T3 Code'
  const json = client === 'Other MCP'
  const prompt = `Use ${name} to call factory_state. Explain how work moves through factory "${factory.id}" in workspace "${workspace.id}". ${write ? 'Propose one improvement and ask before saving it.' : 'Suggest one improvement without changing anything.'}`
  return (
    <>
      <div className="agent-clients">
        {clients.map((c) => (
          <button
            key={c}
            aria-pressed={client === c}
            onClick={() => {
              choose(c)
              allowWrite(false)
            }}
          >
            {c === 'Other MCP' ? (
              <Cable />
            ) : (
              <img alt="" src={`/assets/client-${c.split(' ')[0].toLowerCase()}.png`} />
            )}
            {c}
          </button>
        ))}
      </div>
      <section>
        <div>
          <h3>1. Choose access</h3>
          <p>
            Local MCP lets your agent read tasks and members across every workspace in this project. Only
            connect a trusted client.
          </p>
        </div>
        <Toggle
          label="Allow changes"
          checked={write}
          onChange={allowWrite}
          hint={
            write
              ? 'Full access, including editing factories, running agents, approving work and managing members.'
              : 'Read-only. Your agent can inspect and simulate workflows.'
          }
        />
        {write && <p className="warning">This grants control of all workspaces, including live agents.</p>}
      </section>
      <section>
        <div>
          <h3>2. {t3 ? 'Paste into T3 Code' : json ? 'Add the MCP server' : 'Run in your terminal'}</h3>
          <p>
            {t3
              ? 'Open your project on this machine and send this setup request to a T3 Code agent with permission to configure MCP.'
              : json
                ? 'Merge this entry into your client’s MCP settings on the machine running Factory.'
                : client === 'Codex'
                  ? 'Run on the machine running Factory. Codex saves the server for your user account.'
                  : 'Run from the folder you open in Claude Code on this machine. The connection is local to that project.'}
          </p>
        </div>
        <Snippet
          key={client + String(write)}
          value={setupText(profile, client, write)}
          label={t3 ? 'Copy T3 setup request' : json ? 'Copy MCP configuration' : 'Copy setup command'}
        />
        <details>
          <summary>Change access or disconnect</summary>
          <p>
            {t3
              ? `Ask T3 Code to remove ${name} from this project with t3_mcp_server_update.`
              : json
                ? `Remove ${name} from your client’s MCP settings.`
                : 'Remove the existing connection before adding it again with different access.'}
          </p>
          {!json && !t3 && (
            <Snippet
              label="Copy removal command"
              value={
                client === 'Codex' ? `codex mcp remove ${name}` : `claude mcp remove --scope local ${name}`
              }
            />
          )}
          <p>Restart your client to end the old connection.</p>
        </details>
      </section>
      <section>
        <div>
          <h3>3. Try it in a new chat</h3>
          <p>
            Restart your client and send this prompt. Check that the reply describes the boards on this
            canvas.
          </p>
        </div>
        <Snippet value={prompt} label="Copy first prompt" />
      </section>
    </>
  )
}

export function ConnectAgent({ children, close }: { children: ReactNode; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  const { user } = useAuth()
  return (
    <dialog
      className="connect-agent"
      ref={ref}
      aria-labelledby="connect-title"
      onCancel={close}
      onClick={(e) => {
        if (e.currentTarget === e.target) close()
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="inspector-head">
        <PlugZap />
        <h2 id="connect-title">Connect your agent</h2>
        <Icon label="Close setup" onClick={close}>
          <X />
        </Icon>
      </div>
      <div className="panel-body">
        {user.owner ? (
          <Setup />
        ) : (
          <section>
            <h3>Ask the project owner</h3>
            <p>
              Local MCP connects to every workspace on the host. Only the owner can view setup commands. For
              access limited to your workspaces, use the Factory SDK with your own account.
            </p>
          </section>
        )}
        <section>
          <details>
            <summary>Canvas guide and shortcuts</summary>
            {children}
          </details>
        </section>
      </div>
    </dialog>
  )
}
