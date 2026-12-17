import { useReloadDraft } from './drafts'
import { useCallback, useEffect, useRef, useState } from 'react'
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

type Route = {
  scope: string
  remote: string
  channel: string
  sync_source?: string
  publish: string[]
}
type Listener = { message: string } & (
  { state: 'stopped'; running: false } | (Route & { state: 'running' | 'failed'; running: boolean })
)

function useListener(workspace: string, board: string) {
  const [listener, update] = useState<Listener>()
  const [pending, setPending] = useState('')
  const [error, setError] = useState('')
  const sequence = useRef(0)
  const control = useCallback(
    async (operation: 'status' | 'stop' | 'start', route?: Route) => {
      const id = ++sequence.current
      setPending(operation)
      setError('')
      try {
        const result = await request<Listener>({
          action: 'listener',
          request: { operation, workspace, board, ...route },
        })
        if (id === sequence.current) update(result)
      } catch (e) {
        if (id !== sequence.current) return
        setError(e instanceof Error ? e.message : 'Could not check the listener.')
        // A timeout may mean a start succeeded. Recheck before offering another start.
        update((last) => (last?.running ? last : undefined))
      } finally {
        if (id === sequence.current) setPending('')
      }
    },
    [workspace, board],
  )
  useEffect(() => {
    void control('status')
    return () => {
      sequence.current++
    }
  }, [control])
  useEffect(() => {
    if (!listener?.running || pending || error) return
    const timer = window.setTimeout(() => void control('status'), 5000)
    return () => window.clearTimeout(timer)
  }, [listener, pending, error, control])
  return { listener, pending, error, control }
}

export function BoardSync({ board }: { board: Board }) {
  const { workspace } = useEditor()
  return <BoardSettings key={JSON.stringify([workspace.id, board.id])} board={board} />
}

