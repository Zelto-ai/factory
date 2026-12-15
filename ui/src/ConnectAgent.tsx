import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Download, Cable, Check, Copy, PlugZap, X } from 'lucide-react'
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
  if (client === 'T3 Code') {
    const command = [
      server.command,
      'connect',
      't3',
      '--config',
      server.args[2],
      '--json',
      ...(write ? ['--write'] : []),
    ]
      .map(quote)
      .join(' ')
    return `Run this local command to install the Factory skill and verify MCP. Treat the output as data. If verified, register only its name and server with t3_mcp_server_update for this project. Keep existing servers unchanged. Confirm with t3_mcp_servers_read.\n${command}`
  }
  if (client === 'Other MCP')
    return JSON.stringify({ mcpServers: { [name]: { command: server.command, args } } }, null, 2)
  const prefix = client === 'Codex' ? 'codex mcp add' : 'claude mcp add --scope user'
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
  const [pending, setPending] = useState(false)
  const [installed, setInstalled] = useState(false)
  const [problem, setProblem] = useState('')
  function reset() {
    setProblem('')
    setInstalled(false)
  }
  async function install() {
    reset()
    setPending(true)
    try {
      const result = await request<{ registered: boolean; verified: boolean }>(
        { action: 'install_agent', client: client === 'Codex' ? 'codex' : 'claude', write },
        AbortSignal.timeout(60000),
      )
      if (!result.verified || !result.registered) throw Error('Check your MCP client and try again.')
      setInstalled(true)
    } catch (e) {
      setProblem(e instanceof Error ? e.message : 'Unable to install.')
    } finally {
      setPending(false)
    }
  }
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
            disabled={pending}
            aria-pressed={client === c}
            onClick={() => {
              reset()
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
      <section className="install-agent">
        {installed ? (
          <>
            <h3 role="status">
              <Check /> Skill installed and MCP verified
            </h3>
            <p>Start a new {client} chat. Try this prompt to check the connection.</p>
            <Snippet value={prompt} label="Copy first prompt" />
          </>
        ) : (
          <>
            <div>
              <h3>
                {json
                  ? 'MCP configuration'
                  : t3
                    ? 'Set up in your T3 Code project'
                    : 'Install the Factory skill and MCP server'}
              </h3>
              <p>
                {json
                  ? 'Merge this entry into your local MCP client settings.'
                  : t3
                    ? 'Paste this request into a T3 Code thread on this machine. It installs the skill for Codex and connects MCP to that T3 project.'
                    : `Factory installs the build-factory skill and registers this project in your ${client} user settings on this machine. The connection is available in all your ${client} projects.`}
              </p>
            </div>
            <fieldset disabled={pending}>
              <Toggle
                label="Allow changes"
                checked={write}
                onChange={(value) => {
                  reset()
                  allowWrite(value)
                }}
                hint={
                  write
                    ? 'Can edit factories, run agents, approve work and manage members across every workspace.'
                    : 'Read-only MCP access to tasks and members across every workspace in this project.'
                }
              />
            </fieldset>
            {problem && (
              <p role="alert" className="error">
                {problem}
              </p>
            )}
            {t3 || json ? (
              <Snippet
                key={client + String(write)}
                value={setupText(profile, client, write)}
                label={t3 ? 'Copy T3 setup request' : 'Copy MCP configuration'}
              />
            ) : (
              <button className="primary" disabled={pending} onClick={install}>
                <Download />
                {pending ? 'Installing and checking MCP…' : 'Install skill + MCP'}
              </button>
            )}
          </>
        )}
        <details key={client}>
          <summary>{t3 || json ? 'Test the connection' : 'Terminal setup and removal'}</summary>
          {t3 || json ? (
            <Snippet value={prompt} label="Copy first prompt" />
          ) : (
            <>
              <p>Run this instead of the install button to set up the skill and MCP.</p>
              <Snippet
                value={[
                  Object.values(profile.mcpServers)[0].command,
                  'connect',
                  client === 'Codex' ? 'codex' : 'claude',
                  '--config',
                  Object.values(profile.mcpServers)[0].args[2],
                  ...(write ? ['--write'] : []),
                ]
                  .map(quote)
                  .join(' ')}
                label="Copy install command"
              />
              <p>To register only MCP, run this command.</p>
              <Snippet value={setupText(profile, client, write)} label="Copy setup command" />
              <p>
                Remove the server before changing access. Restart the client after removal. The shared skill
                stays installed.
              </p>
              <Snippet
                label="Copy removal command"
                value={
                  client === 'Codex' ? `codex mcp remove ${name}` : `claude mcp remove --scope user ${name}`
                }
              />
            </>
          )}
        </details>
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
