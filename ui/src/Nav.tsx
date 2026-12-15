import { useEffect, useRef, useState } from 'react'
import {
  Activity,
  ArrowUpRight,
  Bot,
  Check,
  ChevronDown,
  CircleHelp,
  Factory,
  FileJson,
  Hash,
  Layers,
  PanelLeft,
  Pause,
  Pencil,
  Play,
  Plus,
  Search,
  StickyNote,
  Stethoscope,
  X,
  type LucideIcon,
} from 'lucide-react'
import { Icon } from './controls'
import { shortcut, useEditor } from './editor'
import { agentKey, boardKey } from './graph'
import { needsAttention, Robot, taskTitle } from './Stations'

function WorkspaceMenu() {
  const { snapshot, workspace, open, navigate } = useEditor()
  const [show, setShow] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!show) return
    function outside(e: PointerEvent) {
      if (e.target instanceof Node && !ref.current?.contains(e.target)) setShow(false)
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        setShow(false)
        ref.current?.querySelector('button')?.focus()
      }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [show])
  return (
    <div className="workspace" ref={ref}>
      <button
        aria-label={'Workspace ' + workspace.name}
        aria-expanded={show}
        onClick={() => setShow(!show)}
      >
        <span className="initial" aria-hidden="true" data-initial={workspace.name[0]?.toUpperCase()} />
        <span>{workspace.name}</span>
        <ChevronDown />
      </button>
      {show && (
        <div className="menu panel" onClick={() => setShow(false)}>
          <h2>Workspaces</h2>
          {snapshot.config.workspaces.map((ws) => (
            <button key={ws.id} onClick={() => navigate(ws.id)}>
              <Layers />
              <span>{ws.name}</span>
              {workspace.id === ws.id && <Check />}
            </button>
          ))}
          <hr />
          <button onClick={() => open({ kind: 'definition' })}>
            <FileJson /> Workspace definition
          </button>
          <button onClick={() => open({ kind: 'rename', item: 'workspace', id: workspace.id })}>
            <Pencil /> Rename workspace
          </button>
          <button onClick={() => open({ kind: 'create', item: 'workspace' })}>
            <Plus /> New workspace
          </button>
        </div>
      )}
    </div>
  )
}

export function Header({ toggle, expanded }: { toggle: () => void; expanded: boolean }) {
  const { workspace, factory, paused, offline, command, open, busy, palette, notify } = useEditor()
  const canRun = workspace.boards.length > 0 || workspace.factories.some((f) => f.agents.length)
  async function pause() {
    const result = await command(workspace.id, { action: paused ? 'resume' : 'pause' })
    if (result) notify(workspace.name + (paused ? ' resumed' : ' paused'))
  }
  return (
    <header>
      <h1 className="sr-only">{factory.name || workspace.name} · Zelto Factory</h1>
      <div className="brand">
        <svg viewBox="0 0 28 28" aria-hidden="true">
          <path
            fill="currentColor"
            d="M2 8 14 2l12 6-12 6zM2 14l4-2 8 4 8-4 4 2-12 6zM2 20l4-2 8 4 8-4 4 2-12 6z"
          />
        </svg>
        <span>Factory</span>
      </div>
      <Icon aria-expanded={expanded} label="Toggle sidebar" onClick={toggle}>
        <PanelLeft />
      </Icon>
      <WorkspaceMenu />
      {factory.id && (
        <>
          <span className="slash">/</span>
          <button
            className="factory-title"
            onClick={() => open({ kind: 'rename', item: 'factory', id: factory.id })}
            title="Rename factory"
          >
            <span>{factory.name}</span>
            <Pencil />
          </button>
        </>
      )}
      <div className="header-end">
        <Icon label="Commands" className="mobile-search" onClick={palette}>
          <Search />
        </Icon>
        <div className="pause">
          <span className={'lamp ' + (offline ? 'offline' : paused ? 'paused' : '')} />
          <span role="status">{offline ? 'Offline' : paused ? 'Paused' : 'Live'}</span>
          <Icon
            label={paused ? 'Resume workspace' : 'Pause workspace'}
            disabled={busy || !!offline}
            onClick={pause}
          >
            {paused ? <Play /> : <Pause />}
          </Icon>
        </div>
        <button className="primary" disabled={!!offline || !canRun} onClick={() => open({ kind: 'run' })}>
          <Plus /> New task
        </button>
      </div>
    </header>
  )
}

