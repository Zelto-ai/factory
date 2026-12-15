import { useEffect, useState } from 'react'
import { ArrowRight, Cloud, RefreshCw } from 'lucide-react'
import { request, type Board } from './api'
import { CopyText } from './controls'
import { useEditor } from './editor'

const providers = {
  linear: 'Linear',
  slack: 'Slack',
  github: 'GitHub',
  jira: 'Jira',
  raw: 'Other Connect events',
}
type Provider = keyof typeof providers
type Sync = {
  id: string
  channel: string
  state: string
  reason?: string
  accept?: string
  connect?: { connector: string }
  slack?: { channel: string }
}
type Result = {
  installed?: boolean
  version?: string
  node?: boolean
  npm?: boolean
  identity?: string
  channels?: string[]
  syncs?: Sync[]
  sync?: Sync
  warning?: string
  result?: string
}
const invoke = (data: Record<string, unknown>) =>
  request<Result>({ action: 'board_sync', request: data }, AbortSignal.timeout(150000))
const quote = (s: string) => (/^[a-zA-Z0-9_./-]+$/.test(s) ? s : "'" + s.replaceAll("'", "'\\''") + "'")

export function BoardSync({ board }: { board: Board }) {
  const { workspace } = useEditor()
  const [provider, choose] = useState<Provider>('linear')
  const [scope, team] = useState('')
  const [remote, name] = useState('General')
  const [channel, destination] = useState(board.id)
  const [source, input] = useState('')
  const [slackWorkspace, slack] = useState('')
  const [status, installed] = useState<Result>()
  const [inventory, inspect] = useState<Result>()
  const [preview, review] = useState<Result>()
  const [finished, done] = useState<Result>()
  const [busy, loading] = useState('')
  const [error, problem] = useState('')
  const [remove, removing] = useState('')
  const [key, sourceKey] = useState('')
  const [publish, output] = useState('')
  const [target, to] = useState('')
  const watched = new Set(workspace.factories.flatMap((f) => f.agents.flatMap((a) => a.watches)))
  const from = { scope: scope.trim(), remote: remote.trim(), channel: channel.trim() }
  const form = remove
    ? { operation: 'remove', ...from, id: remove }
    : {
        operation: 'create',
        ...from,
        provider,
        ...(provider === 'slack'
          ? { slack_channel: source.trim(), slack_workspace: slackWorkspace.trim() || undefined }
          : { connector: source.trim() }),
      }
  function clear() {
    review(undefined)
    done(undefined)
    removing('')
    problem('')
  }
  function reset() {
    clear()
    inspect(undefined)
  }
  useEffect(() => {
    let live = true
    invoke({ operation: 'status' })
      .then((r) => {
        if (live) installed(r)
      })
      .catch((e) => {
        if (live) problem(e.message)
      })
    return () => {
      live = false
    }
  }, [])
  async function run(op: string, id = '') {
    if (busy) return
    loading(op)
    problem('')
    try {
      if (op === 'setup') installed(await invoke({ operation: 'setup' }))
      else if (op === 'inspect') {
        const result = await invoke({ operation: 'inspect', scope: from.scope, remote: from.remote })
        clear()
        inspect(result)
      } else if (op === 'apply') {
        const result = await invoke({ ...form, apply: true })
        done(result)
        review(undefined)
        removing('')
        inspect(undefined)
      } else {
        const result = await invoke(id ? { operation: 'remove', ...from, id } : form)
        done(undefined)
        removing(id)
        review(result)
      }
    } catch (e) {
      problem(e instanceof Error ? e.message : 'Board request failed. Inspect before retrying.')
    } finally {
      loading('')
    }
  }
  const command = [
    'factory',
    'board',
    'run',
    '--scope',
    from.scope,
    '--remote',
    from.remote,
    '--channel',
    from.channel,
    '--workspace',
    workspace.id,
    '--board',
    board.id,
    ...(key.trim() ? ['--sync-source', key.trim()] : []),
    ...(publish && target.trim() ? ['--publish', publish + '=' + target.trim()] : []),
  ]
    .map(quote)
    .join(' ')
  const existing = inventory?.syncs?.filter((s) => s.channel === from.channel) ?? []
  return (
    <fieldset className="board-sync" disabled={!!busy}>
      <section>
        <div>
          <h3>
            <Cloud />
            Vercel Board
          </h3>
          <p>Mirror a source into a Vercel channel, then route tasks to {board.name}.</p>
        </div>
        {status && !status.installed && (
          <div>
            <p>
              {status.node
                ? 'Install the pinned SDK on this host to connect. You can preview without installing.'
                : 'Install Node 24.2+ and npm on the host first.'}
            </p>
            <button
              className="secondary"
              disabled={!status.node || !status.npm}
              onClick={() => run('setup')}
            >
              {busy === 'setup' ? 'Installing…' : 'Install Board SDK'}
            </button>
          </div>
        )}
        <label>
          Vercel team
          <input
            placeholder="Team slug or ID"
            value={scope}
            onChange={(e) => {
              team(e.target.value)
              reset()
            }}
          />
        </label>
        <label>
          Vercel board
          <input
            value={remote}
            onChange={(e) => {
              name(e.target.value)
              reset()
            }}
          />
        </label>
        <button
          className="secondary"
          disabled={!status?.installed || !from.scope || !from.remote}
          onClick={() => run('inspect')}
        >
          <RefreshCw /> {busy === 'inspect' ? 'Checking…' : 'Check channels and syncs'}
        </button>
        {inventory ? (
          <p>
            Connected as {inventory.identity} · {inventory.channels?.length} channels
          </p>
        ) : (
          <p>
            Use <code>vercel login</code> on this machine first. Use a dedicated channel for this route.
          </p>
        )}
        <label>
          Board channel
          <input
            list="board-channels"
            value={channel}
            onChange={(e) => {
              destination(e.target.value)
              clear()
            }}
          />
        </label>
        <datalist id="board-channels">
          {inventory?.channels?.map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
        {inventory && !inventory.channels?.includes(from.channel) && (
          <p className="warning">Choose an existing channel or create it in Vercel Board first.</p>
        )}
        {existing.map((item) => (
          <div key={item.id}>
            <h3>
              {item.connect?.connector ?? item.slack?.channel} · {item.state}
            </h3>
            <p>{item.reason}</p>
            {item.accept && (
              <div className="row">
                <code>{item.accept}</code>
                <CopyText value={item.accept} />
              </div>
            )}
            <button className="subtle danger" onClick={() => run('preview', item.id)}>
              Review removal
            </button>
          </div>
        ))}
      </section>
      {!remove && (
        <section>
          <label>
            Sync from
            <select
              value={provider}
              onChange={(e) => {
                choose(e.target.value as Provider)
                input('')
                clear()
              }}
            >
              {Object.entries(providers).map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            {provider === 'slack' ? 'Slack channel' : 'Vercel Connect connector'}
            <input
              placeholder={
                provider === 'slack' ? '#support' : (provider === 'raw' ? 'telegram' : provider) + '/acme'
              }
              value={source}
              onChange={(e) => {
                input(e.target.value)
                clear()
              }}
            />
          </label>
          {provider === 'slack' && (
            <label>
              Slack workspace (optional)
              <input
                placeholder="Workspace ID or domain"
                value={slackWorkspace}
                onChange={(e) => {
                  slack(e.target.value)
                  clear()
                }}
              />
            </label>
          )}
          <p>
            {provider === 'slack'
              ? 'Invite Vercel’s app to a private channel. Messages and replies sync both ways after someone confirms in Slack.'
              : provider === 'raw'
                ? 'Each event becomes a message with a JSON attachment. Factory receives only the event type.'
                : 'Enable triggers in Vercel Connect. All issues covered by this connector sync into Board. Replies stay on Board.'}
          </p>
          {!preview && (
            <button
              className="primary"
              disabled={!from.scope || !from.remote || !from.channel || !source.trim()}
              onClick={() => run('preview')}
            >
              Preview sync
              <ArrowRight />
            </button>
          )}
        </section>
      )}
      {preview && (
        <section>
          <h3>{remove ? 'Remove sync ' + remove : 'Review sync'}</h3>
          <p>
            {!remove && source + ' → '}
            {from.scope} / {from.remote} / {from.channel}
          </p>
          <p className="warning">{preview.warning || 'This changes the hosted Vercel board.'}</p>
          {!inventory && (
            <p>Check channels and syncs above before applying. Preview again once connected.</p>
          )}
          <button
            className={remove ? 'danger' : 'primary'}
            disabled={!inventory?.channels?.includes(from.channel)}
            onClick={() => run('apply')}
          >
            {remove ? 'Remove sync' : provider === 'slack' ? 'Request Slack approval' : 'Start sync'}
          </button>
          <button className="subtle" onClick={clear}>
            Cancel
          </button>
        </section>
      )}
      {finished && (
        <section role="status">
          <h3>{finished.result === 'removed' ? 'Sync removed' : 'Board sync · ' + finished.sync?.state}</h3>
          <p>{finished.sync?.reason}</p>
          {finished.sync?.accept && (
            <>
              <p>Paste this into {source} and confirm in Slack.</p>
              <div className="row">
                <code>{finished.sync.accept}</code>
                <CopyText value={finished.sync.accept} />
              </div>
            </>
          )}
        </section>
      )}
      {error && (
        <section role="alert">
          <p className="error">{error}</p>
        </section>
      )}
      <section>
        <h3>Route tasks to {board.name}</h3>
        {!watched.has(board.id) ? (
          <p>Connect this board to an agent before starting a listener.</p>
        ) : (
          <>
            <p>
              Run in this project’s folder. The listener claims ready tasks in this channel. Synced messages
              stay in Board until you turn them into tasks.
            </p>
            <details>
              <summary>Automatic intake and output</summary>
              <label>
                Promote new messages from
                <input
                  value={key}
                  onChange={(e) => sourceKey(e.target.value)}
                  placeholder="Exact message.from key"
                />
              </label>
              <p>
                Only matching new threads observed while the listener runs are promoted. All ready tasks
                remain eligible.
              </p>
              <label>
                Publish output from
                <select value={publish} onChange={(e) => output(e.target.value)}>
                  <option value="">Keep results local</option>
                  {workspace.boards
                    .filter((b) => !watched.has(b.id))
                    .map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                </select>
              </label>
              {publish && (
                <label>
                  Output channel
                  <input value={target} onChange={(e) => to(e.target.value)} />
                </label>
              )}
            </details>
            {from.scope && from.remote && from.channel && (!publish || target.trim()) && (
              <div className="agent-snippet">
                <pre>{command}</pre>
                <CopyText label="Copy listener command" value={command} />
              </div>
            )}
            <p>Ctrl+C stops this listener. The hosted sync keeps running.</p>
          </>
        )}
      </section>
    </fieldset>
  )
}
