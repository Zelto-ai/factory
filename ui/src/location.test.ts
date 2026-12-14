import { expect, test } from 'vitest'
import type { Config } from './api'
import { selectionFromHash, selectionHash } from './location'

const config: Config = {
  version: 1,
  workspaces: [
    {
      id: 'studio',
      name: 'Studio',
      boards: [],
      factories: [{ id: 'support', name: 'Support', agents: [], layout: null }],
    },
    { id: 'sandbox', name: 'Sandbox', boards: [], factories: [] },
  ],
}

test('bare entry, explicit workspace and empty factory lists', () => {
  expect(selectionFromHash('', config)).toEqual({ workspace: 'studio', factory: 'support' })
  expect(selectionFromHash('#workspace=studio', config)).toEqual({
    workspace: 'studio',
    factory: 'support',
  })
  expect(selectionHash(selectionFromHash('#workspace=sandbox', config))).toBe('#workspace=sandbox')
})
test('stale URLs stay distinct from the active workspace', () => {
  for (const hash of [
    '#workspace=old',
    '#workspace=sandbox&factory=support',
    '#workspace=studio&factory=deleted',
  ]) {
    expect(selectionHash(selectionFromHash(hash, config))).toEqual(hash)
  }
  expect(selectionFromHash('#workspace=studio&workspace=sandbox', config).workspace).toBe('')
  expect(selectionFromHash('#factory=support', config).workspace).toBe('')
})