export function Sidebar({ hide }: { hide: () => void }) {
  const { workspace, factory, panel, open, graph, switchFactory, palette, tasks, panTo } = useEditor()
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
      <button
        className={'nav-item' + (panel?.kind === 'activity' ? ' current' : '')}
        onClick={() => open({ kind: 'activity' })}
      >
        <Activity />
        <span>Activity</span>
        {reviews.length > 0 && <b className="count">{reviews.length}</b>}
      </button>
      <button
        className={'nav-item' + (panel?.kind === 'doctor' ? ' current' : '')}
        onClick={() => open({ kind: 'doctor' })}
      >
        <Stethoscope />
        <span>Check workspace</span>
      </button>
      <div className="sidebar-scroll">
        <div className="group-title">
          <h2>Factories</h2>
          <Icon label="New factory" onClick={() => open({ kind: 'create', item: 'factory' })}>
            <Plus />
          </Icon>
        </div>
        {workspace.factories.map((f) => (
          <button
            key={f.id}
            className="nav-item"
            aria-current={f.id === factory.id ? 'page' : undefined}
            onClick={() => switchFactory(f.id)}
          >
            <Factory />
            <span>{f.name}</span>
          </button>
        ))}
        <div className="group-title">
          <h2>Workspace boards</h2>
          <Icon
            label="New board"
            disabled={!factory.id}
            onClick={() => open({ kind: 'create', item: 'board' })}
          >
            <Plus />
          </Icon>
        </div>
        {workspace.boards.map((b) => {
          const count = tasks.filter(
            (t) => t.board === b.id && !['completed', 'rejected'].includes(t.status),
          ).length
          const onCanvas = graph.nodes.has(boardKey(b.id))
          return (
            <button
              key={b.id}
              title={onCanvas ? b.name : 'Outside this canvas'}
              className={'nav-item' + (panel?.kind === 'board' && panel.id === b.id ? ' current' : '')}
              onClick={() => {
                open({ kind: 'board', id: b.id })
                if (onCanvas) panTo(boardKey(b.id))
              }}
            >
              <Hash />
              <span>{b.name}</span>
              {!!count && <b>{count}</b>}
              {!onCanvas && <ArrowUpRight className="off-canvas" />}
            </button>
          )
        })}
        {factory.id && (
          <>
            <div className="group-title">
              <h2>Agents</h2>
              <Icon label="New agent" onClick={() => open({ kind: 'create', item: 'agent' })}>
                <Plus />
              </Icon>
            </div>
            {factory.agents.map((a) => (
              <button
                className={'nav-item' + (panel?.kind === 'agent' && panel.id === a.id ? ' current' : '')}
                key={a.id}
                onClick={() => {
                  open({ kind: 'agent', id: a.id })
                  panTo(agentKey(a.id))
                }}
              >
                <Robot seed={a.id} />
                <span>{a.name}</span>
                {!a.enabled && <Pause />}
              </button>
            ))}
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
      <button className="nav-item help-link" onClick={() => open({ kind: 'help' })}>
        <CircleHelp />
        <span>Quick start</span>
        <kbd>?</kbd>
      </button>
    </nav>
  )
}

export function Palette({ close }: { close: () => void }) {
  const { workspace, factory, open, switchFactory, setTool } = useEditor()
  const dialog = useRef<HTMLDialogElement>(null)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  useEffect(() => {
    dialog.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
  }, [active, query])
  type Item = [string, LucideIcon, () => void]
  const items: Item[] = []
  if (workspace.boards.length || workspace.factories.some((f) => f.agents.length))
    items.push(['New task', Plus, () => open({ kind: 'run' })])
  if (factory.id)
    items.push(
      ['Add board', Hash, () => open({ kind: 'create', item: 'board' })],
      ['Add agent', Bot, () => open({ kind: 'create', item: 'agent' })],
      ['Place sticky note', StickyNote, () => setTool('note')],
      ['Draw on canvas', Pencil, () => setTool('pen')],
    )
  items.push(
    ['New factory', Factory, () => open({ kind: 'create', item: 'factory' })],
    ['New workspace', Layers, () => open({ kind: 'create', item: 'workspace' })],
    ['Workspace definition and schema', FileJson, () => open({ kind: 'definition' })],
    ['Check workspace', Stethoscope, () => open({ kind: 'doctor' })],
    ['Activity', Activity, () => open({ kind: 'activity' })],
    ['Quick start', CircleHelp, () => open({ kind: 'help' })],
  )
  for (const f of workspace.factories) {
    items.push(['Open ' + f.name, Factory, () => switchFactory(f.id)])
    for (const a of f.agents) {
      items.push(['Edit ' + a.name, Bot, () => switchFactory(f.id, { kind: 'agent', id: a.id })])
      items.push(['Run ' + a.name, Play, () => open({ kind: 'run', agent: a.id })])
    }
  }
  for (const b of workspace.boards)
    items.push(['Open ' + b.name, Hash, () => open({ kind: 'board', id: b.id })])
  const filtered = items.filter(([name]) => name.toLowerCase().includes(query.trim().toLowerCase()))
  const create = /^(?:new|add|create) (board|channel|agent|factory|workspace|task) (.+)$/i.exec(
    query.trim(),
  )
  if (create) {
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
        Bot,
        () => open({ kind: 'create', item: 'agent', name }),
      ])
    if (item === 'factory' || item === 'workspace')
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
    <dialog
      ref={dialog}
      className="palette"
      aria-label="Commands"
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <div>
        <div className="prompt">
          <Search />
          <input
            type="text"
            placeholder="Find a command or type “Add board drafts”"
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
    </dialog>
  )
}
