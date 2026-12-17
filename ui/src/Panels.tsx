import { FormField } from './FormField'
import { MetricEditor } from './CanvasMetrics'
import { useReloadDraft } from './drafts'
import { ChannelReviews } from './Reviews'
import { ConnectAgent } from './ConnectAgent'
import { ImagePanel } from './CanvasImage'
import { BoardSync } from './BoardSync'
import { useAuth, useViewer } from './Auth'
import { request, type Agent, type Trigger } from './api'
import { chat, type ChatProvider } from './chat-api'
import { SubscriptionAgent, profileReady, type SubscriptionFields } from './SubscriptionAgent'
import { Select } from './Select'
import { chatProviderIcon, isSubscription, localProviders } from './providers'
import { AgentIcon, Shift, AvatarPicker } from './AgentIcon'
import { defaultAvatar, readAvatar, randomAvatar, saveAvatar } from './avatars'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import {
  ArrowUpRight,
  ChevronRight,
  CircleHelp,
  Factory as FactoryIcon,
  Hash,
  Layers,
  PenLine,
  Pencil,
  Plus,
  StickyNote,
  Trash2,
  Unplug,
  X,
} from 'lucide-react'
import { AgentRuns } from './AgentRuns'
import { AgentPanel } from './AgentPanel'
import { BoardTriggers } from './BoardTriggers'
import type { Board, Factory, Named } from './api'
import { Icon, Inspector, Submit } from './controls'
import { Modal } from './Modal'
import { SegmentedControl } from './SegmentedControl'
import { shortcut, useEditor, type Panel } from './editor'
import {
  agentKey,
  annotationKey,
  readLayout,
  boardKey,
  connected,
  editWire,
  peers,
  position,
  removeStation,
  uniqueId,
  type Annotation,
  type Wire,
} from './graph'
import { scheduleLabel, stationName } from './Stations'
import { BoardTasks, RunPanel, TaskPanel } from './Tasks'

const items = { board: Hash, factory: FactoryIcon, agent: Shift, workspace: Layers }
const newFactory = (id: string, name: string): Factory => ({ name, id, agents: [], layout: {} })

