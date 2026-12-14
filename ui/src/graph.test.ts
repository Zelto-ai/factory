import { describe, expect, test } from 'vitest'
import {
  agentKey,
  arrange,
  boardKey,
  editWire,
  peers,
  position,
  readLayout,
  removeStation,
  stations,
  uniqueId,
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
        approval: true,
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
