import { CanvasMetrics } from './CanvasMetrics'
import { usePageDraft } from './drafts'
import { isConnection } from './providers'
import { StrictMode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ReactFlowProvider, useReactFlow } from '@xyflow/react'
import { AlertCircle, CheckCircle2, LoaderCircle, X } from 'lucide-react'
import '@xyflow/react/dist/style.css'
import './style.css'
import type { Factory, Snapshot, Workspace } from './api'
import { FactoryCanvas } from './FactoryCanvas'
import { fit } from './Canvas'
import { Chat } from './Chat'
import type { Drafts } from './MessageComposer'
import { ChannelRoom } from './ChannelRoom'
import { ReviewProvider } from './Reviews'
import { EditorContext, type Editor, type Panel, type Selection, type Tool } from './editor'
import { selectionFromHash, selectionHash } from './location'
import { position, stations } from './graph'
import { Header, Palette, SectionRail, Sidebar } from './Nav'
import { Diagnostics } from './Diagnostics'
import { ActivityPage } from './Tasks'
import './reports.css'
import { MobileOverview } from './MobileOverview'
import { HelpPanel, Panels } from './Panels'
import { describe, useFactory } from './store'
import { WorkspacePage } from './WorkspacePage'
import { UpdateNotice } from './Updates'
import { Welcome } from './Welcome'
import { AuthGate, AccountMenu, useAuth, useViewer } from './Auth'
import { Icon } from './controls'

const empty: Factory = { id: '', name: '', layout: {}, agents: [] }
const unavailableWorkspace: Workspace = { id: '', name: 'Unavailable', boards: [], factories: [] }
const narrow = () => matchMedia('(max-width: 880px)').matches
const captions: Partial<Record<NonNullable<Selection['page']>, string>> = {
  chat: 'Chat',
  channels: 'Channels',
  activity: 'Activity',
  doctor: 'Doctor',
  settings: 'Settings',
  members: 'Settings',
  definition: 'Settings',
  t3: 'Settings',
  updates: 'Settings',
  codex: 'Settings',
  claude: 'Settings',
  cursor: 'Settings',
  orca: 'Settings',
  pi: 'Settings',
  hermes: 'Settings',
}
const shortcuts: Record<string, Tool> = {
  v: 'select',
  h: 'pan',
  b: 'board',
  a: 'agent',
  n: 'note',
  m: 'metric',
  t: 'text',
  p: 'pen',
  c: 'comment',
}

