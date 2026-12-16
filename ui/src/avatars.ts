import type { Factory } from './api'

export const faces = {
  gable: 'M2 12Q2 8 5 6.5L10 3.5Q12 2.3 12 5V7L19 3Q22 1.5 22 5V14Q22 21 15 21H9Q2 21 2 14Z',
  shift:
    'M3 11H21V14Q21 21.5 12 21.5T3 14Z M2 9.5Q.5 9.5 1.5 8L3 7Q4 2 11 2H13Q20 2 21 7L22.5 8Q23.5 9.5 22 9.5Z',
  ridge: 'M2 12Q2 9 4 7L10 2.5Q12 1 14 2.5L20 7Q22 9 22 12V16Q22 21 17 21H7Q2 21 2 16Z',
  pip: 'M1.5 13C1.5 7 5 3 12 3s10.5 4 10.5 10c0 6-4.5 8-10.5 8S1.5 19 1.5 13Z',
  forge: 'M2 10Q2 6 6 6H15V2H20V7Q22 8 22 11V17Q22 21 18 21H6Q2 21 2 17Z',
  bud: 'M2 14Q2 6.5 12 6.5T22 14Q22 22 12 22T2 14Z M11 5C11 2 14 0 18 1Q17 5 11 5Z',
  scout: 'M2 5Q2 2 5 4L9 7H15L19 4Q22 2 22 5V14Q22 21 12 21T2 14Z',
  tuck: 'M2 12C2 6 6 2.5 12 2.5S22 6 22 12V20Q22 22 20 21L16.5 19.6Q14 21 11 21Q2 21 2 12Z',
}
export const colors = {
  Mint: '#86f8cf',
  Sky: '#8ccaff',
  Lilac: '#c0acff',
  Rose: '#ffa6d8',
  Coral: '#ff9c88',
  Gold: '#ffd378',
  Lime: '#c4ee85',
}
export type Face = keyof typeof faces
export type Avatar = { icon: Face; color: string }
export const defaultAvatar: Avatar = { icon: 'gable', color: colors.Mint }
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
export function readAvatar(factory: Factory, id: string): Avatar {
  const map = factory.layout?.agentAvatars
  const entry = record(map) && Object.hasOwn(map, id) ? map[id] : undefined
  if (!record(entry)) return defaultAvatar
  const { icon, color } = entry
  return {
    icon: typeof icon === 'string' && Object.hasOwn(faces, icon) ? (icon as Face) : defaultAvatar.icon,
    color:
      typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color)
        ? color.toLowerCase()
        : defaultAvatar.color,
  }
}

const presets = (Object.keys(faces) as Face[]).flatMap((icon) =>
  Object.values(colors).map((color) => ({ icon, color })),
)

export function randomAvatar(factory: Factory): Avatar {
  const counts = new Map<Face, number>()
  const used = new Set(
    factory.agents.map(({ id }) => {
      const { icon, color } = readAvatar(factory, id)
      counts.set(icon, (counts.get(icon) ?? 0) + 1)
      return icon + color
    }),
  )
  const unused = presets.filter(({ icon, color }) => !used.has(icon + color))
  const pool = unused.length ? unused : presets
  const frequency = ({ icon }: Avatar) => counts.get(icon) ?? 0
  const minimum = Math.min(...pool.map(frequency))
  const choices = pool.filter((avatar) => frequency(avatar) === minimum)
  return choices[Math.floor(Math.random() * choices.length)]
}

export function saveAvatar(factory: Factory, id: string, avatar: Avatar, { create = false } = {}) {
  const previous = readAvatar(factory, id)
  if (!create && previous.icon === avatar.icon && previous.color === avatar.color) return
  const layout = (factory.layout ??= {})
  const map = (layout.agentAvatars ??= {})
  if (!record(map)) throw Error('Expected an agentAvatars object in the factory layout.')
  const old = map[id]
  const entry = record(old) ? { ...old } : {}
  if (create || previous.icon !== avatar.icon) entry.icon = avatar.icon
  if (create || previous.color !== avatar.color) entry.color = avatar.color
  layout.agentAvatars = { ...map, [id]: entry }
}
