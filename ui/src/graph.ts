import { validImage, type CanvasImage } from './image'
import type { Agent, Board, Factory, Workspace } from './api'

export type Point = { x: number; y: number }
export type CanvasReply = { id: string; author: string; text: string; created: number }
export type CanvasComment = Point & {
  replies?: CanvasReply[]
  id: string
  text: string
  target?: string
  author: string
  created: number
  resolved: boolean
}

export type MetricWidget = Point & {
  type: 'metric'
  id: string
  metric: string
  groupId?: string
  label: string
  display: 'counter' | 'kpi' | 'chart' | 'goal'
  target?: number
  agentId?: string
  operation?: 'record' | 'increment'
  guidance?: string
}
export type Annotation = Point & { id: string } & (
    | CanvasImage
    | MetricWidget
    | { type: 'pen'; points: [number, number][] }
    | { type: 'note' | 'text'; text: string }
  )
export type Layout = {
  agentAvatars?: Record<string, unknown>
  positions?: Record<string, Point>
  annotations?: Annotation[]
  comments?: CanvasComment[]
}
export type Station =
  | { type: 'board'; board: Board }
  | { type: 'agent'; agent: Agent }
  | { type: 'annotation'; annotation: Annotation }
export type Wire = { from: string; to: string }

export const boardKey = (id: string) => 'board:' + id
export const agentKey = (id: string) => 'agent:' + id
export const annotationKey = (id: string) => 'annotation:' + id

export function uniqueId(label: string, used: { id: string }[], fallback: string) {
  const prefix =
    label
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 42) || fallback
  const taken = new Set(used.map((s) => s.id))
  let candidate = prefix
  for (let i = 2; taken.has(candidate); i++) candidate = prefix + '-' + i
  return candidate
}

function point(p: unknown): p is Point {
  return (
    !!p && typeof p === 'object' && 'x' in p && 'y' in p && Number.isFinite(p.x) && Number.isFinite(p.y)
  )
}

export function isCanvasComment(entry: unknown): entry is CanvasComment {
  if (!point(entry)) return false
  const c = entry as Partial<CanvasComment>
  return (
    typeof c.id === 'string' &&
    /^[a-z0-9_-]{1,96}$/.test(c.id) &&
    typeof c.text === 'string' &&
    !!c.text.trim() &&
    [...c.text].length <= 4000 &&
    typeof c.author === 'string' &&
    [...c.author].length <= 128 &&
    typeof c.created === 'number' &&
    Number.isSafeInteger(c.created) &&
    c.created >= 0 &&
    typeof c.resolved === 'boolean' &&
    (c.replies === undefined ||
      (Array.isArray(c.replies) &&
        c.replies.every(
          (r) =>
            r &&
            typeof r.id === 'string' &&
            typeof r.author === 'string' &&
            typeof r.text === 'string' &&
            Number.isSafeInteger(r.created),
        ))) &&
    (c.target === undefined ||
      (typeof c.target === 'string' && /^(board|agent|annotation):.+$/.test(c.target)))
  )
}

// Ignore ambiguous or foreign entries, but never rewrite them when editing
// another pin. The original layout remains the source for every mutation.
export function readComments(factory: Factory) {
  const raw = factory.layout?.comments
  if (!Array.isArray(raw)) return []
  const known = raw.filter(isCanvasComment)
  const ids = new Set<string>()
  const duplicates = new Set<string>()
  for (const { id } of known) {
    if (ids.has(id)) duplicates.add(id)
    ids.add(id)
  }
  return known.filter((c) => !duplicates.has(c.id))
}

function annotation(a: unknown): a is Annotation {
  if (!point(a) || !('id' in a) || typeof a.id !== 'string' || !('type' in a)) return false
  if (a.type === 'metric') {
    const item = a as Partial<MetricWidget>
    return (
      !!a.id &&
      typeof item.metric === 'string' &&
      /^[a-z0-9_-]{1,96}$/.test(item.metric) &&
      typeof item.label === 'string' &&
      !!item.label.trim() &&
      (item.agentId === undefined ||
        (typeof item.agentId === 'string' && /^[a-z0-9_-]{1,96}$/.test(item.agentId))) &&
      (item.operation === undefined || item.operation === 'record' || item.operation === 'increment') &&
      (item.guidance === undefined || typeof item.guidance === 'string') &&
      typeof item.display === 'string' &&
      ['counter', 'kpi', 'chart', 'goal'].includes(item.display) &&
      (item.display !== 'goal' || (Number.isFinite(item.target) && item.target! > 0))
    )
  }
  if (a.type === 'image') return validImage(a)
  if (a.type === 'pen')
    return (
      'points' in a &&
      Array.isArray(a.points) &&
      a.points.length > 0 &&
      a.points.length <= 10000 &&
      a.points.every((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite))
    )
  return ['text', 'note'].includes(String(a.type)) && 'text' in a && typeof a.text === 'string'
}

