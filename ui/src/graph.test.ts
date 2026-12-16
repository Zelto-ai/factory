import { describe, expect, test } from 'vitest'
import {
  agentKey,
  arrange,
  boardKey,
  editWire,
  peers,
  placeStation,
  position,
  readLayout,
  removeStation,
  removeAgent,
  stations,
  uniqueId,
  unplaceBoard,
} from './graph'
import type { Factory, Workspace } from './api'

function scenario() {
  const support: Factory = {
    id: 'help',
    name: 'Help',
    layout: null,
    agents: [
      {
        id: 'scribe',
        name: 'Scribe',
        instructions: '',
        watches: ['reports'],
        outputs: ['specs'],
        provider: 'mock',
        model: '',
        repo: '',
        environment: '',
        enabled: true,
        triggers: [],
      },
    ],
  }
  const other: Factory = {
    id: 'build',
    name: 'Build',
    agents: [],
    layout: { positions: { 'board:specs': { x: 5, y: 0 } } },
  }
  const workspace: Workspace = {
    id: 'studio',
    name: 'Studio',
    factories: [support, other],
    boards: ['reports', 'specs', 'resolved'].map((id) => ({ id, name: id })),
  }
  return { support, other, workspace }
}

describe('Factory layout', () => {
  test('shared boards are workspace-local, detached boards remain intact', () => {
    const { support, other, workspace } = scenario()
    expect(peers(workspace, 'specs', 'help')).toEqual([other])
    expect(peers({ ...workspace, factories: [] }, 'specs', 'help')).toEqual([])
    const graph = stations(workspace, support)
    expect([...graph.nodes.keys()]).toEqual(['board:reports', 'board:specs', 'agent:scribe'])
    expect(graph.locations['board:reports'].x).toBeLessThan(graph.locations['agent:scribe'].x)
    expect(graph.locations['board:specs'].x).toBeGreaterThan(graph.locations['agent:scribe'].x)
    removeStation(support, 'board:specs')
    expect(support.agents[0].outputs).toEqual([])
    expect(workspace.boards).toHaveLength(3)
    expect(stations(workspace, other).nodes.has('board:specs')).toBe(true)
  })
  test('agent removal keeps auto-placed boards unless requested and preserves other local wires', () => {
    for (const detach of [true, false]) {
      const { support, workspace } = scenario()
      const scribe = support.agents[0]
      const reviewer = { ...scribe, id: 'reviewer', watches: ['specs'], outputs: [] }
      support.agents.push(reviewer)
      const graph = stations(workspace, support)
      removeAgent(support, scribe, detach, graph)
      const after = stations(workspace, support)
      expect(after.nodes.has('board:reports')).toBe(!detach)
      if (!detach) expect(after.locations['board:reports']).toEqual(graph.locations['board:reports'])
      expect(after.nodes.has('board:specs')).toBe(true)
      expect(after.wires).toEqual([{ from: 'board:specs', to: 'agent:reviewer' }])
    }
  })
  test('placing one shared board freezes auto positions without copying the queue or wires', () => {
    const { support, other, workspace } = scenario()
    const before = stations(workspace, support)
    const peer = structuredClone(other)
    placeStation(workspace, support, 'board:resolved', { x: 40.3, y: 402.8 })
    const placed = stations(workspace, support)
    expect(placed.locations).toEqual({ ...before.locations, 'board:resolved': { x: 40, y: 403 } })
    expect(placed.wires).toEqual(before.wires)
    expect(workspace.boards).toHaveLength(3)
    expect(other).toEqual(peer)
    placeStation(workspace, support, 'agent:scribe', { x: 555, y: 72 })
    placeStation(workspace, support, 'board:resolved', { x: 10, y: 40 })
    expect(stations(workspace, support).nodes.size).toBe(before.nodes.size + 1)
    expect(stations(workspace, support).wires).toEqual(before.wires)
  })
  test('placement rejects stale sources, invalid coordinates and other factories, preserving metadata', () => {
    const { support, other, workspace } = scenario()
    const at = { x: 4, y: 5 }
    expect(() => placeStation(workspace, other, 'agent:scribe', at)).toThrow()
    expect(() => placeStation(workspace, support, 'board:unknown', at)).toThrow()
    expect(() => placeStation(workspace, structuredClone(support), 'agent:scribe', at)).toThrow()
    expect(() => placeStation(workspace, support, 'board:specs', { x: Infinity, y: 0 })).toThrow()
    expect(support.layout).toBeNull()
    support.layout = JSON.parse('{"positions":{"agent:scribe":{"x":3,"y":5,"rotation":45}},"external":7}')
    placeStation(workspace, support, 'agent:scribe', at)
    expect(support.layout).toEqual({ positions: { 'agent:scribe': { ...at, rotation: 45 } }, external: 7 })
    support.layout = JSON.parse('{"positions":[]}')
    expect(() => placeStation(workspace, support, 'board:resolved', at)).toThrow()
  })
  test('sidebar removal never disconnects a route or removes a shared workspace board', () => {
    const { support, other, workspace } = scenario()
    const unchanged = structuredClone(support)
    for (const id of ['reports', 'specs'])
      expect(() => unplaceBoard(support, id, stations(workspace, support))).toThrow('Disconnect')
    expect(support).toEqual(unchanged)
    unplaceBoard(other, 'specs', stations(workspace, other))
    expect(stations(workspace, other).nodes.has('board:specs')).toBe(false)
    expect(support).toEqual(unchanged)
    expect(workspace.boards).toHaveLength(3)
  })
  test('fan-out, duplicate, and disconnect operations preserve unrelated wires', () => {
    const { support } = scenario()
    const wire = { from: agentKey('scribe'), to: boardKey('resolved') }
    editWire(support, wire, true)
    editWire(support, wire, true)
    expect(support.agents[0].outputs).toEqual(['specs', 'resolved'])
    editWire(support, { from: boardKey('reports'), to: agentKey('scribe') }, false)
    expect(support.agents[0].watches).toEqual([])
    expect(support.agents[0].outputs).toHaveLength(2)
    editWire(support, wire, false)
    expect(support.agents[0].outputs).toEqual(['specs'])
  })
  test('layout ignores malformed annotations and preserves opaque fields', () => {
    const { support } = scenario()
    support.layout = JSON.parse(
      '{"external":{"x":12},"positions":{"board:reports":"bad"},"annotations":[null,{"type":"pen","id":"x","x":3,"y":5,"points":[[0,"bad"]]}]}',
    )
    expect(readLayout(support)).toEqual({ positions: {}, annotations: [] })
    position(support, 'board:reports', { x: 10.8, y: 32 })
    expect(support.layout).toMatchObject({
      external: { x: 12 },
      positions: { 'board:reports': { x: 11, y: 32 } },
    })
  })
  test('auto positions disconnected nodes and branched outputs without overlap', () => {
    const layout = arrange(
      ['a', 'b', 'c', 'd'],
      [
        { from: 'a', to: 'b' },
        { from: 'a', to: 'c' },
      ],
    )
    expect(layout.b.x).toBe(layout.c.x)
    expect(layout.b.y).not.toBe(layout.c.y)
    expect(layout.a.y).not.toBe(layout.d.y)
  })
  test('avoids collisions when suggesting readable identifiers', () => {
    expect(uniqueId('Foo! Bar', [{ id: 'foo-bar' }, { id: 'foo-bar-2' }], 'agent')).toBe('foo-bar-3')
    expect(uniqueId('🔥', [], 'agent')).toBe('agent')
  })
})