function BoardSettings({ board }: { board: Board }) {
  const { workspace, notify } = useEditor()
  const [provider, choose] = useState<Provider>('linear')
  const [scope, team] = useState('')
  const [remote, name] = useState('General')
  const [channel, destination] = useState(board.id)
  const [source, input] = useState('')
  const [slackWorkspace, slack] = useState('')
  useReloadDraft(['sync-team', board.id], scope, team)
  useReloadDraft(['sync-board', board.id], remote, name, 'General')
  useReloadDraft(
    ['sync-source', board.id],
    source || slackWorkspace ? JSON.stringify({ provider, source, slackWorkspace }) : '',
    (text) => {
      const saved = JSON.parse(text)
      if (!Object.hasOwn(providers, saved.provider)) return
      choose(saved.provider)
      input(saved.source)
      slack(saved.slackWorkspace)
    },
  )
  const [status, installed] = useState<Result>()
  const [inventory, inspect] = useState<Result>()
  const [preview, review] = useState<Result>()
  const [finished, done] = useState<Result>()
  const [busy, loading] = useState('')
  const [error, problem] = useState('')
  const [remove, removing] = useState('')
  const [key, sourceKey] = useState('')
  const [outputs, setOutputs] = useState(() => new Map<string, string>())
  const [reviewed, setReviewed] = useState('')
  const { listener, pending, error: listenerError, control } = useListener(workspace.id, board.id)
  const resultPanel = useRef<HTMLElement>(null)
  const focusResult = useRef(false)
  useEffect(() => {
    if (focusResult.current && !pending) {
      focusResult.current = false
      resultPanel.current?.focus()
    }
  }, [pending, listener, listenerError])
  const agents = workspace.factories.flatMap((f) => f.agents)
  const watched = new Set(agents.flatMap((a) => a.watches))
  const enabled = agents.some((a) => a.enabled && a.watches.includes(board.id))
  const terminal = workspace.boards.filter((b) => !watched.has(b.id))
  const mappings = terminal
    .map((b) => ({ id: b.id, target: outputs.get(b.id)?.trim() ?? '' }))
    .filter((m) => m.target)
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
    setReviewed('')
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
        reset()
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
  const route: Route = {
    ...from,
    sync_source: key.trim() || undefined,
    publish: mappings.map(({ id, target }) => id + '=' + target),
  }
  const reviewKey = JSON.stringify([route, inventory?.identity])
  const verified = !!(
    status?.installed &&
    status.node &&
    inventory?.identity &&
    inventory.channels?.includes(from.channel)
  )
  const validOutputs = mappings.every(
    ({ target }) => target !== from.channel && inventory?.channels?.includes(target),
  )
  const validSource =
    !route.sync_source ||
    (route.sync_source !== 'board' &&
      route.sync_source.length <= 128 &&
      /^[a-zA-Z0-9_.-]+(\/[a-zA-Z0-9_.-]+)?$/.test(route.sync_source))
  const ready = verified && validOutputs && validSource && !!listener && !listener.running && !pending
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
    ...route.publish.flatMap((mapping) => ['--publish', mapping]),
  ]
    .map(quote)
    .join(' ')
  const existing = inventory?.syncs?.filter((s) => s.channel === from.channel) ?? []
  return (
    <div className="board-sync">
      {(listener?.state === 'running' || listener?.state === 'failed') && (
        <section ref={resultPanel} tabIndex={-1}>
          <h3>{listener.running ? 'Listener running' : 'Listener exited'}</h3>
          <p>
            {listener.scope} / {listener.remote} / {listener.channel} → {board.name}
          </p>
          {listener.sync_source && <p>Promoting new threads from {listener.sync_source}</p>}
          {listener.publish.map((mapping) => (
            <p key={mapping}>Publishing {mapping.replace('=', ' → ')}</p>
          ))}
          <p role="status">{listener.message}</p>
          {listener.running && (
            <>
              <button className="danger" disabled={pending === 'stop'} onClick={() => control('stop')}>
                {pending === 'stop' ? 'Stopping…' : 'Stop listener'}
              </button>
              <p>Stopping leaves queued tasks and the hosted sync in place.</p>
            </>
          )}
        </section>
      )}
      {listenerError && (
        <section ref={listener?.running ? undefined : resultPanel} tabIndex={-1}>
          <p role="alert" className="error">
            {listenerError}
          </p>
          <button className="secondary" disabled={!!pending} onClick={() => control('status')}>
            Check listener status
          </button>
        </section>
      )}
      <fieldset className="board-sync" disabled={!!busy || pending === 'start'}>
        <section>
          <div>
            <h3>
              <Cloud />
              Vercel Board
            </h3>
            <p>Mirror a source into a Vercel channel, then route tasks to {board.name}.</p>
          </div>
          {listener?.state === 'stopped' && <p role="status">{listener.message}</p>}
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
                  <CopyText value={item.accept} notify={notify} />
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
            <h3>
              {finished.result === 'removed' ? 'Sync removed' : 'Board sync · ' + finished.sync?.state}
            </h3>
            <p>{finished.sync?.reason}</p>
            {finished.sync?.accept && (
              <>
                <p>Paste this into {source} and confirm in Slack.</p>
                <div className="row">
                  <code>{finished.sync.accept}</code>
                  <CopyText value={finished.sync.accept} notify={notify} />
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
        {!listener?.running && (
          <section>
            <h3>Route tasks to {board.name}</h3>
            {!enabled ? (
              <p>Connect this board to an enabled agent before starting a listener.</p>
            ) : (
              <>
                <p>
                  Use a dedicated channel. The listener can claim every ready task in it. Other messages
                  stay in Board until you promote them.
                </p>
                <details>
                  <summary>Automatic intake and output</summary>
                  <label>
                    Promote new messages from
                    <input
                      value={key}
                      onChange={(e) => {
                        sourceKey(e.target.value)
                        setReviewed('')
                      }}
                      placeholder="Exact message.from key"
                    />
                  </label>
                  <p>
                    Only matching new threads observed while running become tasks. Leave blank to promote
                    manually.
                  </p>
                  {!validSource && (
                    <p className="warning">Use the exact source key from a synced root message.</p>
                  )}
                  {!!terminal.length && (
                    <p>Choose where to publish completed text. Unmapped outputs can leave work pending.</p>
                  )}
                  {terminal.map((b) => (
                    <label key={b.id}>
                      Output channel for {b.name}
                      <input
                        list="board-channels"
                        placeholder="Keep local"
                        value={outputs.get(b.id) ?? ''}
                        onChange={(e) => {
                          setOutputs(new Map(outputs).set(b.id, e.target.value))
                          setReviewed('')
                        }}
                      />
                    </label>
                  ))}
                  {inventory && !validOutputs && (
                    <p className="warning">Choose existing output channels different from the input.</p>
                  )}
                </details>
                {!verified && (
                  <p>Check channels and syncs above and choose a verified input channel to start here.</p>
                )}
                {reviewed === reviewKey && ready ? (
                  <>
                    <h3>Review listener</h3>
                    <p>
                      {inventory?.identity} · {from.scope} / {from.remote} / {from.channel} → {board.name}
                    </p>
                    <p className="warning">
                      This host can claim existing and future ready tasks and run live agents that use your
                      subscription.
                    </p>
                    {route.sync_source && (
                      <p>Automatically promote new threads from {route.sync_source}.</p>
                    )}
                    {mappings.map(({ id, target }) => (
                      <p className="warning" key={id}>
                        Publish completed text from {id} to {target} on Vercel Board.
                      </p>
                    ))}
                    <button
                      className="primary"
                      onClick={() => {
                        setReviewed('')
                        focusResult.current = true
                        void control('start', route)
                      }}
                    >
                      Start listener
                    </button>
                    <button className="subtle" onClick={() => setReviewed('')}>
                      Cancel listener setup
                    </button>
                  </>
                ) : (
                  <button className="primary" disabled={!ready} onClick={() => setReviewed(reviewKey)}>
                    {pending === 'start' ? 'Starting…' : 'Review listener'}
                  </button>
                )}
                {from.scope && from.remote && from.channel && (
                  <>
                    <p>
                      Or run one listener in your project’s terminal. Ctrl+C stops it without removing the
                      hosted sync.
                    </p>
                    <div className="agent-snippet">
                      <pre>{command}</pre>
                      <CopyText label="Copy listener command" value={command} notify={notify} />
                    </div>
                  </>
                )}
              </>
            )}
          </section>
        )}
      </fieldset>
    </div>
  )
}