// Factories can be authored outside the editor. Treat layout as optional and
// ignore foreign metadata when rendering. Preserve it when saving edits.
export function readLayout(factory: Factory): Required<Pick<Layout, 'positions' | 'annotations'>> {
  const raw = factory.layout
  return {
    positions: Object.fromEntries(Object.entries(raw?.positions ?? {}).filter(([, p]) => point(p))),
    annotations: Array.isArray(raw?.annotations) ? raw.annotations.filter(annotation) : [],
  }
}

export function metricGroupId(item: MetricWidget) {
  return typeof item.groupId === 'string' && /^[a-z0-9_-]{1,96}$/.test(item.groupId)
    ? item.groupId
    : undefined
}

export function stations(workspace: Workspace, factory: Factory) {
  const { positions, annotations } = readLayout(factory)
  const used = new Set(factory.agents.flatMap((a) => [...a.watches, ...a.outputs]))
  const nodes = new Map<string, Station>()
  for (const board of workspace.boards) {
    const id = boardKey(board.id)
    if (used.has(board.id) || positions[id]) nodes.set(id, { type: 'board', board })
  }
  const wires: Wire[] = []
  for (const agent of factory.agents) {
    const key = agentKey(agent.id)
    nodes.set(key, { type: 'agent', agent })
    for (const board of agent.watches) wires.push({ from: boardKey(board), to: key })
    for (const board of agent.outputs) wires.push({ from: key, to: boardKey(board) })
  }
  const auto = arrange([...nodes.keys()], wires)
  const locations: Record<string, Point> = {}
  for (const key of nodes.keys()) locations[key] = positions[key] ?? auto[key]
  // Project a group as one card and one edge per reporting agent. The
  // underlying widgets and their individual reporting rules stay intact.
  const groups = new Map<string, string>()
  const reports = new Set<string>()
  for (const a of annotations) {
    const key = annotationKey(a.id)
    if (a.type === 'metric') {
      const group = metricGroupId(a)
      const leader = group && groups.get(group)
      const to = leader || key
      if (a.agentId && nodes.has(agentKey(a.agentId)) && !reports.has(a.agentId + ':' + to)) {
        wires.push({ from: agentKey(a.agentId), to })
        reports.add(a.agentId + ':' + to)
      }
      if (leader) continue
      if (group) groups.set(group, key)
    }
    nodes.set(key, { type: 'annotation', annotation: a })
    locations[key] = { x: a.x, y: a.y }
  }
  return { nodes, wires, locations, auto }
}

// Assign layers in topological order. When a graph contains a cycle, break it
// only for positioning, leaving all runtime connections intact.
export function arrange(ids: string[], wires: Wire[]) {
  const pending = new Set(ids)
  const columns = new Map<string, number>()
  const inbound = new Map<string, string[]>()
  for (const { from, to } of wires) {
    if (!inbound.has(to)) inbound.set(to, [])
    inbound.get(to)!.push(from)
  }
  const layers: string[][] = []
  while (pending.size) {
    const ready = [...pending].filter((id) => !inbound.get(id)?.some((source) => pending.has(source)))
    if (!ready.length) ready.push(pending.values().next().value!)
    for (const id of ready) {
      const col = Math.max(0, ...(inbound.get(id) ?? []).map((source) => (columns.get(source) ?? -1) + 1))
      columns.set(id, col)
      ;(layers[col] ??= []).push(id)
      pending.delete(id)
    }
  }
  const positions: Record<string, Point> = {}
  layers.forEach((layer, col) =>
    layer.forEach((id, row) => {
      positions[id] = { x: col * 330, y: (row - (layer.length - 1) / 2) * 250 }
    }),
  )
  return positions
}

export function position(factory: Factory, key: string, p: Point) {
  const xy = { x: Math.round(p.x), y: Math.round(p.y) }
  const layout = (factory.layout ??= {})
  if (key.startsWith('annotation:')) {
    const item = layout.annotations?.find((a) => a && annotationKey(a.id) === key)
    if (item?.type === 'metric' && metricGroupId(item)) {
      const dx = xy.x - item.x,
        dy = xy.y - item.y
      for (const member of readLayout(factory).annotations) {
        if (member.type === 'metric' && member.groupId === item.groupId) {
          member.x += dx
          member.y += dy
        }
      }
    } else if (item) Object.assign(item, xy)
  } else {
    const positions = (layout.positions ??= {})
    if (typeof positions !== 'object' || Array.isArray(positions))
      throw Error('Expected a layout positions object. Check your factory definition.')
    const old = positions[key]
    positions[key] = old && typeof old === 'object' && !Array.isArray(old) ? { ...old, ...xy } : xy
  }
}

// Adding a disconnected board can reflow other automatically arranged nodes.
// Freeze their visible locations in the same undoable edit as the new position.
export function placeStation(
  workspace: Workspace,
  factory: Factory,
  key: string,
  at: Point,
  graph = stations(workspace, factory),
) {
  if (
    !factory.id ||
    !workspace.factories.includes(factory) ||
    !(
      workspace.boards.some((b) => boardKey(b.id) === key) ||
      factory.agents.some((a) => agentKey(a.id) === key)
    )
  )
    throw Error('Choose a workspace board or an agent in this factory.')
  if (!point(at)) throw Error('Choose a canvas position.')
  if (!graph.nodes.has(key)) keepLocations(factory, graph)
  position(factory, key, at)
}

