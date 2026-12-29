import { useReloadDraft } from './drafts'
import { usePlacement } from './placement'
import { readAvatar } from './avatars'
import { AgentIcon, Shift } from './AgentIcon'
import { ChannelsLink } from './Channels'
import { useEffect, useRef, useState } from 'react'
import {
  Activity,
  ArrowUpRight,
  LocateFixed,
  Minus,
  Check,
  ChevronDown,
  PlugZap,
  Factory,
  FileJson,
  Hash,
  Layers,
  MessageSquare,
  Workflow,
  PanelLeft,
  Pause,
  Pencil,
  Play,
  Plus,
  Search,
  Settings,
  StickyNote,
  Stethoscope,
  X,
} from 'lucide-react'
import { AccountMenu, useAuth, useViewer } from './Auth'
import { Icon } from './controls'
import { Modal } from './Modal'
import { Popover, usePopover, usePopoverPosition } from './Popover'
import { WorkspaceLogo } from './WorkspaceLogo'
import { shortcut, useEditor } from './editor'
import { agentKey, boardKey, connected } from './graph'
import { isActiveTask, needsAttention, taskTitle } from './task-presentation'

function WorkspaceMenu() {
  const {
    snapshot,
    workspace,
    open,
    navigate,
    chatting,
    openChat,
    channels,
    openChannels,
    report,
    openReport,
    settings,
    openSettings,
  } = useEditor()
  const { user } = useAuth()
  const popover = usePopover<HTMLDivElement>()
  usePopoverPosition(popover, { width: 254, maxHeight: 480, items: snapshot.config.workspaces.length })
  return (
    <div className="workspace">
      <button {...popover.triggerProps} aria-label={'Workspace ' + workspace.name}>
        <WorkspaceLogo workspace={workspace} />
        <span>{workspace.name}</span>
        <ChevronDown />
      </button>
      <Popover state={popover} className="menu panel" onClick={() => popover.dismiss(false)}>
        <h2>Workspaces</h2>
        {snapshot.config.workspaces.map((ws) => (
          <button
            key={ws.id}
            onClick={() =>
              settings && (settings === 'definition' || user.owner || user.roles[ws.id] === 'admin')
                ? openSettings(settings, ws.id)
                : report
                  ? openReport(report, ws.id)
                  : channels
                    ? openChannels(ws.id)
                    : chatting
                      ? openChat(ws.id)
                      : navigate(ws.id)
            }
          >
            <WorkspaceLogo workspace={ws} />
            <span>{ws.name}</span>
            {workspace.id === ws.id && <Check />}
          </button>
        ))}
        {user.owner && (
          <>
            <hr />
            <button onClick={() => open({ kind: 'create', item: 'workspace' })}>
              <Plus /> New workspace
            </button>
          </>
        )}
      </Popover>
    </div>
  )
}

function FactoryTitle() {
  const { factory, change, busy, notify } = useEditor()
  const [draft, edit] = useState<string>()
  const original = useRef(factory.name)
  const saving = useRef(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const editing = draft !== undefined
  useReloadDraft(['factory-title', factory.id], draft ?? factory.name, edit, factory.name)
  useEffect(() => {
    if (editing) input.current?.select()
  }, [editing])

  function finish(restoreFocus: boolean) {
    edit(undefined)
    if (restoreFocus) requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }))
  }

  async function save(restoreFocus: boolean) {
    if (saving.current) return
    const name = draft?.trim()
    if (!name || name === original.current || name === factory.name) return finish(restoreFocus)
    if (factory.name !== original.current) {
      notify('The factory was renamed elsewhere. Press Escape to see the latest name.', true)
      return
    }
    saving.current = true
    const ok = await change((f) => {
      f.name = name
    })
    saving.current = false
    if (ok) finish(restoreFocus)
  }

  if (!editing)
    return (
      <button
        ref={trigger}
        className="factory-title"
        title="Rename factory"
        disabled={busy}
        onClick={() => {
          original.current = factory.name
          edit(factory.name)
        }}
      >
        <span>{factory.name}</span>
        <Pencil />
      </button>
    )
  return (
    <input
      ref={input}
      className="factory-title-input"
      aria-label="Factory name"
      value={draft}
      readOnly={busy}
      autoComplete="off"
      spellCheck={false}
      onChange={(e) => edit(e.target.value)}
      onBlur={() => void save(false)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return
        if (e.key !== 'Escape' && e.key !== 'Enter') return
        e.preventDefault()
        e.stopPropagation()
        if (saving.current) return
        if (e.key === 'Escape') finish(true)
        else void save(true)
      }}
    />
  )
}