function Studio({ store, snapshot }: { store: ReturnType<typeof useFactory>; snapshot: Snapshot }) {
  const flow = useReactFlow()
  const { config } = snapshot
  const { user, firstRun } = useAuth()
  const [welcomeDraft, setWelcomeDraft] = useState('')
  const drafts = useMemo<Drafts>(() => new Map(), [user.id])
  const lastChannel = useRef(new Map<string, Selection>())
  const lastChat = useRef(new Map<string, string | undefined>())
  const lastCanvas = useRef(new Map<string, string>())
  const [selection, setSelection] = useState<Selection>(() =>
    firstRun && user.owner && !location.hash && config.workspaces.length
      ? { workspace: config.workspaces[0].id, page: 'welcome' }
      : selectionFromHash(location.hash, config, user.owner),
  )
  // Polling can deliver the merged workspace before the approval request returns.
  // Only follow a reviewed destination for the exact canvas that submitted it.
  const merging = useRef<{ source: Selection; target: string } | undefined>(undefined)
  const workspace = config.workspaces.find((w) => w.id === selection.workspace) ?? unavailableWorkspace
  const chatting = selection.page === 'chat'
  const channels = selection.page === 'channels'
  const report = selection.page === 'activity' || selection.page === 'doctor' ? selection.page : undefined
  const settings =
    selection.page === 'settings' ||
    selection.page === 'members' ||
    selection.page === 'definition' ||
    isConnection(selection.page) ||
    selection.page === 't3' ||
    selection.page === 'updates'
      ? selection.page
      : undefined
  const fullPage = report || settings
  const caption = selection.page && captions[selection.page]
  const selectedId =
    chatting || channels || fullPage ? lastCanvas.current.get(workspace.id) : selection.factory
  const factory =
    workspace.factories.find((f) => f.id === selectedId) ??
    (chatting || channels || fullPage ? workspace.factories[0] : undefined) ??
    empty
  const unavailable = !workspace.id || (selection.factory !== undefined && !factory.id)
  const viewer = useViewer(workspace.id)
  const [prefill, setPrefill] = useState('')
  const previousFocus = useRef<HTMLElement | SVGElement | null>(null)
  const paused = snapshot.paused.includes(workspace.id)
  const tasks = useMemo(
    () => snapshot.tasks.filter((t) => t.workspace === workspace.id).sort((a, b) => b.updated - a.updated),
    [snapshot.tasks, workspace],
  )
  const graph = useMemo(() => stations(workspace, factory), [workspace, factory])
  const [phone, setPhone] = useState(() => matchMedia('(max-width: 690px)').matches)
  const [tool, setTool] = useState<Tool>('select')
  const [panel, setPanel] = useState<Panel>()
  const [connecting, setConnecting] = useState(false)
  const [palette, setPalette] = useState(false)
  const [sidebar, setSidebar] = useState(() => !narrow())
  const canvasDraft = useRef(false)
  const canvasDirty = useCallback((value: boolean) => {
    canvasDraft.current = value
  }, [])
  const edits = useRef(false)
  usePageDraft(
    [user.id, workspace.id, 'panel', selectionHash(selection)],
    () => (edits.current && panel && panel.kind !== 'wire' ? JSON.stringify(panel) : ''),
    (text) => {
      if (viewer || unavailable) return
      const saved: Panel = JSON.parse(text)
      if (['run', 'task', 'agent', 'board', 'create', 'rename', 'annotation'].includes(saved.kind))
        setPanel(saved)
    },
  )

  const dirty = useCallback((changed: boolean) => {
    edits.current = changed
  }, [])
  const root = useRef<HTMLElement>(null)

  useEffect(() => {
    const rail = matchMedia('(max-width: 880px)')
    const phone = matchMedia('(max-width: 690px)')
    const update = () => {
      setSidebar(!rail.matches)
      setPhone(phone.matches)
    }
    rail.addEventListener('change', update)
    phone.addEventListener('change', update)
    return () => {
      rail.removeEventListener('change', update)
      phone.removeEventListener('change', update)
    }
  }, [])

  function canLeave(leaving = true) {
    if (leaving && canvasDraft.current && !window.confirm('Discard your unsent canvas message?'))
      return false
    if (
      edits.current &&
      !window.confirm(chatting ? 'Discard your unsent message?' : 'Discard unsaved edits?')
    )
      return false
    edits.current = false
    return true
  }
  // Restore focus as soon as the inspector unmounts. Waiting for an animation
  // frame could steal focus from the next node or connection a user selects.
  useLayoutEffect(() => {
    if (panel) return
    previousFocus.current?.focus({ preventScroll: true })
    previousFocus.current = null
  }, [panel])
  function display(next?: Panel) {
    if (
      !panel &&
      next &&
      (document.activeElement instanceof HTMLElement || document.activeElement instanceof SVGElement)
    )
      previousFocus.current = document.activeElement
    setPanel(next)
    if (next) setTool('select')
    if (narrow()) setSidebar(false)
  }
  function open(next?: Panel) {
    if (next?.kind === 'rename' && next.item === 'workspace') return context.openSettings()
    if (next?.kind === 'help') return setConnecting(true)
    if (next && JSON.stringify(next) === JSON.stringify(panel)) return
    if (
      report &&
      next &&
      (next.kind === 'board' ||
        next.kind === 'agent' ||
        (next.kind === 'create' && next.item !== 'workspace'))
    ) {
      navigate(workspace.id, factory.id, next)
      return
    }
    if (
      (chatting || settings) &&
      next &&
      !((next.kind === 'create' || next.kind === 'rename') && next.item === 'workspace')
    ) {
      navigate(workspace.id, factory.id, next)
      return
    }
    if (!canLeave(next?.kind === 'create' && next.item === 'workspace')) return
    if (next?.kind === 'create' && next.item === 'workspace') {
      const target: Selection = {
        workspace: workspace.id,
        factory: factory.id || undefined,
        page: 'new',
      }
      setPrefill(next.name ?? '')
      history.pushState(null, '', selectionHash(target))
      visit(target)
      return
    }
    display(next)
  }
  function visit(target: Selection, next?: Panel) {
    if (target.workspace !== workspace.id) store.clearHistory()
    setSelection(target)
    setPalette(false)
    setConnecting(false)
    setTool('select')
    display(next)
  }
  function selectChat(ws: string, thread?: string) {
    if (!user.owner) return
    if (chatting && workspace.id === ws && selection.thread === thread) {
      if (narrow()) setSidebar(false)
      return
    }
    if (!canLeave()) return
    const target: Selection = { workspace: ws, page: 'chat', thread }
    history.pushState(null, '', selectionHash(target))
    visit(target)
  }
  function navigate(ws: string, id?: string, next?: Panel) {
    if (!canLeave()) return
    const target = {
      workspace: ws,
      factory: id || config.workspaces.find((w) => w.id === ws)?.factories[0]?.id,
    }
    const hash = selectionHash(target)
    if (hash !== location.hash) history.pushState(null, '', hash)
    visit(target, next)
  }
  useLayoutEffect(() => {
    const pending = merging.current
    if (!pending) return
    if (pending.source !== selection) {
      merging.current = undefined
    } else if (unavailable && workspace.factories.some((f) => f.id === pending.target)) {
      merging.current = undefined
      setSelection({ workspace: workspace.id, factory: pending.target })
    }
  }, [selection, unavailable, workspace])
  useEffect(() => {
    // Pin default selections too, so reordering the YAML never redirects a reload.
    if (!unavailable) {
      const hash = selectionHash(selection)
      if (location.hash !== hash) history.replaceState(null, '', hash)
    } else {
      setPanel(undefined)
      setPalette(false)
      setConnecting(false)
    }
  }, [selection, unavailable])
  useEffect(() => {
    function changed() {
      if (!canLeave()) {
        history.replaceState(null, '', selectionHash(selection))
        return
      }
      visit(selectionFromHash(location.hash, config, user.owner))
    }
    window.addEventListener('hashchange', changed)
    return () => window.removeEventListener('hashchange', changed)
  })
  function panTo(id: string) {
    if (narrow()) return
    requestAnimationFrame(() => {
      const node = flow.getNode(id)
      if (node)
        void flow.setCenter(node.position.x, node.position.y, {
          zoom: Math.max(1, flow.getZoom()),
          duration: 240,
        })
    })
  }
  const change: Editor['change'] = async (apply, original) => {
    if (edits.current && !original) {
      store.notify('Save the open panel before editing the canvas.', true)
      return
    }
    const base = original ?? config
    if (base !== config) {
      store.notify('The factory has changed. Reopen the panel and try again.', true)
      return
    }
    const next = structuredClone(base)
    const ws = next.workspaces.find((w) => w.id === workspace.id)!
    const f = ws.factories.find((item) => item.id === factory.id) ?? structuredClone(empty)
    try {
      if (f.layout !== null && (typeof f.layout !== 'object' || Array.isArray(f.layout)))
        throw Error('Expected a layout object. Check your factory definition.')
      // Materialize auto positions before detaching an agent or wire.
      if (
        f.id &&
        (panel?.kind === 'board' ||
          panel?.kind === 'agent' ||
          panel?.kind === 'wire' ||
          (panel?.kind === 'create' && !channels && (panel.item === 'board' || panel.item === 'agent')))
      ) {
        for (const [key, p] of Object.entries(graph.locations)) {
          if (!key.startsWith('annotation:') && !f.layout?.positions?.[key]) position(f, key, p)
        }
      }
      apply(f, ws, next)
    } catch (error) {
      store.notify(describe(error), true)
      return
    }
    const saved = await store.save(next, 'edit', base)
    if (
      saved &&
      !original &&
      panel &&
      ['agent', 'annotation', 'create', 'wire', 'rename'].includes(panel.kind)
    )
      display()
    return saved
  }

  function nextPosition() {
    const canvas = root.current?.querySelector('.canvas')?.getBoundingClientRect()
    const center = canvas
      ? flow.screenToFlowPosition({
          x: canvas.x + canvas.width / 2,
          y: canvas.y + canvas.height / 2,
        })
      : { x: 0, y: 0 }
    const locations = Object.values(graph.locations)
    const free = (x: number, y: number) =>
      locations.every((p) => Math.abs(x - p.x) > 270 || Math.abs(y - p.y) > 240)
    if (free(center.x, center.y)) return center
    for (let step = 1; step <= locations.length + 1; step++) {
      for (const [dx, dy] of [
        [330, 0],
        [0, 250],
        [-330, 0],
        [0, -250],
      ]) {
        const x = center.x + dx * step,
          y = center.y + dy * step
        if (free(x, y)) return { x, y }
      }
    }
    return center
  }

  useEffect(() => {
    if (selection.page === 'channels') lastChannel.current.set(workspace.id, selection)
    if (selection.page === 'chat') lastChat.current.set(workspace.id, selection.thread)
    if (!selection.page && factory.id) lastCanvas.current.set(workspace.id, factory.id)
    document.title =
      (caption ? caption + ' · ' + workspace.name : factory.name || workspace.name) + ' · Factory'
    const canvas = root.current?.querySelector('.canvas')
    if (!canvas) return
    const observer = new ResizeObserver(() => {
      void flow.fitView(fit)
    })
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [workspace.id, workspace.name, factory.id, factory.name, flow, selection, caption])

  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (chatting && e.key === 'Escape' && narrow() && sidebar && !connecting && !e.defaultPrevented)
        setSidebar(false)
      if (channels && e.key === 'Escape' && !connecting && !palette && !e.defaultPrevented) {
        if (narrow() && sidebar) setSidebar(false)
        else if (panel) open()
        else if (selection.thread) context.openChannels(workspace.id, selection.channel)
        return
      }
      if (settings && e.key === 'Escape' && narrow() && sidebar && !e.defaultPrevented) setSidebar(false)
      if ((selection.page && !report) || unavailable || connecting || palette || e.defaultPrevented) return
      if (e.key === 'Escape') {
        if (narrow() && sidebar) setSidebar(false)
        else if (tool !== 'select') setTool('select')
        else open()
        return
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPalette(true)
        return
      }
      if (report) return
      if (
        e.target instanceof HTMLElement &&
        (e.target.matches('input,textarea,select') || e.target.isContentEditable)
      )
        return
      const key = e.key.toLowerCase()
      if (e.metaKey || e.ctrlKey) {
        if (!viewer && key === 'z' && !store.busy && !edits.current) {
          e.preventDefault()
          void context.history(e.shiftKey ? 'redo' : 'undo')
        }
        return
      }
      if (e.altKey || e.repeat) return
      if (key === '?') open({ kind: 'help' })
      if (!factory.id) return
      if (key === 'f') void flow.fitView({ ...fit, duration: 200 })
      if (shortcuts[key] && (!viewer || key === 'v' || key === 'h')) setTool(shortcuts[key])
    }
    const before = (e: BeforeUnloadEvent) => {
      if (edits.current || canvasDraft.current) {
        e.preventDefault()
        e.returnValue = true
      }
    }
    window.addEventListener('keydown', key)
    window.addEventListener('beforeunload', before)
    return () => {
      window.removeEventListener('keydown', key)
      window.removeEventListener('beforeunload', before)
    }
  })

  if (!config.workspaces.length)
    return (
      <div className="loading">
        <h1>No workspace access</h1>
        <p>Ask an administrator for a new invitation.</p>
        <AccountMenu />
      </div>
    )
  if (unavailable)
    return (
      <main className="loading recovery">
        <AccountMenu />
        <AlertCircle />
        <h1>{workspace.id ? 'Factory unavailable' : 'Workspace unavailable'}</h1>
        <p>The requested destination is missing from this definition. Choose where to continue.</p>
        {config.workspaces.map((ws) => (
          <button className="secondary" key={ws.id} onClick={() => navigate(ws.id)}>
            Open {ws.name} <span className="meta">{ws.id}</span>
          </button>
        ))}
      </main>
    )
  const context: Editor = {
    ...store,
    history(direction) {
      if (edits.current) {
        store.notify('Save the open panel before using history.', true)
        return
      }
      display()
      return store.history(direction)
    },
    snapshot,
    workspace,
    factory,
    tasks,
    graph,
    tool,
    setTool,
    panel,
    paused,
    open,
    caption,
    settings,
    openSettings: (page = 'settings', ws = workspace.id) => {
      if (settings === page && ws === workspace.id) {
        if (narrow()) setSidebar(false)
        return
      }
      if (!canLeave()) return
      const target = { workspace: ws, page }
      history.pushState(null, '', selectionHash(target))
      visit(target)
    },
    report,
    activityStatus: selection.status,
    openReport: (page, ws = workspace.id, status) => {
      if (!canLeave()) return
      const target = { workspace: ws, page, status }
      const hash = selectionHash(target)
      if (hash !== location.hash) history.pushState(null, '', hash)
      visit(target)
    },
    channels,
    currentChannel: channels ? (selection.channel ?? workspace.boards[0]?.id) : undefined,
    openChannels: (ws = workspace.id, channel, thread) => {
      if (!canLeave()) return
      const target: Selection =
        !channel && !channels && lastChannel.current.has(ws)
          ? lastChannel.current.get(ws)!
          : { workspace: ws, page: 'channels', channel, thread }
      if (selectionHash(target) !== location.hash) history.pushState(null, '', selectionHash(target))
      visit(target)
    },
    chatting,
    openChat: (ws = workspace.id) => selectChat(ws, lastChat.current.get(ws)),
    navigate,
    switchFactory: (id, next) =>
      report === 'activity' && next?.kind === 'task' ? open(next) : navigate(workspace.id, id, next),
    change,
    panTo,
    nextPosition,
    palette: () => setPalette(true),
    dirty,
  }
  const editorId = workspace.id + '/' + factory.id
  if (
    user.owner &&
    (selection.page === 'welcome' || selection.page === 'agents-setup' || selection.page === 'bring-work')
  )
    return (
      <EditorContext.Provider value={context}>
        <Welcome
          key={workspace.id}
          step={selection.page}
          go={(page, ws = workspace.id, draft = '') => {
            if (!canLeave()) return
            setWelcomeDraft(draft)
            const target = { workspace: ws, page }
            history.replaceState(null, '', selectionHash(target))
            visit(target)
          }}
        />
      </EditorContext.Provider>
    )
  if (selection.page === 'new' || selection.page === 'team')
    return (
      <EditorContext.Provider value={context}>
        <WorkspacePage
          key={editorId + selection.page}
          mode={selection.page}
          initialName={prefill}
          finish={(workspace, factory, team) => {
            if (!canLeave()) return
            const target: Selection = { workspace, factory, ...(team ? { page: 'team' as const } : {}) }
            history.replaceState(null, '', selectionHash(target))
            setPrefill('')
            visit(target)
          }}
        />
      </EditorContext.Provider>
    )
  return (
    <EditorContext.Provider value={context}>
      <ReviewProvider key={user.id + ':' + workspace.id}>
        <div className="studio">
          <Header toggle={() => setSidebar(!sidebar)} expanded={sidebar} />
          <main
            ref={root}
            className={panel && !(panel.kind === 'create' && panel.item === 'agent') ? 'inspecting' : ''}
          >
            {(!narrow() || sidebar) && <SectionRail expanded={sidebar} reveal={() => setSidebar(true)} />}
            {sidebar && !channels && (!fullPage || narrow()) && (
              <>
                <button className="scrim" aria-label="Close navigation" onClick={() => setSidebar(false)} />
                {!chatting && !fullPage && <Sidebar hide={() => setSidebar(false)} />}
              </>
            )}
            {settings ? (
              <div className="settings-page" inert={narrow() && sidebar}>
                <WorkspacePage
                  key={workspace.id + ':' + settings}
                  mode={settings}
                  initialName=""
                  finish={(ws, id) => navigate(ws, id)}
                />
              </div>
            ) : report ? (
              <>
                <div
                  key={workspace.id + report}
                  className="report-page"
                  inert={Boolean((phone && panel) || (narrow() && sidebar))}
                >
                  {report === 'doctor' ? <Diagnostics /> : <ActivityPage />}
                </div>
                {panel && <Panels key={editorId + JSON.stringify(panel)} panel={panel} />}
              </>
            ) : channels ? (
              <>
                <ChannelRoom
                  key={workspace.id}
                  drafts={drafts}
                  channel={selection.channel}
                  thread={selection.thread}
                  sidebar={sidebar}
                  hide={() => setSidebar(false)}
                  inert={Boolean((phone && panel) || (narrow() && sidebar))}
                />
                {panel && <Panels key={editorId + JSON.stringify(panel)} panel={panel} />}
              </>
            ) : chatting ? (
              <Chat
                initialDraft={welcomeDraft}
                onDraftLoaded={() => setWelcomeDraft('')}
                sidebar={sidebar}
                hide={() => setSidebar(false)}
                inert={narrow() && sidebar}
                thread={selection.thread}
                selectThread={(id) => selectChat(workspace.id, id)}
                openCanvas={(id) => navigate(workspace.id, id || factory.id)}
              />
            ) : (
              <CanvasMetrics>
                <FactoryCanvas
                  dirty={canvasDirty}
                  expand={(id) => selectChat(workspace.id, id)}
                  prepareMerge={(target) => {
                    merging.current = target ? { source: selection, target } : undefined
                  }}
                  key={editorId}
                  inert={Boolean((phone && panel) || (narrow() && sidebar))}
                />
                {phone && <MobileOverview inert={!!panel || sidebar} />}
                {panel && <Panels key={editorId + JSON.stringify(panel)} panel={panel} />}
              </CanvasMetrics>
            )}
          </main>
          {connecting && <HelpPanel close={() => setConnecting(false)} />}
          {palette && <Palette close={() => setPalette(false)} />}
          <UpdateNotice />
          {store.offline ? (
            <div role="alert" className="toast error">
              <AlertCircle />
              Connection interrupted. {store.offline}
              <button onClick={store.refresh}>Retry</button>
            </div>
          ) : (
            store.notice && (
              <div
                role={store.notice.error ? 'alert' : 'status'}
                className={'toast' + (store.notice.error ? ' error' : '')}
              >
                {store.notice.error ? <AlertCircle /> : <CheckCircle2 />}
                <span>{store.notice.message}</span>
                <Icon label="Dismiss" onClick={store.dismiss}>
                  <X />
                </Icon>
              </div>
            )
          )}
        </div>
      </ReviewProvider>
    </EditorContext.Provider>
  )
}

function App() {
  const store = useFactory()
  if (!store.snapshot)
    return (
      <div className="loading">
        {store.offline ? (
          <>
            <AlertCircle />
            <h1>Couldn’t load Factory</h1>
            <p>{store.offline}</p>
            <button className="primary" onClick={store.refresh}>
              Try again
            </button>
          </>
        ) : (
          <>
            <LoaderCircle className="spin" />
            Loading Factory
          </>
        )}
      </div>
    )
  return (
    <ReactFlowProvider>
      <Studio store={store} snapshot={store.snapshot} />
    </ReactFlowProvider>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AuthGate>
      <App />
    </AuthGate>
  </StrictMode>,
)

if (import.meta.env.PROD && window.isSecureContext && 'serviceWorker' in navigator) {
  void navigator.serviceWorker.register('/service-worker.js').catch((error) => {
    console.warn('Could not register the Factory service worker.', error)
  })
}
