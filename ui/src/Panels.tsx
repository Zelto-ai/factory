import { useEffect, useState } from 'react'
import {
  ArrowUpRight,
  Bot,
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
} from 'lucide-react'
import { Diagnostics } from './Diagnostics'
import { DefinitionPanel } from './DefinitionPanel'
import { AgentPanel } from './AgentPanel'
import { BoardTriggers } from './BoardTriggers'
import { request, type Board, type Factory, type Named, type Template, type Workspace } from './api'
import { describe } from './store'
import { Icon, Inspector, Submit } from './controls'
import { shortcut, useEditor, type Panel } from './editor'
import {
  agentKey,
  annotationKey,
  boardKey,
  editWire,
  peers,
  position,
  removeStation,
  uniqueId,
  type Annotation,
  type Wire,
} from './graph'
import { stationName } from './Stations'
import { ActivityPanel, BoardTasks, RunPanel, TaskPanel } from './Tasks'

const items = { board: Hash, factory: FactoryIcon, agent: Bot, workspace: Layers }
const newFactory = (id: string, name: string): Factory => ({ name, id, agents: [], layout: {} })

function NamePanel({ panel }: { panel: Extract<Panel, { kind: 'create' | 'rename' }> }) {
  const { workspace, graph, factory, change, navigate, open, nextPosition, snapshot, panTo, dirty } =
    useEditor()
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
  const id = panel.kind === 'rename' ? panel.id : (newId ?? uniqueId(name, list, panel.item))
  const title = (panel.kind === 'create' ? 'New ' : 'Rename ') + panel.item
  const available = workspace.boards.filter((b) => !graph.nodes.has(boardKey(b.id)))
  const [template, setTemplate] = useState<Template | 'blank'>('blank')
  const [starter, setStarter] = useState<Workspace>()
  const [error, setError] = useState('')
  const edited = name !== initial || newId !== undefined || template !== 'blank'
  useEffect(() => {
    if (template === 'blank') return
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)])
    request<{ workspace: Workspace }>({ action: 'template', template }, signal)
      .then(({ workspace }) => {
        if (!controller.signal.aborted) setStarter(workspace)
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setError(describe(reason))
      })
    return () => controller.abort()
  }, [template])
  const unavailable = template !== 'blank' && !starter
  useEffect(() => {
    dirty(edited)
    return () => dirty(false)
  }, [dirty, edited])
  async function submit(existing?: Board) {
    if (unavailable) return
    const point = panel.kind === 'create' && panel.at ? panel.at : nextPosition()
    const label = name.trim()
    const item = panel.item
    const ok = await change((f, ws, config) => {
      if (panel.kind === 'rename') {
        const target =
          panel.item === 'workspace'
            ? ws
            : panel.item === 'factory'
              ? f
              : ws.boards.find((b) => b.id === panel.id)
        if (target) target.name = label
      } else if (item === 'workspace') {
        const source = starter ?? { boards: [], factories: [newFactory('main', 'Main')] }
        config.workspaces.push({ ...source, id, name: label })
      } else if (item === 'factory') {
        ws.factories.push(newFactory(id, label))
      } else if (item === 'board') {
        if (!existing) ws.boards.push({ name: label, id })
        position(f, boardKey(existing?.id || id), point)
      } else {
        f.agents.push({
          id,
          name: label,
          watches: [],
          outputs: [],
          provider: 'mock',
          model: '',
          instructions: '{{input}}',
          enabled: true,
          approval: false,
          environment: '',
          repo: '',
          triggers: [],
        })
        position(f, agentKey(id), point)
      }
    }, base)
    if (!ok) return
    dirty(false)
    if (panel.kind === 'rename') open(panel.item === 'board' ? { kind: 'board', id } : undefined)
    else if (item === 'workspace') navigate(id, starter?.factories[0]?.id ?? 'main')
    else if (item === 'factory') navigate(workspace.id, id)
    else {
      const key = existing?.id || id
      open({ kind: item, id: key })
      if (!panel.at) panTo(item + ':' + key)
    }
  }

  return (
    <Inspector title={title} icon={<Symbol />}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <section>
          <label>
            Name
            <input autoFocus required value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          {panel.kind === 'create' && (
            <label>
              ID
              <input
                required
                maxLength={96}
                pattern="[a-z0-9_\-]+"
                spellCheck={false}
                value={id}
                onChange={(e) => setNewId(e.target.value)}
              />
              <small>Use lowercase letters, numbers, underscores and hyphens.</small>
            </label>
          )}
          {panel.kind === 'create' && panel.item === 'workspace' && (
            <>
              <label>
                Start with
                <select
                  value={template}
                  onChange={(e) => {
                    setStarter(undefined)
                    setError('')
                    setTemplate(e.target.value as Template | 'blank')
                  }}
                >
                  <option value="blank">Blank</option>
                  <option value="content">Content</option>
                  <option value="support">Support</option>
                </select>
              </label>
              {error ? (
                <div role="alert" className="error">
                  {error}
                </div>
              ) : (
                <p role="status">
                  {template === 'blank'
                    ? 'One empty factory. Add your own boards and agents.'
                    : starter
                      ? starter.factories.map((f) => f.name).join(' → ')
                      : 'Loading starter…'}
                </p>
              )}
            </>
          )}
          <Submit disabled={!name.trim() || name === initial || unavailable}>
            {panel.kind === 'create' ? 'Create ' + panel.item : 'Save name'}
          </Submit>
        </section>
      </form>
      {panel.kind === 'create' && panel.item === 'board' && available.length > 0 && (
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

function BoardPanel({ board, trigger }: { board: Board; trigger?: string }) {
  const { workspace, factory, open, graph, change, nextPosition, switchFactory, panTo } = useEditor()
  const key = boardKey(board.id)
  const visible = graph.nodes.has(key)
  const shared = peers(workspace, board.id, factory.id)
  async function toggle() {
    if (
      visible &&
      !window.confirm(
        'Remove this board and its connections from ' +
          factory.name +
          '? The workspace board and tasks will remain.',
      )
    )
      return
    const ok = await change((f) => (visible ? removeStation(f, key) : position(f, key, nextPosition())))
    if (ok) {
      if (visible) open()
      else panTo(key)
    }
  }
  return (
    <Inspector
      title={board.name}
      icon={<Hash />}
      actions={
        <Icon label="Rename board" onClick={() => open({ kind: 'rename', item: 'board', id: board.id })}>
          <Pencil />
        </Icon>
      }
    >
      <div className="tabs">
        <button
          type="button"
          aria-pressed={trigger === undefined}
          onClick={() => open({ kind: 'board', id: board.id })}
        >
          Tasks
        </button>
        <button
          type="button"
          aria-pressed={trigger !== undefined}
          onClick={() => open({ kind: 'board', id: board.id, trigger: trigger ?? '' })}
        >
          Triggers
          {!!board.triggers?.length && <span>{board.triggers.length}</span>}
        </button>
      </div>
      {trigger !== undefined ? (
        <BoardTriggers board={board} initial={trigger} />
      ) : (
        <>
          {!visible && factory.id && (
            <section>
              <button className="secondary" onClick={toggle}>
                <Plus />
                Add to canvas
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
          {visible && (
            <section>
              <button className="danger subtle" onClick={toggle}>
                <Trash2 /> Remove from canvas
              </button>
            </section>
          )}
        </>
      )}
    </Inspector>
  )
}

function AnnotationPanel({ panel }: { panel: Extract<Panel, { kind: 'annotation' }> }) {
  const { graph, snapshot, change, open, dirty } = useEditor()
  const [base] = useState(snapshot.config)
  const station = graph.nodes.get(annotationKey(panel.id ?? ''))
  const current = station?.type === 'annotation' ? station.annotation : undefined
  const initial = current && current.type !== 'pen' ? current.text : ''
  const [text, setText] = useState(initial)
  const type = current?.type || panel.type
  useEffect(() => {
    dirty(text !== initial)
    return () => dirty(false)
  }, [text, initial, dirty])
  async function save(remove = false) {
    const ok = await change((f) => {
      if (current && remove) removeStation(f, annotationKey(current.id))
      else if (current) {
        const item = f.layout?.annotations?.find((a) => a && a.id === current.id)
        if (item && item.type !== 'pen') item.text = text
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
              <Submit disabled={!text.trim()}>Save {type}</Submit>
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
  const { graph, change, open } = useEditor()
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
    <Inspector title="Connection" icon={<PenLine />}>
      <section>
        <h3>
          {stationName(from)} <ChevronRight /> {stationName(to)}
        </h3>
        <p>
          {from.type === 'agent'
            ? 'Each completed task creates a new task on this board.'
            : 'The agent can claim tasks from this board.'}
        </p>
        <button className="danger subtle" onClick={remove}>
          <Unplug />
          Disconnect
        </button>
      </section>
    </Inspector>
  )
}

function HelpPanel() {
  return (
    <Inspector title="Quick start" icon={<CircleHelp />}>
      <section className="help">
        <h3>Send a task through a factory</h3>
        <ol>
          <li>
            Open an input board and choose <b>New task</b>. Describe a request in your own words.
          </li>
          <li>
            The connected agent picks it up. A mock agent runs a local template. A manual agent waits for
            your answer.
          </li>
          <li>
            Review a draft and approve it, request changes, or reject it. Follow <b>Handoffs</b> to see what
            happened next.
          </li>
        </ol>
        <h3>Draw your own</h3>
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
    </Inspector>
  )
}

export function Panels({ panel }: { panel: Panel }) {
  const { factory, workspace, tasks } = useEditor()
  switch (panel.kind) {
    case 'create':
    case 'rename':
      return <NamePanel panel={panel} />
    case 'annotation':
      return <AnnotationPanel panel={panel} />
    case 'activity':
      return <ActivityPanel />
    case 'doctor':
      return <Diagnostics />
    case 'definition':
      return <DefinitionPanel />
    case 'wire':
      return <WirePanel wire={panel.wire} />
    case 'run':
      return <RunPanel panel={panel} />
    case 'help':
      return <HelpPanel />
    case 'task': {
      const task = tasks.find((t) => t.id === panel.id)
      if (task) return <TaskPanel task={task} />
      break
    }
    case 'agent': {
      const agent = factory.agents.find((a) => a.id === panel.id)
      if (agent) return <AgentPanel agent={agent} trigger={panel.trigger} />
      break
    }
    case 'board': {
      const board = workspace.boards.find((b) => b.id === panel.id)
      if (board) return <BoardPanel board={board} trigger={panel.trigger} />
      break
    }
  }
  return (
    <Inspector title="Unavailable" icon={<CircleHelp />}>
      <section>This item is no longer available.</section>
    </Inspector>
  )
}