export function Header({
  toggle,
  expanded,
  chatActions,
}: {
  toggle: () => void
  expanded: boolean
  chatActions: (slot: HTMLElement | null) => void
}) {
  const {
    workspace,
    factory,
    paused,
    offline,
    command,
    open,
    busy,
    palette,
    notify,
    chatting,
    caption,
    report,
    settings,
    currentChannel,
    navigate,
  } = useEditor()
  const viewer = useViewer(workspace.id)
  const { user } = useAuth()
  const canPause = user.owner || user.roles[workspace.id] === 'admin'
  const canRun = workspace.boards.length > 0 || workspace.factories.some((f) => f.agents.length)
  async function pause() {
    const result = await command(workspace.id, { action: paused ? 'resume' : 'pause' })
    if (result) notify(workspace.name + (paused ? ' resumed' : ' paused'))
  }
  return (
    <header>
      <h1 className="sr-only">
        {caption ? caption + ' · ' + workspace.name : factory.name || workspace.name} · Factory
      </h1>
      <div className="brand">
        <picture>
          <source media="(max-width: 880px)" srcSet="/assets/mark-dark.svg" />
          <img src="/assets/factory-dark.svg" alt="Factory" />
        </picture>
        <span className="beta-label">beta</span>
      </div>
      <Icon
        className={report || settings ? 'report-toggle' : undefined}
        aria-expanded={expanded}
        label="Toggle sidebar"
        onClick={toggle}
      >
        <PanelLeft />
      </Icon>
      <WorkspaceMenu />
      {caption ? (
        <span className="chat-caption">
          <span className="slash">/</span>
          <span>{caption}</span>
        </span>
      ) : (
        factory.id && (
          <>
            <span className="slash">/</span>
            {viewer ? (
              <span className="factory-title">
                <span>{factory.name}</span>
              </span>
            ) : (
              <FactoryTitle key={JSON.stringify([workspace.id, factory.id])} />
            )}
          </>
        )
      )}
      <div className="header-end">
        {chatting && <div ref={chatActions} className="chat-actions" />}
        {chatting || settings ? (
          <button
            className="secondary canvas-link"
            aria-label="Canvas"
            onClick={() => navigate(workspace.id, factory.id)}
          >
            <Workflow /> <span>Canvas</span>
          </button>
        ) : (
          <>
            <Icon label="Commands" className={report ? 'report-search' : 'mobile-search'} onClick={palette}>
              <Search />
            </Icon>
            <div className="pause">
              <span className={'lamp ' + (offline ? 'offline' : paused ? 'paused' : '')} />
              <span role="status">{offline ? 'Offline' : paused ? 'Paused' : 'Live'}</span>
              {canPause && (
                <Icon
                  label={paused ? 'Resume workspace' : 'Pause workspace'}
                  disabled={busy || !!offline}
                  onClick={pause}
                >
                  {paused ? <Play /> : <Pause />}
                </Icon>
              )}
            </div>
            {viewer ? (
              <span className="viewer-badge">Read only</span>
            ) : (
              <button
                className="primary"
                aria-label="New task"
                disabled={!!offline || !canRun}
                onClick={() =>
                  open({ kind: 'run', board: workspace.boards.find((b) => b.id === currentChannel)?.id })
                }
              >
                <Plus /> <span>New task</span>
              </button>
            )}
          </>
        )}
        <AccountMenu />
      </div>
    </header>
  )
}