test('metric widgets move independently, ignore invalid goals and keep opaque annotations', () => {
  const { support, workspace } = scenario()
  const metric = {
    type: 'metric' as const,
    id: 'pages',
    x: 0,
    y: 0,
    display: 'goal' as const,
    metric: 'pages-published',
    label: 'Pages published',
    target: 100,
    custom: 'keep',
  }
  const invalid = { ...metric, id: 'future', target: 0 }
  const copy = { ...metric, id: 'second', display: 'counter' as const }
  support.layout = { annotations: [metric, invalid, copy] }
  expect(readLayout(support).annotations).toEqual([metric, copy])
  position(support, 'annotation:pages', { x: 20.7, y: 11 })
  const graph = stations(workspace, support)
  expect(graph.locations['annotation:pages']).toEqual({ x: 21, y: 11 })
  expect(graph.locations['annotation:second']).toEqual({ x: 0, y: 0 })
  expect(support.layout.annotations?.[0]).toMatchObject({ custom: 'keep', metric: 'pages-published' })
  const link = { from: agentKey('scribe'), to: 'annotation:pages' }
  editWire(support, link, true)
  const linked = stations(workspace, support)
  expect(linked.wires).toEqual([...graph.wires, link])
  expect(linked.auto).toEqual(graph.auto)
  expect(() => editWire(support, { ...link, to: 'annotation:second' }, true)).toThrow('already reports')
  expect(() => editWire(support, link, true)).toThrow('linked agent')
  editWire(support, link, false)
  expect(stations(workspace, support).wires).toEqual(graph.wires)
  expect(metric).toMatchObject({ custom: 'keep' })
  removeStation(support, 'annotation:pages')
  expect(support.layout.annotations).toEqual([invalid, copy])
})

test('removing a reporting agent detaches its metric without deleting the widget', () => {
  const { support } = scenario()
  const metric = {
    type: 'metric' as const,
    id: 'clicks',
    metric: 'organic-clicks',
    label: 'Organic clicks',
    display: 'kpi' as const,
    x: 40,
    y: 10,
    custom: 'preserve',
  }
  const other = { ...metric, id: 'missing', agentId: 'another-agent' }
  support.layout = {
    annotations: [{ ...metric, agentId: 'scribe', operation: 'record', guidance: 'Weekly total' }, other],
  }
  removeStation(support, agentKey('scribe'))
  expect(support.layout.annotations).toEqual([metric, other])
})

test('grouped readings share a node, keep their reporters, and move together', () => {
  const { workspace, support } = scenario()
  support.agents.push({ ...support.agents[0], id: 'second' })
  const readings = ['pages', 'clicks', 'leads', 'sales'].map((id, i) => ({
    id,
    metric: id,
    label: id,
    x: -340,
    y: 270 * i,
    type: 'metric' as const,
    groupId: 'seo',
    display: 'counter' as const,
    agentId: i === 3 ? 'second' : 'scribe',
  }))
  support.layout = { annotations: readings }
  const graph = stations(workspace, support)
  expect([...graph.nodes.keys()].filter((k) => k.startsWith('annotation:'))).toEqual(['annotation:pages'])
  expect(graph.wires.filter((w) => w.to === 'annotation:pages').map((w) => w.from)).toEqual([
    'agent:scribe',
    'agent:second',
  ])
  position(support, 'annotation:pages', { x: 180, y: 90 })
  expect(readings[3]).toMatchObject({ x: 180, y: 900, agentId: 'second' })
  removeStation(support, 'annotation:pages')
  expect(stations(workspace, support).locations['annotation:clicks']).toEqual({ x: 180, y: 90 })
  removeStation(support, 'annotation:clicks')
  removeStation(support, 'annotation:leads')
  expect(readLayout(support).annotations[0]).not.toHaveProperty('groupId')
})
