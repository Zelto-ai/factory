import { expect, test as base, type Page } from '@playwright/test'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import type { CanvasComment } from '../src/graph'

const binary = resolve(process.env.FACTORY_BINARY ?? '../target/debug/factory')
const test = base.extend<{ studio: Page }>({
  studio: async ({ page }, use, info) => {
    const cwd = info.outputPath('diagram')
    mkdirSync(cwd, { recursive: true })
    const env = { PATH: cwd, HOME: cwd }
    execFileSync(binary, ['init'], { cwd, env })
    const server = spawn(binary, ['serve', '--local-no-auth', '--port', '0'], { cwd, env })
    const done = once(server, 'exit')
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    try {
      const [line] = await once(createInterface({ input: server.stderr }), 'line')
      const url = line.split(' ').at(-1)
      await page.goto(url + '/#workspace=studio&factory=support')
      await expect(page.getByTestId('rf__node-agent:writer')).toBeVisible()
      await use(page)
      expect(errors).toEqual([])
    } finally {
      server.kill()
      await done
    }
  },
})
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const form = (p: Page) => p.getByRole('textbox', { name: 'Comment', exact: true })
async function saved(p: Page): Promise<CanvasComment[]> {
  const state = await (await p.request.get(new URL('/api/v1/state', p.url()).href)).json()
  return state.config.workspaces[0].factories[0].layout.comments ?? []
}

test('a node comment moves with its agent, survives reload and supports review and undo', async ({
  studio: p,
}) => {
  const agent = p.getByTestId('rf__node-agent:writer')
  await agent.press('Enter')
  await expect(button(p, 'Close panel')).toBeVisible()
  await button(p, 'Add comment (C)').click()
  await agent.click({ position: { x: 18, y: 22 } })
  await expect(p.getByRole('dialog')).toContainText('Spec writer')
  await form(p).fill('  Please add one example.  ')
  await form(p).press('Control+Enter')
  const pin = button(p, 'Comment 1')
  await expect(pin).toBeEnabled()
  const [comment] = await saved(p)
  expect(comment).toMatchObject({
    target: 'agent:writer',
    text: 'Please add one example.',
    resolved: false,
  })
  expect(comment.id).toMatch(/^[a-z0-9_-]{1,96}$/)
  expect(comment.author).toBeTruthy()
  expect(comment.created).toBeGreaterThan(0)
  const before = await pin.boundingBox()
  const nodeBefore = await agent.boundingBox()
  await agent.press('Shift+ArrowRight')
  await expect.poll(async () => (await pin.boundingBox())!.x - before!.x).toBeGreaterThan(5)
  expect((await pin.boundingBox())!.x - before!.x).toBeCloseTo(
    (await agent.boundingBox())!.x - nodeBefore!.x,
    0,
  )
  expect((await saved(p))[0]).toEqual(comment)

  await p.reload()
  await pin.click()
  await expect(p.getByRole('complementary', { name: 'Diagram comments' })).toContainText(comment.text)
  await button(p, 'Edit comment').click()
  await form(p).fill('Use an invoice example.')
  await button(p, 'Save changes').click()
  await expect(pin).toHaveAttribute('title', 'Use an invoice example.')
  await button(p, 'Resolve comment').click()
  await expect(pin).toHaveCount(0)
  await button(p, 'Resolved 1').click()
  await button(p, 'Reopen comment').click()
  await expect(pin).toBeVisible()
  await button(p, 'Open 1').click()
  p.once('dialog', (dialog) => dialog.accept())
  await button(p, 'Delete comment').click()
  await expect(pin).toHaveCount(0)
  await button(p, 'Undo').click()
  await expect(pin).toBeVisible()
  expect((await saved(p))[0]).toEqual({ ...comment, text: 'Use an invoice example.' })
})

test('placement intercepts node controls, permits free pins and respects viewer access', async ({
  studio: p,
}) => {
  await button(p, 'Add comment (C)').click()
  await button(p, 'New task in Support inbox').click()
  await expect(p.getByRole('dialog')).toContainText('Support inbox')
  await form(p).fill('Check this channel')
  await button(p, 'Post comment').click()
  await expect(button(p, 'Comment 1')).toBeEnabled()
  await button(p, 'Add comment (C)').click()
  await p.locator('.react-flow__pane').click({ position: { x: 56, y: 115 } })
  await form(p).fill('  ')
  await expect(button(p, 'Post comment')).toBeDisabled()
  await form(p).fill('a'.repeat(4001))
  await expect(button(p, 'Post comment')).toBeDisabled()
  await form(p).fill('Try a second path')
  await button(p, 'Post comment').click()
  await expect(button(p, 'Comment 2')).toBeEnabled()
  const pins = await saved(p)
  expect(pins[0].target).toBe('board:inbox')
  expect(pins[1].target).toBeUndefined()
  await p.route('**/api/v1/session', (route) =>
    route.fulfill({
      json: {
        initialized: true,
        local: false,
        user: {
          id: 'reader',
          name: 'Reader',
          email: 'reader@example.invalid',
          owner: false,
          roles: { studio: 'viewer' },
        },
      },
    }),
  )
  await p.reload()
  await expect(button(p, 'Add comment (C)')).toHaveCount(0)
  await button(p, 'Comments').click()
  await expect(p.getByText('Try a second path')).toBeVisible()
  for (const name of ['Edit comment', 'Resolve comment', 'Delete comment', 'Ask agent'])
    await expect(button(p, name)).toHaveCount(0)
})

