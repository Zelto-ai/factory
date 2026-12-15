import { StrictMode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ReactFlowProvider, useReactFlow } from '@xyflow/react'
import { AlertCircle, CheckCircle2, LoaderCircle, X } from 'lucide-react'
import '@xyflow/react/dist/style.css'
import './style.css'
import type { Factory, Snapshot } from './api'
import { Canvas, fit } from './Canvas'
import { EditorContext, type Editor, type Panel, type Selection, type Tool } from './editor'
import { position, stations } from './graph'
import { Header, Palette, Sidebar } from './Nav'
import { MobileOverview } from './MobileOverview'
import { Panels } from './Panels'
import { describe, useFactory } from './store'
import { Icon } from './controls'

const empty: Factory = { id: '', name: '', layout: {}, agents: [] }
const narrow = () => matchMedia('(max-width: 880px)').matches
const shortcuts: Record<string, Tool> = {
  v: 'select',
  h: 'pan',
  b: 'board',
  a: 'agent',
  n: 'note',
  t: 'text',
  p: 'pen',
}

function Studio({ store, snapshot }: { store: ReturnType<typeof useFactory>; snapshot: Snapshot }) {
  const flow = useReactFlow()
  const [selection, setSelection] = useState<Selection>()
  const { config } = snapshot
  const workspace = config.workspaces.find((w) => w.id === selection?.workspace) ?? config.workspaces[0]
  const factory =
    workspace.factories.find((f) => f.id === selection?.factory) ?? workspace.factories[0] ?? empty
  const paused = snapshot.paused.includes(workspace.id)
  const tasks = useMemo(
    () => snapshot.tasks.filter((t) => t.workspace === workspace.id).sort((a, b) => b.updated - a.updated),
    [snapshot.tasks, workspace],
  )
  const graph = useMemo(() => stations(workspace, factory), [workspace, factory])
  const [phone, setPhone] = useState(() => matchMedia('(max-width: 690px)').matches)
  const [tool, setTool] = useState<Tool>('select')
  const [panel, setPanel] = useState<Panel>()
  const [palette, setPalette] = useState(false)
  const [sidebar, setSidebar] = useState(() => !narrow())
  const edits = useRef(false)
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

  function canLeave() {
    if (edits.current && !window.confirm('Discard unsaved edits?')) return false
    edits.current = false
    return true
  }
  function display(next?: Panel) {
    setPanel(next)
    if (next) setTool('select')
    if (narrow()) setSidebar(false)
  }
  function open(next?: Panel) {
    if (next && JSON.stringify(next) === JSON.stringify(panel)) return
    if (canLeave()) display(next)
  }
  function navigate(ws: string, id?: string, next?: Panel) {
    if (!canLeave()) return
    if (ws !== workspace.id) store.clearHistory()
    setSelection({ workspace: ws, factory: id })
    setTool('select')
    display(next)
  }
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
          panel?.kind === 'create')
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
    const canvas = root.current!.querySelector('.canvas')!.getBoundingClientRect()
    const center = flow.screenToFlowPosition({
      x: canvas.x + canvas.width / 2,
      y: canvas.y + canvas.height / 2,
    })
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
    document.title = (factory.name || workspace.name) + ' · Zelto Factory'
    const canvas = root.current?.querySelector('.canvas')
    if (!canvas) return
    const observer = new ResizeObserver(() => {
      void flow.fitView(fit)
    })
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [workspace.id, factory.id, flow])

  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (palette || e.defaultPrevented) return
      if (e.key === 'Escape') {
        if (tool !== 'select') setTool('select')
        else open()
        return
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPalette(true)
        return
      }
      if (
        e.target instanceof HTMLElement &&
        (e.target.matches('input,textarea,select') || e.target.isContentEditable)
      )
        return
      const key = e.key.toLowerCase()
      if (e.metaKey || e.ctrlKey) {
        if (key === 'z' && !store.busy && !edits.current) {
          e.preventDefault()
          void context.history(e.shiftKey ? 'redo' : 'undo')
        }
        return
      }
      if (e.altKey || e.repeat) return
      if (key === '?') open({ kind: 'help' })
      if (!factory.id) return
      if (key === 'f') void flow.fitView({ ...fit, duration: 200 })
      if (shortcuts[key]) setTool(shortcuts[key])
    }
    const before = (e: BeforeUnloadEvent) => {
      if (edits.current) {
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
    navigate,
    switchFactory: (id, next) => navigate(workspace.id, id, next),
    change,
    panTo,
    nextPosition,
    palette: () => setPalette(true),
    dirty,
  }
  const editorId = workspace.id + '/' + factory.id
  return (
    <EditorContext.Provider value={context}>
      <div className="studio">
        <Header toggle={() => setSidebar(!sidebar)} expanded={sidebar} />
        <main ref={root} className={panel ? 'inspecting' : ''}>
          {sidebar && (
            <>
              <button className="scrim" aria-label="Close navigation" onClick={() => setSidebar(false)} />
              <Sidebar hide={() => setSidebar(false)} />
            </>
          )}
          <Canvas key={editorId} />
          {phone && <MobileOverview />}
          {panel && <Panels key={editorId + JSON.stringify(panel)} panel={panel} />}
        </main>
        {palette && <Palette close={() => setPalette(false)} />}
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
    <App />
  </StrictMode>,
)
