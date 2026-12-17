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

test('owner home opens Chat, while explicit canvas bookmarks and member home keep their factory', () => {
  expect(selectionHash(selectionFromHash('', config, true))).toBe('#workspace=studio&page=chat')
  expect(selectionHash(selectionFromHash('', config, false))).toBe('#workspace=studio&factory=support')
  expect(selectionFromHash('#workspace=studio', config, true)).toEqual({
    workspace: 'studio',
    factory: 'support',
  })
  expect(selectionFromHash('#workspace=studio&factory=support', config, true)).toEqual({
    workspace: 'studio',
    factory: 'support',
  })
  expect(selectionFromHash('', { version: 1, workspaces: [] }, true)).toEqual({ workspace: '' })
})

test('private thread links are workspace-scoped, survive encoding and never open Chat for members', () => {
  const url = '#workspace=studio&page=chat&thread=editorial%2F1%26x'
  expect(selectionFromHash(url, config, true)).toEqual({
    workspace: 'studio',
    page: 'chat',
    thread: 'editorial/1&x',
  })
  expect(selectionHash(selectionFromHash(url, config, true))).toBe(url)
  expect(selectionHash(selectionFromHash(url, config, false))).toBe('#workspace=studio&factory=support')
  expect(selectionHash(selectionFromHash('#workspace=missing&page=chat&thread=1', config, true))).toBe(
    '#workspace=missing&page=chat&thread=1',
  )
  for (const invalid of ['#page=chat&thread=1', url + '&thread=2', url + '&page=settings'])
    expect(selectionFromHash(invalid, config, true).workspace).toBe('')
  expect(selectionHash({ workspace: 'studio', factory: 'support', thread: 'private' })).toBe(
    '#workspace=studio&factory=support',
  )
})

test('workspace pages only carry their own parameters', () => {
  for (const page of [
    'doctor',
    'activity',
    'members',
    'settings',
    'definition',
    't3',
    'updates',
    'cursor',
    'orca',
    'hermes',
    'pi',
  ]) {
    const url = '#workspace=studio&page=' + page
    expect(
      selectionHash(selectionFromHash(url + '&factory=old&thread=private&channel=inbox', config)),
    ).toBe(url)
    expect(selectionHash(selectionFromHash(url + '&status=unknown', config))).toBe(url)
  }
  const filtered = '#workspace=studio&page=activity&status=review'
  expect(selectionHash(selectionFromHash(filtered, config))).toBe(filtered)
  expect(selectionFromHash(filtered + '&status=failed', config).workspace).toBe('')
})

test('getting started keeps the workspace on refresh and only opens for the owner', () => {
  for (const page of ['welcome', 'agents-setup', 'bring-work']) {
    const hash = '#workspace=studio&page=' + page
    expect(selectionHash(selectionFromHash(hash, config, true))).toBe(hash)
    expect(selectionFromHash(hash, config, false)).toEqual({ workspace: 'studio', factory: 'support' })
  }
})