function NewAgentDialog({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  const { open, busy, notice, offline } = useEditor()
  const dialog = useRef<HTMLDialogElement>(null)
  const [initialNotice] = useState(notice)
  const error = offline || (notice !== initialNotice && notice?.error && notice.message)
  useLayoutEffect(() => {
    dialog.current?.querySelector('input')?.focus()
  }, [])
  return (
    <Modal
      dialogRef={dialog}
      className="new-agent-dialog"
      aria-labelledby="new-agent-title"
      onDismiss={() => {
        if (!busy) open()
      }}
    >
      <div className="inspector-head">
        {icon}
        <h2 id="new-agent-title">New agent</h2>
        <Icon label="Close new agent" disabled={busy} onClick={() => open()}>
          <X />
        </Icon>
      </div>
      <div className="panel-body">
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {children}
      </div>
    </Modal>
  )
}

function NamePanel({ panel }: { panel: Extract<Panel, { kind: 'create' | 'rename' }> }) {
  const {
    workspace,
    busy,
    graph,
    factory,
    change,
    navigate,
    open,
    nextPosition,
    snapshot,
    panTo,
    dirty,
    channels,
    openChannels,
  } = useEditor()
  const [base] = useState(snapshot.config)
  const Symbol = items[panel.item]
  const list = {
    workspace: base.workspaces,
    factory: workspace.factories,
    board: workspace.boards,
    agent: workspace.factories.flatMap((f) => f.agents),
  }[panel.item] as Named[]
  const initial = panel.kind === 'rename' ? list.find((item) => item.id === panel.id)?.name || '' : ''
  const [name, setName] = useState(panel.kind === 'create' ? (panel.name ?? '') : initial)
  const [newId, setNewId] = useState<string>()
  const scope = [factory.id, panel.kind, panel.item, panel.kind === 'rename' ? panel.id : null]
  useReloadDraft([...scope, 'name'], name, setName, initial)
  useReloadDraft([...scope, 'id'], newId ?? '', setNewId)
  const id = panel.kind === 'rename' ? panel.id : (newId ?? uniqueId(name, list, panel.item))
  const noun = channels && panel.item === 'board' ? 'channel' : panel.item
  const title = (panel.kind === 'create' ? 'New ' : 'Rename ') + noun
  const available = workspace.boards.filter((b) => !graph.nodes.has(boardKey(b.id)))
  const [initialAvatar] = useState(() =>
    panel.kind === 'create' && panel.item === 'agent' ? randomAvatar(factory) : defaultAvatar,
  )
  const [avatar, setAvatar] = useState(initialAvatar)
  const { user } = useAuth()
  const piConnected =
    user.owner &&
    snapshot.workspaceProviders?.some(
      (p) => p.workspace === workspace.id && p.provider === 'factory-pi' && p.connected,
    )
  const creatingAgent = panel.kind === 'create' && panel.item === 'agent'
  const [providers, setProviders] = useState<ChatProvider[]>([])
  const [provider, setProvider] = useState('mock')
  const [direct, setDirect] = useState<SubscriptionFields>({ repo: '', environment: '', model: 'default' })
  const pi = provider === 'factory-pi'
  const host = providers.find((p) => 'factory-' + p.id === provider)
  const ready = host && profileReady(host, direct)
  useEffect(() => {
    if (!creatingAgent || !user.owner) return
    let active = true
    chat(workspace.id, { operation: 'providers' })
      .then(({ providers }) => {
        if (active)
          setProviders(
            (providers ?? []).filter(
              (p) => isSubscription(p.id) && (p.profiles?.length || (p.available && p.models.length)),
            ),
          )
      })
      .catch(() => {
        if (active) setProblem('Could not check subscriptions. You can change providers after creation.')
      })
    return () => {
      active = false
    }
  }, [creatingAgent, user.owner, workspace.id])
  const [models, setModels] = useState<string[]>([])
  const [model, setModel] = useState('')
  const [output, setOutput] = useState('')
  const [problem, setProblem] = useState('')
  const project = host && !!direct.repo
  const channelsForOutput = workspace.boards.filter((b) => project || b.review)
  useEffect(() => {
    if (!pi || !piConnected) return
    const controller = new AbortController()
    setProblem('')
    setModels([])
    setModel('')
    request<ChatProvider>(
      { action: 'agent_connection', workspace: workspace.id, provider: 'pi', operation: 'status' },
      controller.signal,
    )
      .then((row) => {
        if (controller.signal.aborted) return
        if (!row.available || !row.connected) return setProblem(row.detail)
        setModels(row.models)
        if (row.models.length === 1) setModel(row.models[0])
      })
      .catch((e) => {
        if (!controller.signal.aborted) setProblem(e.message)
      })
    return () => controller.abort()
  }, [pi, piConnected, workspace.id])
  const edited =
    provider !== 'mock' ||
    avatar.icon !== initialAvatar.icon ||
    avatar.color !== initialAvatar.color ||
    name !== initial ||
    newId !== undefined
  useEffect(() => {
    dirty(edited)
    return () => dirty(false)
  }, [dirty, edited])
  async function submit(existing?: Board) {
    if (panel.item === 'workspace') return
    const placement = () => (panel.kind === 'create' && panel.at ? panel.at : nextPosition())
    const label = name.trim()
    const item = panel.item
    const ok = await change((f, ws) => {
      if (panel.kind === 'rename') {
        const target = panel.item === 'factory' ? f : ws.boards.find((b) => b.id === panel.id)
        if (target) target.name = label
      } else if (item === 'factory') {
        ws.factories.push(newFactory(id, label))
      } else if (item === 'board') {
        if (!existing) ws.boards.push({ name: label, id })
        if (!channels) position(f, boardKey(existing?.id || id), placement())
      } else {
        f.agents.push({
          id,
          name: label,
          watches: [],
          outputs: provider !== 'mock' && output ? [output] : [],
          provider,
          model: pi ? model : '',
          instructions: '{{input}}',
          enabled: provider === 'mock',
          environment: '',
          repo: '',
          ...(host ? direct : {}),
          triggers: [],
        })
        saveAvatar(f, id, avatar, { create: true })
        position(f, agentKey(id), placement())
      }
    }, base)
    if (!ok) return
    dirty(false)
    if (panel.kind === 'rename') open(panel.item === 'board' ? { kind: 'board', id } : undefined)
    else if (item === 'factory') navigate(workspace.id, id)
    else {
      const key = existing?.id || id
      if (channels && item === 'board') {
        openChannels(workspace.id, key)
        return
      }
      open({ kind: item, id: key })
      if (!panel.at) panTo(item + ':' + key)
    }
  }

  const form = (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      <section>
        <FormField label="Name">
          {(field) => (
            <input {...field} autoFocus required value={name} onChange={(e) => setName(e.target.value)} />
          )}
        </FormField>
        {panel.kind === 'create' && (
          <FormField label="ID" help="Use lowercase letters, numbers, underscores and hyphens.">
            {(field) => (
              <input
                {...field}
                required
                maxLength={96}
                pattern="[a-z0-9_\-]+"
                spellCheck={false}
                value={id}
                onChange={(e) => setNewId(e.target.value)}
              />
            )}
          </FormField>
        )}
        {creatingAgent && user.owner && !piConnected && !pi && !host && (
          <small>Connect more providers in workspace settings.</small>
        )}
        {creatingAgent && !pi && problem && <small role="alert">{problem}</small>}
        {creatingAgent && (!!providers.length || piConnected || pi) && (
          <>
            <label>
              Provider
              <Select
                label="Provider"
                value={provider}
                onChange={(value) => {
                  setOutput('')
                  setProvider(value)
                  setDirect({ repo: '', environment: '', model: 'default' })
                  setProblem('')
                }}
                options={[
                  { value: 'mock', label: 'Local template' },
                  ...[...providers.map((p) => p.id), ...(piConnected || pi ? ['pi'] : [])].map((id) => ({
                    value: 'factory-' + id,
                    label: localProviders['factory-' + id],
                    icon: <img alt="" width={18} height={18} src={chatProviderIcon(id)} />,
                  })),
                ]}
              />
            </label>
            {host && (
              <SubscriptionAgent
                host={host}
                agent={direct}
                update={(patch) => {
                  if (patch.repo === '' && !workspace.boards.find((b) => b.id === output)?.review)
                    setOutput('')
                  setDirect((old) => ({ ...old, ...patch }))
                }}
              />
            )}
            {pi && (
              <>
                <label>
                  Model
                  <Select
                    label="Model"
                    value={model}
                    onChange={setModel}
                    placeholder={models.length ? 'Select a model' : 'Checking Pi…'}
                    options={models.map((value) => ({ value, label: value }))}
                  />
                </label>
                {(!piConnected || problem) && (
                  <small role="alert">{!piConnected ? 'Reconnect Pi in Settings.' : problem}</small>
                )}
              </>
            )}
            {(pi || host) && (
              <>
                {channelsForOutput.length > 0 && (
                  <label>
                    {project ? 'Output channel' : 'Review channel'}
                    <Select
                      label={project ? 'Output channel' : 'Review channel'}
                      value={output}
                      onChange={setOutput}
                      options={[
                        { value: '', label: 'Connect later' },
                        ...channelsForOutput.map((b) => ({ value: b.id, label: b.name })),
                      ]}
                    />
                  </label>
                )}
                <small>
                  Add instructions {output || (host && direct.repo) ? '' : 'and connect a review channel '}
                  after creation. Enable the agent and authorize {pi ? 'Pi' : host?.name} when ready.
                </small>
              </>
            )}
          </>
        )}
        {creatingAgent && <AvatarPicker value={avatar} onChange={setAvatar} />}
        {!creatingAgent && (
          <Submit busy={busy} disabled={!name.trim() || name === initial}>
            {panel.kind === 'create' ? 'Create ' + noun : 'Save name'}
          </Submit>
        )}
      </section>
      {creatingAgent && (
        <footer>
          <button type="button" disabled={busy} onClick={() => open()}>
            Cancel
          </button>
          <Submit
            busy={busy}
            disabled={
              !name.trim() || (!!host && !ready) || (pi && (!piConnected || !models.includes(model)))
            }
          >
            Create agent
          </Submit>
        </footer>
      )}
    </form>
  )
  if (creatingAgent) return <NewAgentDialog icon={<AgentIcon {...avatar} />}>{form}</NewAgentDialog>

  return (
    <Inspector title={title} icon={<Symbol />} onClose={() => open()}>
      {form}
      {!channels && panel.kind === 'create' && panel.item === 'board' && available.length > 0 && (
        <section>
          <h3>Use a workspace board</h3>
          <p>Connect {factory.name} to a queue shared with other factories.</p>
          {available.map((board) => (
            <button key={board.id} className="resource" onClick={() => submit(board)}>
              <Hash />
              {board.name}
              <Plus />
            </button>
          ))}
        </section>
      )}
    </Inspector>
  )
}

function TriggerSummary({ triggers = [], selected }: { triggers?: Trigger[]; selected?: string }) {
  if (!triggers.length)
    return (
      <section>
        <p>No triggers configured.</p>
      </section>
    )
  return (
    <>
      {triggers.map((trigger) => (
        <section key={trigger.id}>
          <details open={selected === trigger.id || triggers.length === 1}>
            <summary>
              {trigger.id} · {trigger.enabled ? 'Enabled' : 'Paused'}
            </summary>
            <p>
              {trigger.kind === 'schedule'
                ? scheduleLabel(trigger.cron) + ' · ' + trigger.timezone
                : trigger.kind === 'slack'
                  ? 'Slack · ' + trigger.channel
                  : 'Webhook'}
            </p>
            {trigger.task && <pre>{trigger.task}</pre>}
          </details>
        </section>
      ))}
    </>
  )
}

function AgentSummary({ agent, trigger }: { agent: Agent; trigger?: string }) {
  const [runs, showRuns] = useState(false)
  const { factory, workspace, open } = useEditor()
  return (
    <Inspector
      title={agent.name}
      icon={<AgentIcon {...readAvatar(factory, agent.id)} />}
      onClose={() => open()}
    >
      <SegmentedControl
        className="tabs"
        label="Agent inspector views"
        selected={runs ? 'runs' : 'overview'}
        segments={[
          { id: 'overview', content: 'Overview', select: () => showRuns(false) },
          { id: 'runs', content: 'Runs', select: () => showRuns(true) },
        ]}
      />
      {runs ? (
        <AgentRuns agent={agent} />
      ) : (
        <>
          <section>
            <p>
              {agent.provider} · {agent.enabled ? 'Enabled' : 'Paused'}
            </p>
            {agent.instructions && (
              <div>
                <h3>Instructions</h3>
                <pre>{agent.instructions}</pre>
              </div>
            )}
          </section>
          {(['watches', 'outputs'] as const).map(
            (key) =>
              agent[key].length > 0 && (
                <section key={key}>
                  <h3>{key === 'watches' ? 'Watches' : 'Sends work to'}</h3>
                  {agent[key].map((id) => (
                    <button className="resource" key={id} onClick={() => open({ kind: 'board', id })}>
                      <Hash />
                      {workspace.boards.find((board) => board.id === id)?.name || id}
                      <ArrowUpRight />
                    </button>
                  ))}
                </section>
              ),
          )}
          {agent.triggers.length > 0 && (
            <>
              <section>
                <h3>Triggers</h3>
              </section>
              <TriggerSummary triggers={agent.triggers} selected={trigger} />
            </>
          )}
        </>
      )}
    </Inspector>
  )
}

function BoardPanel({
  board,
  trigger,
  sync,
  reviews,
}: {
  board: Board
  trigger?: string
  sync?: boolean
  reviews?: boolean
}) {
  const { user } = useAuth()
  const owner = user.owner
  const { workspace, factory, open, graph, change, nextPosition, switchFactory, panTo, channels } =
    useEditor()
  const viewer = useViewer(workspace.id)
  const key = boardKey(board.id)
  const visible = graph.nodes.has(key)
  const wired = connected(factory, board.id)
  const shared = peers(workspace, board.id, factory.id)
  async function toggle() {
    if (
      visible &&
      wired &&
      !window.confirm(
        'Disconnect all watches and outputs for ' +
          board.name +
          ' in ' +
          factory.name +
          ' and remove it from this canvas? The workspace board, tasks and other factories will remain.',
      )
    )
      return
    const ok = await change((f) => (visible ? removeStation(f, key) : position(f, key, nextPosition())))
    if (ok) {
      if (visible) open()
      else if (channels) switchFactory(factory.id)
      else panTo(key)
    }
  }
  return (
    <Inspector
      title={board.name}
      icon={<Hash />}
      onClose={() => open()}
      actions={
        !viewer && (
          <Icon label="Rename board" onClick={() => open({ kind: 'rename', item: 'board', id: board.id })}>
            <Pencil />
          </Icon>
        )
      }
    >
      <SegmentedControl
        className="tabs"
        label="Channel inspector views"
        selected={reviews ? 'reviews' : sync ? 'sync' : trigger !== undefined ? 'triggers' : 'tasks'}
        segments={[
          {
            id: 'tasks',
            content: 'Tasks',
            select: () => open({ kind: 'board', id: board.id }),
          },
          ...(owner || user.roles[workspace.id]
            ? [
                {
                  id: 'reviews',
                  content: 'Reviews',
                  select: () => open({ kind: 'board', id: board.id, reviews: true }),
                },
              ]
            : []),
          {
            id: 'triggers',
            content: (
              <>
                Triggers
                {!!board.triggers?.length && <span>{board.triggers.length}</span>}
              </>
            ),
            select: () => open({ kind: 'board', id: board.id, trigger: trigger ?? '' }),
          },
          ...(owner
            ? [
                {
                  id: 'sync',
                  content: 'Sync',
                  select: () => open({ kind: 'board', id: board.id, sync: true }),
                },
              ]
            : []),
        ]}
      />
      {reviews ? (
        <ChannelReviews board={board} />
      ) : sync && owner ? (
        <BoardSync board={board} />
      ) : trigger !== undefined ? (
        viewer ? (
          <TriggerSummary triggers={board.triggers} selected={trigger} />
        ) : (
          <BoardTriggers board={board} initial={trigger} />
        )
      ) : (
        <>
          {!viewer && !visible && factory.id && (
            <section>
              <button className="secondary" onClick={toggle}>
                <Plus />
                {channels ? 'Add to ' + factory.name : 'Add to canvas'}
              </button>
            </section>
          )}
          <BoardTasks board={board.id} />
          {shared.length > 0 && (
            <section>
              <h3>Shared with</h3>
              {shared.map((peer) => (
                <button
                  key={peer.id}
                  className="resource"
                  onClick={() => switchFactory(peer.id, { kind: 'board', id: board.id })}
                >
                  <FactoryIcon />
                  {peer.name}
                  <ArrowUpRight />
                </button>
              ))}
            </section>
          )}
          {!viewer && visible && (
            <section>
              <button className="danger subtle" onClick={toggle}>
                {wired ? (
                  <>
                    <Unplug /> Disconnect and remove from canvas
                  </>
                ) : (
                  <>
                    <Trash2 /> Remove from canvas
                  </>
                )}
              </button>
            </section>
          )}
        </>
      )}
    </Inspector>
  )
}

function AnnotationPanel({ panel }: { panel: Extract<Panel, { kind: 'annotation' }> }) {
  const { graph, snapshot, change, open, dirty, workspace, factory, busy } = useEditor()
  const viewer = useViewer(workspace.id)
  const [base] = useState(snapshot.config)
  const station = graph.nodes.get(annotationKey(panel.id ?? ''))
  const current = station?.type === 'annotation' ? station.annotation : undefined
  const initial = current && 'text' in current ? current.text : ''
  const [text, setText] = useState(initial)
  const type = current?.type || panel.type
  useReloadDraft(['annotation', factory.id, type, panel.id], text, setText, initial)
  useEffect(() => {
    dirty(text !== initial)
    return () => dirty(false)
  }, [text, initial, dirty])
  if (current?.type === 'image') return <ImagePanel item={current} />
  if (viewer)
    return (
      <Inspector
        title={type === 'pen' ? 'Drawing' : type === 'text' ? 'Text' : 'Sticky note'}
        icon={<StickyNote />}
        onClose={() => open()}
      >
        <section>{type === 'pen' ? <p>Freehand drawing on the canvas.</p> : <pre>{initial}</pre>}</section>
      </Inspector>
    )
  async function save(remove = false) {
    const ok = await change((f) => {
      if (current && remove) removeStation(f, annotationKey(current.id))
      else if (current) {
        const item = f.layout?.annotations?.find((a) => a && a.id === current.id)
        if (item && 'text' in item) item.text = text
      } else if (panel.type && panel.at) {
        const layout = (f.layout ??= {})
        const a: Annotation = { id: crypto.randomUUID(), type: panel.type, text, ...panel.at }
        ;(layout.annotations ??= []).push(a)
      }
    }, base)
    if (ok) {
      dirty(false)
      open()
    }
  }
  return (
    <Inspector
      icon={<StickyNote />}
      title={type === 'pen' ? 'Drawing' : type === 'text' ? 'Text' : 'Sticky note'}
      onClose={() => open()}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <section>
          {type !== 'pen' && (
            <>
              <textarea
                rows={6}
                aria-label="Annotation text"
                required
                autoFocus
                value={text}
                maxLength={2000}
                onChange={(e) => setText(e.target.value)}
                placeholder="Write on the canvas…"
              />
              <Submit busy={busy} disabled={!text.trim()}>
                Save {type}
              </Submit>
            </>
          )}
          {current && (
            <button type="button" className="danger subtle" onClick={() => save(true)}>
              <Trash2 />
              Delete
            </button>
          )}
        </section>
      </form>
    </Inspector>
  )
}

function WirePanel({ wire }: { wire: Wire }) {
  const { graph, change, open, workspace } = useEditor()
  const viewer = useViewer(workspace.id)
  const from = graph.nodes.get(wire.from),
    to = graph.nodes.get(wire.to)
  if (!from || !to) return null
  async function remove() {
    if (
      await change((f) => {
        const board = wire.from.startsWith('board:') ? wire.from : wire.to
        position(f, board, graph.locations[board])
        editWire(f, wire, false)
      })
    )
      open()
  }
  return (
    <Inspector title="Connection" icon={<PenLine />} onClose={() => open()}>
      <section>
        <h3>
          {stationName(from)} <ChevronRight /> {stationName(to)}
        </h3>
        <p>
          {from.type === 'agent'
            ? 'Each completed task creates a new task on this board.'
            : 'The agent can claim tasks from this board.'}
        </p>
        {!viewer && (
          <button className="danger subtle" onClick={remove}>
            <Unplug />
            Disconnect
          </button>
        )}
      </section>
    </Inspector>
  )
}

export function HelpPanel({ close }: { close: () => void }) {
  const { workspace } = useEditor()
  if (useViewer(workspace.id))
    return (
      <ConnectAgent close={close}>
        <section>
          <h3>Explore this workspace</h3>
          <p>
            You have read-only access. Select a board to browse its tasks or an agent to see its
            instructions and connections.
          </p>
          <p>
            Open Task history from Commands to search across factories. Follow Handoffs in a task to see
            where the work went next.
          </p>
          <p>Use {shortcut} K to search commands, F to fit the canvas, and Escape to close a panel.</p>
        </section>
      </ConnectAgent>
    )
  return (
    <ConnectAgent close={close}>
      <section className="help">
        <h3>Send a task through a factory</h3>
        <ol>
          <li>
            Open an input board and choose <b>New task</b>. Describe a request in your own words.
          </li>
          <li>
            The connected agent picks it up. A mock agent runs a local template. Enable reviews on the
            output channel to check the result before handoff.
          </li>
          <li>
            Review a draft and approve it, request changes, or reject it. Follow <b>Handoffs</b> to see what
            happened next.
          </li>
        </ol>
        <h3>Draw your own</h3>
        <p>
          Use Add image, drop a local JPG, PNG or WebP on the canvas, or paste a screenshot. Drag the corner
          to resize it. Select an image to edit its alt text. Images are saved in the project YAML, which
          has a 4 MiB limit.
        </p>
        <p>
          Add boards and agents from the toolbar. Drag a port from a board to an agent to watch it, or from
          an agent to a board to send work. You can also edit connections in the agent’s Boards tab.
        </p>
        <p>
          Share a board by adding it to a second factory in the same workspace. One eligible agent claims
          each task. Use separate output boards for parallel work.
        </p>
        <p>
          Open Triggers on a board or agent to configure a schedule, webhook or Slack event. A board trigger
          feeds a shared queue. An agent trigger starts that agent directly.
        </p>
        <p>
          Open Commands and type <b>Add board drafts</b>, <b>Add agent editor</b> or{' '}
          <b>New task Review changes</b> to start with the name filled in.
        </p>
        <h3>Keyboard shortcuts</h3>
        {[
          [shortcut + ' K', 'Commands'],
          ['V / H', 'Select / Pan'],
          ['B / A', 'Board / Agent'],
          ['N / T / P', 'Note / Text / Draw'],
          ['F', 'Fit canvas'],
          ['Enter', 'Inspect focused item'],
          ['Arrows', 'Move focused item'],
          [shortcut + ' Z', 'Undo'],
          [shortcut + ' ⇧ Z', 'Redo'],
          ['Esc', 'Close or cancel'],
        ].map(([key, label]) => (
          <div key={key} className="row apart">
            {label}
            <kbd>{key}</kbd>
          </div>
        ))}
      </section>
    </ConnectAgent>
  )
}

export function Panels({ panel }: { panel: Panel }) {
  const { factory, workspace, tasks, open } = useEditor()
  const viewer = useViewer(workspace.id)
  if (viewer && (panel.kind === 'run' || panel.kind === 'rename' || panel.kind === 'create')) return null
  switch (panel.kind) {
    case 'create':
    case 'rename':
      return <NamePanel panel={panel} />
    case 'metric': {
      const item = readLayout(factory).annotations.find((a) => a.id === panel.id)
      if (item?.type === 'metric')
        return <MetricEditor key={item.id} item={item} at={item} viewer={viewer} close={() => open()} />
      break
    }
    case 'annotation':
      return <AnnotationPanel panel={panel} />
    case 'wire':
      return <WirePanel wire={panel.wire} />
    case 'run':
      return <RunPanel panel={panel} />
    case 'help':
      return null
    case 'task': {
      const task = tasks.find((t) => t.id === panel.id)
      if (task) return <TaskPanel task={task} />
      break
    }
    case 'agent': {
      const agent = factory.agents.find((a) => a.id === panel.id)
      if (agent && viewer) return <AgentSummary agent={agent} trigger={panel.trigger} />
      if (agent) return <AgentPanel key={agent.id} agent={agent} trigger={panel.trigger} />
      break
    }
    case 'board': {
      const board = workspace.boards.find((b) => b.id === panel.id)
      if (board)
        return (
          <BoardPanel board={board} trigger={panel.trigger} sync={panel.sync} reviews={panel.reviews} />
        )
      break
    }
  }
  return (
    <Inspector title="Unavailable" icon={<CircleHelp />} onClose={() => open()}>
      <section>This item is no longer available.</section>
    </Inspector>
  )
}
