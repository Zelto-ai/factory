import { MetricEditor } from './CanvasMetrics'
import { Shift } from './AgentIcon'
import { useCanvasDrop } from './placement'
import { useImageImport } from './CanvasImage'
import { useAuth, useViewer } from './Auth'
import { useEffect, useMemo, useState, type KeyboardEvent, type PointerEvent } from 'react'
import {
  Background,
  BackgroundVariant,
  ConnectionMode,
  MarkerType,
  Position,
  ReactFlow,
  useReactFlow,
  useViewport,
  type Edge,
  type XYPosition,
} from '@xyflow/react'
import {
  ChartNoAxesCombined,
  Hand,
  Hash,
  ImagePlus,
  LayoutGrid,
  Maximize,
  MessageSquarePlus,
  MessagesSquare,
  Minus,
  MousePointer2,
  Pencil,
  Plus,
  Redo2,
  StickyNote,
  Type,
  Undo2,
  X,
} from 'lucide-react'
import { Icon } from './controls'
import { useEditor, type Tool } from './editor'
import { editWire, position, readComments, type CanvasComment, type Point } from './graph'
import { CanvasComments, type CommentFocus } from './CanvasComments'
import { StationNode, stationName, type FlowStation } from './Stations'

export type { CanvasComment } from './graph'

const nodeTypes = { station: StationNode }
const tools: [Tool, React.ComponentType, string, string][] = [
  ['select', MousePointer2, 'Select', 'V'],
  ['pan', Hand, 'Pan', 'H'],
  ['board', Hash, 'Add board', 'B'],
  ['agent', Shift, 'Add agent', 'A'],
  ['note', StickyNote, 'Sticky note', 'N'],
  ['text', Type, 'Text', 'T'],
  ['pen', Pencil, 'Draw', 'P'],
  ['comment', MessageSquarePlus, 'Add comment', 'C'],
  ['metric', ChartNoAxesCombined, 'Add metric', 'M'],
]
export const fit = { maxZoom: 1.2, padding: { x: '7%', top: '14%', bottom: '24%' } } as const

function Toolbar({
  viewer,
  images,
  comments,
  showing,
  toggleComments,
  addMetric,
}: {
  viewer: boolean
  images: ReturnType<typeof useImageImport>
  comments: CanvasComment[]
  showing: boolean
  toggleComments: () => void
  addMetric: (at: Point) => void
}) {
  const { tool, setTool, graph, canUndo, canRedo, history, busy, change, notify, open, nextPosition } =
    useEditor()
  const flow = useReactFlow()
  const { zoom } = useViewport()
  const active = tools.find(([key]) => key === tool)!
  const count = comments.filter((c) => !c.resolved).length
  const list = comments.length > 0 && (
    <Icon label="Comments" className="comments-trigger" aria-expanded={showing} onClick={toggleComments}>
      <MessagesSquare />
      {count > 0 && <span aria-hidden="true">{count > 99 ? '99+' : count}</span>}
    </Icon>
  )
  async function arrange() {
    const ok = await change((f) => {
      for (const [key, p] of Object.entries(graph.auto)) position(f, key, p)
    })
    if (ok) {
      notify('Arranged boards and agents')
      requestAnimationFrame(() => void flow.fitView({ ...fit, duration: 220 }))
    }
  }
  return (
    <>
      {viewer && list && <div className="comments-viewer panel">{list}</div>}
      {!viewer && (
        <div className="tools panel" role="group" aria-label="Canvas tools">
          {tools.map(([id, Symbol, name, shortcut]) => (
            <Icon
              key={id}
              label={name + ' (' + shortcut + ')'}
              aria-pressed={tool === id}
              onClick={(event) => {
                if (event.detail === 0) {
                  if (id === 'metric') return addMetric(nextPosition())
                  if (id === 'agent' || id === 'board') {
                    open({ kind: 'create', item: id })
                    return
                  }
                  if (id === 'note' || id === 'text') {
                    open({ kind: 'annotation', type: id, at: nextPosition() })
                    return
                  }
                }
                setTool(tool === id ? 'select' : id)
              }}
            >
              <Symbol />
            </Icon>
          ))}
          <Icon
            label="Add image"
            disabled={busy || images.processing}
            onClick={() => images.file.current?.click()}
          >
            <ImagePlus />
          </Icon>
          {list}
          <span className="sep" />
          <Icon label="Auto-arrange" disabled={!Object.keys(graph.auto).length || busy} onClick={arrange}>
            <LayoutGrid />
          </Icon>
        </div>
      )}
      {!viewer && !['select', 'pan'].includes(tool) && (
        <div className="tool-tip" role="status">
          {tool === 'comment'
            ? 'Click the canvas or a node to comment'
            : tool === 'pen'
              ? 'Drag to draw'
              : 'Click the canvas to place ' + active[2].replace('Add ', '').toLowerCase()}
          <Icon label="Cancel tool" onClick={() => setTool('select')}>
            <X />
          </Icon>
        </div>
      )}
      {!viewer && (
        <div className="undo panel">
          <Icon disabled={!canUndo || busy} label="Undo" onClick={() => history('undo')}>
            <Undo2 />
          </Icon>
          <Icon disabled={!canRedo || busy} label="Redo" onClick={() => history('redo')}>
            <Redo2 />
          </Icon>
        </div>
      )}
      <div className="zoom panel">
        <Icon label="Zoom out" onClick={() => flow.zoomOut()}>
          <Minus />
        </Icon>
        <button type="button" title="Actual size" onClick={() => flow.zoomTo(1)}>
          {Math.round(zoom * 100)}%
        </button>
        <Icon label="Zoom in" onClick={() => flow.zoomIn()}>
          <Plus />
        </Icon>
        <span className="sep" />
        <Icon label="Fit canvas (F)" onClick={() => flow.fitView({ ...fit, duration: 200 })}>
          <Maximize />
        </Icon>
      </div>
    </>
  )
}