export function SectionRail({ expanded, reveal }: { expanded: boolean; reveal: () => void }) {
  const {
    workspace,
    factory,
    chatting,
    channels,
    openChat,
    navigate,
    report,
    openReport,
    settings,
    openSettings,
  } = useEditor()
  const { user } = useAuth()
  return (
    <nav
      className="section-rail"
      aria-label="Sections"
      onClickCapture={() => {
        if (!expanded) reveal()
      }}
    >
      {user.owner && (
        <button aria-current={chatting ? 'page' : undefined} onClick={() => openChat()}>
          <MessageSquare />
          <span>Chat</span>
        </button>
      )}
      <button
        aria-current={!chatting && !channels && !report && !settings ? 'page' : undefined}
        onClick={() => navigate(workspace.id, factory.id)}
      >
        <Workflow />
        <span>Factories</span>
      </button>
      <ChannelsLink />
      <button
        aria-current={report === 'activity' ? 'page' : undefined}
        onClick={() => openReport('activity')}
      >
        <Activity />
        <span>Activity</span>
      </button>
      <button
        className="rail-check"
        title="Check workspace"
        aria-current={report === 'doctor' ? 'page' : undefined}
        onClick={() => openReport('doctor')}
      >
        <Stethoscope />
        <span>Doctor</span>
      </button>
      {(user.owner || user.roles[workspace.id] === 'admin') && (
        <button aria-current={settings ? 'page' : undefined} onClick={() => openSettings()}>
          <Settings />
          <span>Settings</span>
        </button>
      )}
    </nav>
  )
}

export function Sidebar({ hide }: { hide: () => void }) {
  const {
    workspace,
    factory,
    panel,
    open,
    graph,
    switchFactory,
    palette,
    tasks,
    panTo,
    busy,
    offline,
    chatting,
    channels,
  } = useEditor()
  const viewer = useViewer(workspace.id)
  const { source, place, remove } = usePlacement()
  const canvas = !chatting && !channels && !!factory.id
  const draggable = canvas && !viewer && !busy && !offline
  function placeButton(item: { kind: 'board' | 'agent'; id: string; label: string }, visible: boolean) {
    if (!canvas || (!visible && viewer)) return null
    return (
      <Icon
        className={visible ? 'locate-station' : 'add-station'}
        label={(visible ? 'Focus ' : 'Add ') + item.label + (visible ? ' on canvas' : ' to canvas')}
        disabled={!visible && !draggable}
        onClick={() => void place(item)}
      >
        {visible ? <LocateFixed /> : <Plus />}
      </Icon>
    )
  }
  const reviews = tasks.filter(needsAttention)
  return (
    <nav className="sidebar" aria-label="Workspace">
      <div className="top-links">
        <button onClick={palette} className="search" aria-keyshortcuts="Control+K Meta+K">
          <Search />
          Commands<kbd>{shortcut} K</kbd>
        </button>
        <Icon label="Hide sidebar" onClick={hide}>
          <X />
        </Icon>
      </div>
      <div className="sidebar-scroll">
        <div className="group-title">
          <h2>Factories</h2>
          {!viewer && (
            <Icon label="New factory" onClick={() => open({ kind: 'create', item: 'factory' })}>
              <Plus />
            </Icon>
          )}
        </div>
        {workspace.factories.map((f) => (
          <button
            key={f.id}
            className="nav-item"
            aria-current={!chatting && !channels && f.id === factory.id ? 'page' : undefined}
            onClick={() => switchFactory(f.id)}
          >
            <Factory />
            <span>{f.name}</span>
          </button>
        ))}
        {canvas && !viewer && (
          <>
            <button className="nav-item" onClick={() => open({ kind: 'template' })}>
              <Layers />
              <span>Save as template</span>
            </button>
            {workspace.templates
              ?.filter((t) => t.source.id === factory.id)
              .map((t) => (
                <button
                  className="nav-item"
                  key={t.id}
                  onClick={() => open({ kind: 'template', update: t.id })}
                >
                  <Workflow />
                  <span>Update template · {t.name}</span>
                </button>
              ))}
          </>
        )}
        <div className="group-title">
          <h2>Workspace boards</h2>
          {!viewer && (
            <Icon
              {...source({ kind: 'board', label: 'board' }, draggable)}
              label="New board"
              title={draggable ? 'New board · drag to place' : 'New board'}
              disabled={!factory.id}
              onClick={() => open({ kind: 'create', item: 'board' })}
            >
              <Plus />
            </Icon>
          )}
        </div>
        {!workspace.boards.length && (
          <p className="library-empty">
            {viewer
              ? 'No boards yet.'
              : factory.id
                ? 'Use + to create your first board.'
                : 'Create a factory to start adding boards.'}
          </p>
        )}
        {workspace.boards.map((b) => {
          const count = tasks.filter((t) => t.board === b.id && isActiveTask(t, workspace)).length
          const onCanvas = graph.nodes.has(boardKey(b.id))
          const item = { kind: 'board' as const, id: b.id, label: b.name }
          return (
            <div key={b.id} className="library-row">
              <button
                {...source(item, draggable)}
                title={
                  draggable ? b.name + (onCanvas ? ' · drag to move' : ' · drag to add to canvas') : b.name
                }
                className={'nav-item' + (panel?.kind === 'board' && panel.id === b.id ? ' current' : '')}
                onClick={() => {
                  open({ kind: 'board', id: b.id })
                  if (onCanvas) panTo(boardKey(b.id))
                }}
              >
                <Hash />
                <span>{b.name}</span>
                {!!count && <b>{count}</b>}
                {!onCanvas && (!canvas || viewer) && <ArrowUpRight className="off-canvas" />}
              </button>
              {canvas && onCanvas && !viewer && !connected(factory, b.id) && (
                <Icon
                  className="remove-station"
                  label={'Remove ' + b.name + ' from canvas'}
                  title={'Remove ' + b.name + ' from this canvas only'}
                  disabled={!draggable}
                  onClick={() => void remove(b.id, b.name)}
                >
                  <Minus />
                </Icon>
              )}
              {placeButton(item, onCanvas)}
            </div>
          )
        })}
        {!chatting && factory.id && (
          <>
            <div className="group-title">
              <h2>Agents</h2>
              {!viewer && (
                <Icon
                  {...source({ kind: 'agent', label: 'agent' }, draggable)}
                  label="New agent"
                  title={draggable ? 'New agent · drag to place' : 'New agent'}
                  onClick={() => open({ kind: 'create', item: 'agent' })}
                >
                  <Plus />
                </Icon>
              )}
            </div>
            {!factory.agents.length && (
              <p className="library-empty">
                {viewer ? 'No agents yet.' : 'Use + to create an agent for this factory.'}
              </p>
            )}
            {factory.agents.map((a) => {
              const item = { kind: 'agent' as const, id: a.id, label: a.name }
              return (
                <div key={a.id} className="library-row">
                  <button
                    {...source(item, draggable)}
                    title={a.name + (draggable ? ' · drag to move' : '')}
                    className={
                      'nav-item' + (panel?.kind === 'agent' && panel.id === a.id ? ' current' : '')
                    }
                    onClick={() => {
                      open({ kind: 'agent', id: a.id })
                      panTo(agentKey(a.id))
                    }}
                  >
                    <AgentIcon {...readAvatar(factory, a.id)} />
                    <span>{a.name}</span>
                    {!a.enabled && <Pause />}
                  </button>
                  {placeButton(item, true)}
                </div>
              )
            })}
          </>
        )}
        {reviews.length > 0 && (
          <>
            <div className="group-title">
              <h2>Needs attention</h2>
            </div>
            {reviews.slice(0, 4).map((t) => (
              <button key={t.id} className="nav-item" onClick={() => open({ kind: 'task', id: t.id })}>
                <span className={'status ' + t.status} />
                <span>{taskTitle(t)}</span>
              </button>
            ))}
          </>
        )}
      </div>
      <ConnectLink />
    </nav>
  )
}