function keepLocations(factory: Factory, graph: ReturnType<typeof stations>) {
  for (const id of Object.keys(graph.auto)) {
    if (!point(factory.layout?.positions?.[id])) position(factory, id, graph.locations[id])
  }
}

export function connected(factory: Factory, board: string) {
  return factory.agents.some((a) => a.watches.includes(board) || a.outputs.includes(board))
}

// Sidebar removal only touches this canvas layout. Disconnecting a live route
// is a separate, explicit operation in the board inspector.
export function unplaceBoard(factory: Factory, id: string, graph: ReturnType<typeof stations>) {
  if (connected(factory, id)) throw Error('Disconnect this board in its inspector first.')
  const key = boardKey(id)
  if (!graph.nodes.has(key) || !point(factory.layout?.positions?.[key]))
    throw Error('Board is no longer on this canvas.')
  keepLocations(factory, graph)
  delete factory.layout.positions[key]
}

export function editWire(factory: Factory, { from, to }: Wire, connect: boolean) {
  if (from.startsWith('annotation:') || to.startsWith('annotation:')) {
    const [source, target] = from.startsWith('annotation:') ? [to, from] : [from, to]
    const agent = factory.agents.find((a) => agentKey(a.id) === source)
    const { annotations } = readLayout(factory)
    const item = annotations.find((a) => annotationKey(a.id) === target)
    if (!agent || item?.type !== 'metric') return
    if (!connect) {
      if (item.agentId === agent.id) unlinkMetric(item)
      return
    }
    if (item.agentId) throw Error('Open this metric to change its linked agent.')
    if (annotations.some((a) => a.type === 'metric' && a.metric === item.metric && a.agentId === agent.id))
      throw Error('This agent already reports that metric on another widget.')
    item.agentId = agent.id
    item.operation = 'record'
    return
  }
  const watching = from.startsWith('board:')
  const agent = factory.agents.find((a) => agentKey(a.id) === (watching ? to : from))
  const field = watching ? 'watches' : 'outputs'
  const board = (watching ? from : to).slice('board:'.length)
  if (!agent) return
  const next = new Set(agent[field])
  if (connect) next.add(board)
  else next.delete(board)
  agent[field] = [...next]
}

export function unlinkMetric(item: MetricWidget) {
  delete item.agentId
  delete item.operation
  delete item.guidance
}

// Only boards losing their last wire on this canvas can be detached.
export function detachableBoards(factory: Factory, agent: Agent) {
  const remaining = { ...factory, agents: factory.agents.filter((a) => a.id !== agent.id) }
  return [...new Set([...agent.watches, ...agent.outputs])].filter((id) => !connected(remaining, id))
}

export function removeAgent(
  factory: Factory,
  agent: Agent,
  detach: boolean,
  graph: ReturnType<typeof stations>,
) {
  const unused = detachableBoards(factory, agent)
  removeStation(factory, agentKey(agent.id))
  for (const id of unused) {
    const key = boardKey(id)
    // Auto-positioned boards need a saved position once the last wire is gone.
    if (detach) {
      if (factory.layout?.positions) delete factory.layout.positions[key]
    } else if (!point(factory.layout?.positions?.[key])) position(factory, key, graph.locations[key])
  }
}

export function removeStation(factory: Factory, key: string) {
  if (key.startsWith('agent:')) {
    factory.agents = factory.agents.filter((a) => agentKey(a.id) !== key)
    // Prevent a future agent with the same ID from inheriting measurement duties.
    for (const item of readLayout(factory).annotations) {
      if (item.type === 'metric' && item.agentId && agentKey(item.agentId) === key) unlinkMetric(item)
    }
    const avatars = factory.layout?.agentAvatars
    if (avatars && typeof avatars === 'object' && !Array.isArray(avatars))
      delete avatars[key.slice('agent:'.length)]
  }
  if (key.startsWith('board:')) {
    for (const a of factory.agents) {
      a.watches = a.watches.filter((b) => boardKey(b) !== key)
      a.outputs = a.outputs.filter((b) => boardKey(b) !== key)
    }
  }
  if (key.startsWith('annotation:') && factory.layout?.annotations) {
    const removed = readLayout(factory).annotations.find((a) => annotationKey(a.id) === key)
    if (removed?.type === 'metric' && metricGroupId(removed)) {
      const members = readLayout(factory).annotations.filter(
        (a): a is MetricWidget => a.type === 'metric' && a.groupId === removed.groupId,
      )
      if (members[0] === removed && members[1]) Object.assign(members[1], { x: removed.x, y: removed.y })
      if (members.length === 2) for (const member of members) delete member.groupId
    }
    factory.layout.annotations = factory.layout.annotations.filter((a) => !a || annotationKey(a.id) !== key)
  }
  if (factory.layout?.positions) delete factory.layout.positions[key]
}

export function peers(workspace: Workspace, board: string, except: string) {
  return workspace.factories.filter(
    (f) =>
      f.id !== except &&
      (readLayout(f).positions[boardKey(board)] ||
        f.agents.some((a) => a.watches.includes(board) || a.outputs.includes(board))),
  )
}