function Sketch() {
  const { busy, change } = useEditor()
  const { screenToFlowPosition } = useReactFlow()
  const { zoom, x, y } = useViewport()
  const [points, setPoints] = useState<Point[]>([])
  function point(e: PointerEvent) {
    const p = screenToFlowPosition({ x: e.clientX, y: e.clientY })
    return { x: Math.round(p.x), y: Math.round(p.y) }
  }
  async function finish() {
    setPoints([])
    if (points.length < 2) return
    const x = Math.min(...points.map((p) => p.x)) - 3
    const y = Math.min(...points.map((p) => p.y)) - 3
    await change((f) => {
      const layout = (f.layout ??= {})
      ;(layout.annotations ??= []).push({
        type: 'pen',
        id: crypto.randomUUID(),
        x,
        y,
        points: points.map((p) => [p.x - x, p.y - y]),
      })
    })
  }
  return (
    <svg
      className="sketch"
      onPointerDown={(e) => {
        if (busy || !e.isPrimary) return
        e.currentTarget.setPointerCapture(e.pointerId)
        setPoints([point(e)])
      }}
      onPointerMove={(e) => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId) || points.length >= 10000) return
        const next = point(e)
        setPoints((old) => [...old, next])
      }}
      onPointerUp={finish}
      onPointerCancel={() => setPoints([])}
    >
      {points.length > 0 && (
        <polyline
          transform={'translate(' + x + ' ' + y + ') scale(' + zoom + ')'}
          points={points.map((p) => p.x + ',' + p.y).join(' ')}
        />
      )}
    </svg>
  )
}

function ports(source: Point, target: Point) {
  const dx = target.x - source.x,
    dy = target.y - source.y
  if (Math.abs(dx) > Math.abs(dy))
    return dx > 0 ? [Position.Right, Position.Left] : [Position.Left, Position.Right]
  return dy > 0 ? [Position.Bottom, Position.Top] : [Position.Top, Position.Bottom]
}

