import { expect, test } from 'vitest'
import { imageBytes, fitImage, validImage } from './image'
import { annotationKey, position, readLayout, removeStation } from './graph'
import type { Factory } from './api'

const image = {
  type: 'image' as const,
  id: 'logo',
  x: 31,
  y: -120,
  width: 240,
  height: 160,
  alt: 'Small mark',
  src: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABAQMAAAAl21bKAAAAA1BMVEUAAACnej3aAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==',
}

test('image sizing stays proportional and nonzero at extreme aspect ratios', () => {
  expect(fitImage({ width: 2048, height: 1024 }, 1600, 1600)).toEqual({ width: 1600, height: 800 })
  expect(fitImage({ width: 100, height: 200 }, 300, 220)).toEqual({ width: 110, height: 220 })
  expect(fitImage({ width: 1, height: 8000 }, 300, 220)).toEqual({ width: 1, height: 220 })
})

test('externally authored layouts never render URL, SVG, malformed or oversized image entries', () => {
  expect(validImage(image)).toBe(true)
  for (const src of [
    'https://example.test/s.png',
    '/assets/app-blue.png',
    'data:image/svg+xml;base64,PHN2Zz4=',
    'blob:https://example.test/09',
    'data:image/png;base64,PHN2Zz4=',
    image.src + ' !',
  ])
    expect(validImage({ ...image, src })).toBe(false)
  for (const width of [0, -1, NaN, Infinity, 1601, 23.5])
    expect(validImage({ ...image, width })).toBe(false)
  const src = 'data:image/png;base64,iVBORw0KGgoA' + 'A'.repeat(Math.ceil((imageBytes + 1) / 3) * 4 - 12)
  expect(validImage({ ...image, src })).toBe(false)
})

test('moving an image preserves inline bytes and opaque metadata; deleting it leaves other annotations', () => {
  const note = { type: 'note' as const, id: 'note', x: 0, y: 0, text: 'Keep' }
  const imported = { ...image, external: 'preserved' }
  const factory: Factory = {
    name: 'Test',
    id: 'test',
    agents: [],
    layout: { annotations: [imported, note] },
  }
  const key = annotationKey(image.id)
  position(factory, key, { x: 55.4, y: 102.6 })
  expect(readLayout(factory).annotations).toEqual([
    { ...image, external: 'preserved', x: 55, y: 103 },
    note,
  ])
  removeStation(factory, key)
  expect(readLayout(factory).annotations).toEqual([note])
})