export function ConnectLink() {
  const { open } = useEditor()
  return (
    <button
      aria-label="Connect your agent"
      title="Connect your agent (?)"
      className="nav-item help-link"
      onClick={() => open({ kind: 'help' })}
    >
      <div className="client-logos" aria-hidden="true">
        {['codex', 'claude', 't3'].map((id) => (
          <img key={id} alt="" src={`/assets/client-${id}.png`} />
        ))}
      </div>
      <span>Connect your agent</span>
    </button>
  )
}

export function Palette({ close }: { close: () => void }) {
  const { workspace, factory, open, switchFactory, setTool, openChat, report, openReport, openSettings } =
    useEditor()
  const { user } = useAuth()
  const viewer = useViewer(workspace.id)
  const dialog = useRef<HTMLDialogElement>(null)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  useEffect(() => {
    dialog.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
  }, [active, query])
  type Item = [string, React.ComponentType, () => void]
  const items: Item[] = []
  if (!viewer && (workspace.boards.length || workspace.factories.some((f) => f.agents.length)))
    items.push(['New task', Plus, () => open({ kind: 'run' })])
  if (!viewer && factory.id)
    items.push(
      ['Add board', Hash, () => open({ kind: 'create', item: 'board' })],
      ['Add agent', Shift, () => open({ kind: 'create', item: 'agent' })],
    )
  if (!viewer && factory.id && !report)
    items.push(
      ['Place sticky note', StickyNote, () => setTool('note')],
      ['Draw on canvas', Pencil, () => setTool('pen')],
    )
  if (!viewer) items.push(['New factory', Factory, () => open({ kind: 'create', item: 'factory' })])
  if (user.owner)
    items.push(
      ['Chat', MessageSquare, () => openChat()],
      ['New workspace', Layers, () => open({ kind: 'create', item: 'workspace' })],
    )
  if (user.owner || user.roles[workspace.id] === 'admin')
    items.push([
      'Workspace settings',
      Settings,
      () => open({ kind: 'rename', item: 'workspace', id: workspace.id }),
    ])
  items.push(
    [
      viewer ? 'Workspace definition' : 'Workspace definition and schema',
      FileJson,
      () => openSettings('definition'),
    ],
    ['Doctor · Check workspace', Stethoscope, () => openReport('doctor')],
    ['Activity · Task history', Activity, () => openReport('activity')],
    ['Connect your agent', PlugZap, () => open({ kind: 'help' })],
  )
  for (const f of workspace.factories) {
    items.push(['Open ' + f.name, Factory, () => switchFactory(f.id)])
    for (const a of f.agents) {
      items.push([
        (viewer ? 'View ' : 'Edit ') + a.name,
        () => <AgentIcon {...readAvatar(f, a.id)} />,
        () => switchFactory(f.id, { kind: 'agent', id: a.id }),
      ])
      if (!viewer) items.push(['Run ' + a.name, Play, () => open({ kind: 'run', agent: a.id })])
    }
  }
  for (const b of workspace.boards)
    items.push(['Open ' + b.name, Hash, () => open({ kind: 'board', id: b.id })])
  const filtered = items.filter(([name]) => name.toLowerCase().includes(query.trim().toLowerCase()))
  const create = /^(?:new|add|create) (board|channel|agent|factory|workspace|task) (.+)$/i.exec(
    query.trim(),
  )
  if (create && !viewer) {
    const item = create[1].toLowerCase()
    const name = create[2].trim()
    if ((item === 'board' || item === 'channel') && factory.id)
      filtered.unshift([
        'Add board “' + name + '”',
        Hash,
        () => open({ kind: 'create', item: 'board', name }),
      ])
    if (item === 'agent' && factory.id)
      filtered.unshift([
        'Add agent “' + name + '”',
        Shift,
        () => open({ kind: 'create', item: 'agent', name }),
      ])
    if (item === 'factory' || (item === 'workspace' && user.owner))
      filtered.unshift([
        'New ' + item + ' “' + name + '”',
        Layers,
        () => open({ kind: 'create', item, name }),
      ])
    if (item === 'task' && (workspace.boards.length || workspace.factories.some((f) => f.agents.length)))
      filtered.unshift(['New task “' + name + '”', Plus, () => open({ kind: 'run', input: name })])
  }
  function choose(i: number) {
    if (!filtered[i]) return
    close()
    filtered[i][2]()
  }
  return (
    <Modal dialogRef={dialog} className="palette" aria-label="Commands" onDismiss={close} dismissOnBackdrop>
      <div>
        <div className="prompt">
          <Search />
          <input
            type="text"
            placeholder={
              viewer ? 'Find a board, agent or factory' : 'Find a command or type “Add board drafts”'
            }
            autoFocus
            role="combobox"
            aria-label="Search commands"
            aria-expanded="true"
            aria-controls="matches"
            aria-activedescendant={filtered.length ? 'match-' + active : undefined}
            value={query}
            onChange={(e) => {
              setActive(0)
              setQuery(e.target.value)
            }}
            onKeyDown={(e) => {
              if (!filtered.length) return
              if (e.key === 'Enter') {
                e.preventDefault()
                choose(active)
              }
              if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
                e.preventDefault()
                setActive((active + (e.key === 'ArrowDown' ? 1 : -1) + filtered.length) % filtered.length)
              }
            }}
          />
          <Icon label="Close commands" onClick={close}>
            <X />
          </Icon>
        </div>
        <div role="listbox" id="matches" aria-label="Results">
          {filtered.map(([label, Symbol], i) => (
            <button
              role="option"
              key={i}
              id={'match-' + i}
              aria-selected={active === i}
              onMouseMove={() => setActive(i)}
              tabIndex={-1}
              onClick={() => choose(i)}
            >
              <Symbol />
              {label}
            </button>
          ))}
          {!filtered.length && <p>No matches</p>}
        </div>
      </div>
    </Modal>
  )
}
