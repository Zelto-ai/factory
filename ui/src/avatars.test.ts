import { expect, test } from 'vitest'
import type { Factory } from './api'
import { colors, defaultAvatar, faces, randomAvatar, readAvatar, saveAvatar } from './avatars'
import { agentKey, removeStation } from './graph'

function factory(): Factory {
  return { id: 'support', name: 'Support', agents: [], layout: null }
}

test('appearance is scoped to the factory and removed with the agent', () => {
  const first = factory()
  const second = factory()
  saveAvatar(first, 'writer', defaultAvatar)
  expect(first.layout).toBeNull()
  const custom = { icon: 'ridge', color: '#123456' } as const
  saveAvatar(first, 'writer', custom)
  saveAvatar(first, 'reviewer', custom)
  expect(readAvatar(first, 'writer')).toEqual(custom)
  expect(readAvatar(second, 'writer')).toEqual(defaultAvatar)
  removeStation(first, agentKey('writer'))
  expect(readAvatar(first, 'writer')).toEqual(defaultAvatar)
  expect(readAvatar(first, 'reviewer')).toEqual(custom)
})

test('unknown fields survive edits and untrusted appearance values fall back independently', () => {
  const f = factory()
  f.layout = {
    agentAvatars: {
      writer: { icon: 'future', color: '#AABBCC', extra: 23 },
      editor: { icon: 'constructor', color: 'url(example)' },
    },
  }
  expect(readAvatar(f, 'editor')).toEqual(defaultAvatar)
  expect(readAvatar(f, 'writer')).toEqual({ icon: 'gable', color: '#aabbcc' })
  saveAvatar(f, 'writer', { icon: 'gable', color: '#223344' })
  expect(f.layout.agentAvatars?.writer).toEqual({ icon: 'future', color: '#223344', extra: 23 })
})

test('new faces avoid used combinations until the factory exhausts the palette', () => {
  const f = factory()
  const used = new Set<string>()
  const characters = new Set<string>()
  const count = Object.keys(faces).length * Object.keys(colors).length
  for (let i = 0; i < count; i++) {
    const avatar = randomAvatar(f)
    const id = 'agent-' + i
    expect(used.has(avatar.icon + avatar.color)).toBe(false)
    used.add(avatar.icon + avatar.color)
    characters.add(avatar.icon)
    expect(characters.size).toBe(Math.min(i + 1, Object.keys(faces).length))
    f.agents.push({
      id,
      name: id,
      provider: 'mock',
      enabled: true,
      watches: [],
      outputs: [],
      triggers: [],
      instructions: '',
      repo: '',
      model: '',
      environment: '',
    })
    saveAvatar(f, id, avatar, { create: true })
    expect(f.layout?.agentAvatars?.[id]).toEqual(avatar)
    expect(readAvatar(f, id)).toEqual(avatar)
  }
  const extra = randomAvatar(f)
  expect(used.has(extra.icon + extra.color)).toBe(true)
})