test('comment composer fits a small screen and Escape leaves the diagram unchanged', async ({
  studio: p,
}) => {
  await p.setViewportSize({ width: 320, height: 740 })
  await button(p, 'Add comment (C)').click()
  await p.locator('.react-flow__pane').click({ position: { x: 28, y: 114 } })
  await form(p).fill('Cancel me')
  const dialog = p.getByRole('dialog', { name: 'Add comment' })
  const box = await dialog.boundingBox()
  expect(box!.x).toBeGreaterThanOrEqual(0)
  expect(box!.x + box!.width).toBeLessThanOrEqual(320)
  await form(p).press('Escape')
  await expect(dialog).toHaveCount(0)
  expect(await saved(p)).toEqual([])
  await button(p, 'Add comment (C)').click()
  await p.locator('.react-flow__pane').click({ position: { x: 28, y: 114 } })
  await form(p).fill('Keep me')
  await button(p, 'Post comment').click()
  await expect(button(p, 'Comments')).toBeVisible()
  const bar = p.getByRole('group', { name: 'Canvas tools' })
  expect(await bar.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await button(p, 'Comments').click()
  await expect(p.getByText('Keep me')).toBeVisible()
})

test('annotation pins retain external metadata and protect a draft from concurrent edits', async ({
  studio: p,
}) => {
  await button(p, 'Add comment (C)').click()
  await p.getByTestId('rf__node-annotation:start').click()
  await form(p).fill('Revise this note')
  await button(p, 'Post comment').click()
  await button(p, 'Comment 1').click()
  await button(p, 'Edit comment').click()
  await form(p).fill('My unsaved version')
  const origin = new URL(p.url()).origin
  const { config: base } = await (await p.request.get(origin + '/api/v1/state')).json()
  const config = structuredClone(base)
  const layout = config.workspaces[0].factories[0].layout
  expect(layout.comments[0].target).toBe('annotation:start')
  layout.comments[0].text = 'Collaborator revision'
  layout.comments[0].external = { number: 42 }
  layout.annotations = []
  const response = await p.request.post(origin + '/api/v1/command', {
    data: { action: 'save', base, config },
  })
  expect(response.ok()).toBe(true)
  await expect(p.getByRole('alert').filter({ hasText: 'The diagram changed' })).toBeVisible()
  await expect(form(p)).toHaveValue('My unsaved version')
  await expect(button(p, 'Save changes')).toBeDisabled()
  await button(p, 'Cancel').click()
  await expect(p.getByText('Collaborator revision')).toBeVisible()
  await expect(button(p, 'Comment 1')).toHaveCount(0)
  await button(p, 'Edit comment').click()
  await expect(form(p)).toBeInViewport()
  await form(p).fill('Keep this even after removing the note')
  await button(p, 'Save changes').click()
  await expect(p.getByText('Keep this even after removing the note')).toBeVisible()
  expect((await saved(p))[0]).toEqual({
    ...layout.comments[0],
    text: 'Keep this even after removing the note',
  })
})
test('drag a free comment onto an agent and undo its reattachment', async ({ studio: p }) => {
  await p.keyboard.press('c')
  await p.locator('.react-flow__pane').click({ position: { x: 73, y: 154 } })
  await form(p).fill('Review routing')
  await form(p).press('Enter')
  const pin = button(p, 'Comment 1')
  await expect(pin).toBeEnabled()
  const start = (await pin.boundingBox())!
  const node = (await p.getByTestId('rf__node-agent:writer').boundingBox())!
  await p.mouse.move(start.x + 12, start.y + 12)
  await p.mouse.down()
  await p.mouse.move(node.x + node.width / 2, node.y + node.height / 2, { steps: 20 })
  await p.mouse.up()
  await expect.poll(async () => (await saved(p))[0]?.target).toBe('agent:writer')
  await button(p, 'Undo').click()
  await expect.poll(async () => (await saved(p))[0]?.target).toBeUndefined()
})