export function Canvas({
  inert,
  preview = false,
  onAskAgent,
}: {
  inert: boolean
  preview?: boolean
  onAskAgent?: (comments: CanvasComment[]) => void
}) {
  const { graph, tasks, panel, open, tool, setTool, change, busy, notify, factory, workspace } = useEditor()
  const readOnly = useViewer(workspace.id)
  const viewer = preview || readOnly
  const { user } = useAuth()
  const comments = useMemo(() => readComments(factory), [factory])
  const [focus, show] = useState<CommentFocus>()
  const [metric, selectMetric] = useState<Point>()
  function addMetric(at: Point) {
    setTool('select')
    selectMetric(at)
  }
  useEffect(() => {
    if (panel || tool !== 'select') show(undefined)
  }, [panel, tool])
  const images = useImageImport(!viewer && !!factory.id && !inert)
  const drop = useCanvasDrop(!viewer && !!factory.id && !inert && !images.processing)
  const flow = useReactFlow()
  const [drag, setDrag] = useState<{ id: string; position: XYPosition }>()
  // Controlled nodes keep their measured size across polls and panel changes.
  // Otherwise React Flow temporarily hides them, dropping keyboard focus.
  const [sizes, setSizes] = useState<Record<string, FlowStation['measured']>>({})
  const moving = (key: string) => (drag?.id === key ? drag.position : graph.locations[key])
  function placeComment(at: Point, target?: string) {
    if (viewer || inert || busy) return
    // Use the editor's unsaved-changes guard. If closing is cancelled,
    // the panel stays open and the effect above clears the pending pin.
    if (panel) open()
    const origin = target && graph.nodes.has(target) ? moving(target) : undefined
    show({
      kind: 'new',
      draft: {
        id: crypto.randomUUID(),
        text: '',
        author: [...user.name].slice(0, 128).join(''),
        created: Math.floor(Date.now() / 1000),
        resolved: false,
        x: Math.round(at.x - (origin?.x ?? 0)),
        y: Math.round(at.y - (origin?.y ?? 0)),
        ...(origin ? { target } : {}),
      },
    })
    setTool('select')
  }
  const nodes: FlowStation[] = [...graph.nodes].map(([id, station]) => ({
    id,
    type: 'station',
    data: { station },
    measured: sizes[id],
    position: moving(id),
    origin: station.type === 'annotation' && station.annotation.type === 'pen' ? [0, 0] : undefined,
    ariaLabel: stationName(station),
  }))
  const edges: Edge[] = graph.wires.map(({ from, to }) => {
    const [sourceHandle, targetHandle] = ports(moving(from), moving(to))
    const a = graph.nodes.get(from)!,
      b = graph.nodes.get(to)!
    const active = panel?.kind === 'wire' && panel.wire.from === from && panel.wire.to === to
    const reporting = b.type === 'annotation'
    const movingWork =
      !reporting &&
      tasks.some((t) =>
        a.type === 'board'
          ? t.board === a.board.id && ['queued', 'running'].includes(t.status)
          : a.type === 'agent' && t.agent === a.agent.id && t.status === 'running',
      )
    const color = active ? '#ffe39d' : movingWork || reporting ? '#7cf4ca' : '#a7cdff'
    const width = Math.abs(moving(from).x - moving(to).x)
    return {
      id: from + '-' + to,
      source: from,
      target: to,
      sourceHandle,
      targetHandle,
      markerEnd: { type: MarkerType.ArrowClosed, color, width: 12, height: 12 },
      style: { stroke: color, strokeWidth: 2, strokeDasharray: reporting ? '6 5' : undefined },
      animated: movingWork,
      interactionWidth: 28,
      ariaLabel: stationName(a) + ' to ' + stationName(b),
      label: width > 330 && a.type === 'board' && a.board.review ? 'On approval' : undefined,
      labelStyle: { fill: '#d8e9ff', fontSize: 11, fontWeight: 500 },
      labelBgStyle: { fill: '#12376c', stroke: '#4c78ad' },
      labelBgBorderRadius: 5,
    }
  })

  function inspectEdge(edge: Edge) {
    if (edge.target.startsWith('annotation:')) return inspect(edge.target)
    open({ kind: 'wire', wire: { from: edge.source, to: edge.target } })
  }

  function isMetric(id: string) {
    const node = graph.nodes.get(id)
    return node?.type === 'annotation' && node.annotation.type === 'metric'
  }

  function inspect(id: string) {
    const item = graph.nodes.get(id)!
    if (item.type === 'agent') open({ kind: 'agent', id: item.agent.id })
    else if (item.type === 'board') open({ kind: 'board', id: item.board.id })
    else if (item.annotation.type === 'metric') open({ kind: 'metric', id: item.annotation.id })
    else open({ kind: 'annotation', id: item.annotation.id })
  }

  function key(e: KeyboardEvent<HTMLDivElement>) {
    if (!(e.target instanceof Element) || e.altKey || e.ctrlKey || e.metaKey) return
    const id = e.target.getAttribute('data-id')
    if (!id) return
    const node = graph.nodes.has(id)
    if (e.key === 'Enter' || e.key === ' ') {
      const edge = edges.find((item) => item.id === id)
      if (!node && !edge) return
      e.preventDefault()
      e.stopPropagation()
      if (node && tool === 'comment') return placeComment(moving(id), id)
      if (edge) inspectEdge(edge)
      else inspect(id)
      return
    }
    if (viewer || !node || tool !== 'select' || busy) return
    const offsets: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    }
    const delta = offsets[e.key]
    if (!delta) return
    e.preventDefault()
    e.stopPropagation()
    const point = moving(id)
    const step = e.shiftKey ? 50 : 10
    void change((f) => position(f, id, { x: point.x + delta[0] * step, y: point.y + delta[1] * step }))
  }
  return (
    <div
      {...images.events}
      {...drop.events}
      inert={inert}
      className={'canvas tool-' + tool}
      aria-label="Factory canvas"
      onKeyDownCapture={key}
      onClickCapture={(event) => {
        if (!(event.target instanceof Element) || !event.target.closest('.react-flow')) return
        if (tool === 'comment' && !viewer) {
          event.preventDefault()
          event.stopPropagation()
          const target = event.target.closest<HTMLElement>('.react-flow__node')?.dataset.id
          const at =
            target && event.detail === 0
              ? moving(target)
              : flow.screenToFlowPosition({ x: event.clientX, y: event.clientY })
          placeComment(at, target)
        } else if (focus) show(undefined)
      }}
    >
      {images.input}
      {drop.hint && (
        <div className="station-drop" role="status">
          <span>{drop.hint}</span>
        </div>
      )}
      {images.dropping && (
        <div role="status" className="image-drop">
          Drop an image here
        </div>
      )}
      {images.processing && (
        <div role="status" className="tool-tip">
          Preparing image…
        </div>
      )}
      {metric && <MetricEditor at={metric} viewer={viewer} close={() => selectMetric(undefined)} />}
      <ReactFlow<FlowStation>
        proOptions={{ hideAttribution: true }}
        ariaLabelConfig={{
          'node.a11yDescription.default': viewer
            ? 'Press Enter to inspect.'
            : 'Press Enter to inspect. Move a selected item with the arrow keys. Hold Shift for larger steps.',
          'edge.a11yDescription.default': 'Press Enter to inspect this connection.',
        }}
        fitView
        fitViewOptions={fit}
        minZoom={preview ? 0.03 : 0.15}
        maxZoom={2.75}
        nodeTypes={nodeTypes}
        nodes={nodes}
        onNodesChange={(changes) => {
          const updates: typeof sizes = {}
          for (const change of changes) {
            if (change.type === 'dimensions' && change.dimensions) updates[change.id] = change.dimensions
          }
          if (Object.keys(updates).length) setSizes((old) => ({ ...old, ...updates }))
        }}
        edges={edges}
        nodeOrigin={[0.5, 0.5]}
        elementsSelectable={false}
        deleteKeyCode={null}
        zoomOnDoubleClick={false}
        nodesDraggable={!viewer && tool === 'select' && !busy}
        panOnDrag={tool === 'select' || tool === 'pan'}
        nodesConnectable={!viewer && tool === 'select' && !busy}
        connectionMode={ConnectionMode.Loose}
        connectionRadius={26}
        connectionLineStyle={{ stroke: '#fed078', strokeWidth: 2 }}
        isValidConnection={({ source, target }) =>
          !!source &&
          !!target &&
          ((source.startsWith('board:') && target.startsWith('agent:')) ||
            (source.startsWith('agent:') && (target.startsWith('board:') || isMetric(target))) ||
            (isMetric(source) && target.startsWith('agent:'))) &&
          !graph.wires.some((w) => w.from === source && w.to === target)
        }
        onConnect={async ({ source, target }) => {
          const ok = await change((f) => editWire(f, { from: source, to: target }, true))
          if (ok && (isMetric(source) || isMetric(target)))
            return notify('Metric linked. Open the line to change how the agent reports it.')
          if (ok)
            notify(source.startsWith('board:') ? 'Agent is watching this board' : 'Output board connected')
        }}
        onNodeDrag={(_, n) => setDrag({ id: n.id, position: n.position })}
        onNodeDragStop={async (_, n) => {
          await change((f) => position(f, n.id, n.position))
          setDrag(undefined)
        }}
        onNodeClick={(e, n) => {
          if (tool !== 'pan' && !(e.target as Element).closest('button')) inspect(n.id)
        }}
        onEdgeClick={(_, edge) => inspectEdge(edge)}
        onPaneClick={(e) => {
          if (viewer) return open()
          const at = flow.screenToFlowPosition({ x: e.clientX, y: e.clientY })
          if (tool === 'metric') return addMetric(at)
          if (tool === 'agent' || tool === 'board') open({ kind: 'create', item: tool, at })
          else if (tool === 'note' || tool === 'text' || (tool === 'select' && e.detail === 2))
            open({ kind: 'annotation', type: tool === 'note' ? 'note' : 'text', at })
          else open()
          if (tool !== 'pan') setTool('select')
        }}
      >
        <Background id="minor" variant={BackgroundVariant.Lines} gap={20} lineWidth={1} color="#d5eaff0b" />
        <Background
          id="major"
          variant={BackgroundVariant.Lines}
          gap={100}
          lineWidth={1}
          color="#d5eaff14"
        />
      </ReactFlow>
      {!viewer && tool === 'pen' && <Sketch />}
      {viewer && !nodes.length && !panel && (
        <div className="empty-canvas">
          <h2>Nothing on this canvas yet</h2>
        </div>
      )}
      {!viewer && !nodes.length && tool === 'select' && !panel && !focus && (
        <div className="empty-canvas">
          <h2>{factory.id ? 'Build your first connection' : 'Create a factory'}</h2>
          {!factory.id ? (
            <button className="primary" onClick={() => open({ kind: 'create', item: 'factory' })}>
              <Plus /> New factory
            </button>
          ) : (
            <>
              <p>
                {workspace.boards.length
                  ? 'Add a workspace board from the sidebar or start with a new one.'
                  : 'Add a board, then connect it to an agent.'}
              </p>
              <button className="primary" onClick={() => open({ kind: 'create', item: 'board' })}>
                <Hash /> Add board
              </button>
              <button className="secondary" onClick={() => open({ kind: 'create', item: 'agent' })}>
                <Shift /> Add agent
              </button>
            </>
          )}
        </div>
      )}
      {factory.id && tool === 'select' && !panel && (
        <CanvasComments
          comments={comments}
          focus={focus}
          show={show}
          moving={moving}
          viewer={viewer}
          onAskAgent={!viewer && user.owner ? onAskAgent : undefined}
        />
      )}
      {factory.id && (
        <Toolbar
          viewer={viewer}
          images={images}
          addMetric={addMetric}
          comments={comments}
          showing={focus?.kind === 'list'}
          toggleComments={() => {
            if (panel) open()
            setTool('select')
            show(focus?.kind === 'list' ? undefined : { kind: 'list' })
          }}
        />
      )}
    </div>
  )
}
