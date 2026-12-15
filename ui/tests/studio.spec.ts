import { test as base, expect, type Page } from '@playwright/test'
import { spawn, execFileSync } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'

const binary = resolve(process.env.FACTORY_BINARY ?? '../target/debug/factory')

// Exercise the actual embedded build, API and worker. Every test starts with
// its own demo workspace, no inherited credentials and an ephemeral port.
const test = base.extend<{ studio: Page }>({
  studio: async ({ page }, use, info) => {
    const cwd = info.outputPath('studio')
    mkdirSync(cwd, { recursive: true })
    const env = { PATH: process.env.PATH }
    execFileSync(binary, ['init'], { cwd, env })
    const child = spawn(binary, ['serve', '--port', '0'], { cwd, env })
    const exit = once(child, 'exit')
    const lines = createInterface({ input: child.stderr })
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => {
      if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) errors.push(m.text())
    })
    try {
      const [line] = await Promise.race([once(lines, 'line'), exit])
      const url = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
      if (!url) throw Error('Expected local Factory server, got ' + String(line))
      await page.goto(url)
      await expect(page.locator('header')).toBeVisible()
      await use(page)
      expect(errors).toEqual([])
    } finally {
      child.kill()
      await exit
      lines.close()
    }
  },
})

const button = (page: Page, name: string | RegExp) =>
  page.getByRole('button', { name, exact: typeof name === 'string' })
const inspector = (page: Page) => page.getByRole('complementary')

test('review, revisions and cross-factory handoff', async ({ studio: p }) => {
  await button(p, 'New task').click()
  await p.getByRole('textbox', { name: 'Task' }).fill('Invoice number missing from CSV')
  await button(p, 'Add task').click()
  await expect(p.getByLabel('Review draft')).toHaveValue(/Invoice/)
  await button(p, 'Request changes').click()
  await p.getByLabel('What should change?').fill('Cover custom field names')
  await button(p, 'Send feedback').click()
  await expect(p.getByLabel('Review draft')).toHaveValue(/custom field/)
  await p.getByLabel('Review draft').fill('Approved spec for CSV exports')
  await button(p, 'Approve').click()
  await button(p, /Approved specs.*Engineering/).click()
  await expect(inspector(p).getByText('Approved spec for CSV exports', { exact: true })).toBeVisible()
  await button(p, /Resolved.*Queued/).click()
  await expect(
    inspector(p)
      .getByText(/Simulated fix/)
      .first(),
  ).toBeVisible()
  await button(p, 'Close panel').click()
  await button(p, 'Workspace Studio').click()
  await button(p, 'Sandbox').click()
  await button(p, 'Activity').click()
  await expect(inspector(p).getByText('No tasks here yet')).toBeVisible()
})

test('command palette, custom schedule, webhook, pause and persistence', async ({ studio: p }) => {
  await button(p, 'Commands').click()
  await p.getByRole('combobox', { name: 'Search commands' }).fill('Edit Spec writer')
  await p.keyboard.press('Enter')
  await button(p, /Triggers/).click()
  await button(p, /Schedule.*Paused/).click()
  await p.getByLabel('Repeat').selectOption({ label: 'Custom cron' })
  await p.getByLabel('Cron expression').fill('*/20 * * * *')
  await expect(p.getByText(/Preview ·/)).toBeVisible()
  await p.getByRole('switch', { name: 'Enable schedule' }).check()
  await button(p, /Webhook.*ticket/).click()
  await expect(p.getByText(/hooks\/studio\/ticket/)).toBeVisible()
  await p.getByLabel('Signing secret variable').fill('FACTORY_HOOK_TICKET_TEST')
  await button(p, 'Save agent').click()
  await expect(inspector(p)).toHaveCount(0)
  await button(p, 'Pause workspace').click()
  await expect(button(p, 'Resume workspace')).toBeVisible()
  await p.reload()
  await expect(button(p, 'Resume workspace')).toBeVisible()
  await expect(p.getByText('Every 20 min', { exact: true })).toBeVisible()
  await button(p, 'Resume workspace').click()
  await expect(button(p, 'Pause workspace')).toBeVisible()
})

test('connect via handles, move a station and undo', async ({ studio: p }) => {
  const agent = p.getByTestId('rf__node-agent:writer')
  await expect(agent).toBeVisible()
  const edge = p.getByTestId('rf__edge-board:inbox-agent:writer')
  const line = await edge.locator('.react-flow__edge-interaction').boundingBox()
  if (!line) throw Error('Missing wire')
  await p.mouse.click(line.x + line.width / 2, line.y + line.height / 2)
  await button(p, 'Disconnect').click()
  await expect(edge).toHaveCount(0)
  const source = p.getByTestId('rf__node-board:inbox').locator('[data-handleid="right"]')
  const target = agent.locator('[data-handleid="left"]')
  await expect(inspector(p)).toHaveCount(0)
  await source.hover()
  await source.dragTo(target, { steps: 12 })
  await expect(edge).toBeAttached()
  const box = await agent.boundingBox()
  if (!box) throw Error('Agent is not visible')
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2
  await p.mouse.move(x, y)
  await p.mouse.down()
  await p.mouse.move(x, y - 105, { steps: 10 })
  await p.mouse.up()
  await expect.poll(async () => (await agent.boundingBox())!.y).toBeLessThan(box.y - 70)
  await button(p, 'Undo').click()
  await expect.poll(async () => (await agent.boundingBox())!.y).toBeCloseTo(box.y, 0)
})

test('create a factory, attach a shared board, edit a manual agent and annotate', async ({ studio: p }) => {
  await button(p, 'New factory').click()
  await p.getByRole('textbox', { name: 'Name' }).fill('Resolution desk')
  await button(p, 'Create factory').click()
  await button(p, 'Add board').click()
  await inspector(p).getByRole('button', { name: 'Resolved', exact: true }).click()
  await expect(p.getByTestId('rf__node-board:resolved')).toBeVisible()
  await expect(inspector(p).getByRole('button', { name: 'Engineering' })).toBeVisible()
  await button(p, 'Close panel').click()
  await button(p, 'Commands').click()
  await p.getByRole('combobox', { name: 'Search commands' }).fill('Add agent Reviewer')
  await p.keyboard.press('Enter')
  await expect(p.getByRole('textbox', { name: 'Name' })).toHaveValue('Reviewer')
  await button(p, 'Create agent').click()
  await p.getByLabel('Provider').selectOption('manual')
  await button(p, 'Boards').click()
  const watch = inspector(p).getByRole('button', { name: 'Resolved', exact: true }).first()
  await watch.click()
  await expect(watch).toHaveAttribute('aria-pressed', 'true')
  await button(p, 'Save agent').click()
  await expect(button(p, 'Save agent')).toHaveCount(0)
  await expect(p.getByTestId('rf__edge-board:resolved-agent:reviewer')).toBeAttached()
  await button(p, 'Sticky note (N)').click()
  await p.locator('.canvas').click({ position: { x: 165, y: 185 } })
  await p.getByLabel('Annotation text').fill('Double-check the export')
  await button(p, 'Save note').click()
  // The textarea also contains the draft text until the asynchronous save
  // finishes. Wait for the saved canvas node before opening another panel.
  await expect(inspector(p)).toHaveCount(0)
  await expect(p.locator('.canvas').getByText('Double-check the export')).toBeVisible()
  await button(p, 'New task in Resolved').click()
  await p.getByRole('textbox', { name: 'Task' }).fill('Check reporting')
  await button(p, 'Add task').click()
  await p.getByLabel('Your answer').fill('All good')
  await button(p, 'Submit answer').click()
  await expect(inspector(p).getByText('Completed', { exact: true })).toBeVisible()
})

test('phone task targets, simulation and zero side effects', async ({ studio: p }) => {
  await p.setViewportSize({ width: 390, height: 844 })
  await expect(p.getByRole('navigation')).toHaveCount(0)
  await button(p, 'Add task to Support inbox').click()
  await button(p, 'Direct run').click()
  await p.getByRole('textbox', { name: 'Task' }).fill('Preview a spec')
  await button(p, 'Simulate').click()
  await expect(inspector(p).getByText(/Customer report/)).toBeVisible()
  await button(p, 'Toggle sidebar').click()
  p.once('dialog', (d) => d.accept())
  await button(p, 'Activity').click()
  await expect(p.getByText('No tasks here yet')).toBeVisible()
})

test('validate and save workspace JSON with unknown layout metadata', async ({ studio: p }) => {
  await button(p, 'Workspace Studio').click()
  await button(p, 'Workspace definition').click()
  const editor = p.getByRole('textbox', { name: 'Workspace JSON' })
  const json = JSON.parse(await editor.inputValue())
  json.factories[0].layout.external = { theme: 'draft' }
  json.factories[0].agents[0].outputs = ['missing']
  await editor.fill(JSON.stringify(json))
  await button(p, 'Validate').click()
  await expect(p.getByRole('alert')).toContainText(/missing/)
  json.factories[0].agents[0].outputs = ['specs']
  json.name = 'Studio 2'
  await editor.fill(JSON.stringify(json))
  await button(p, 'Validate').click()
  await expect(p.getByText('Workspace definition is valid')).toBeVisible()
  await button(p, 'Save definition').click()
  await button(p, 'Workspace Studio 2').click()
  await button(p, 'Workspace definition').click()
  await expect(editor).toHaveValue(/"theme": "draft"/)
  const event = p.waitForEvent('download')
  await button(p, /Download full configuration schema/).click()
  expect((await event).suggestedFilename()).toBe('factory.schema.json')
})

test('freehand drawing survives refresh and deletion can be undone', async ({ studio: p }) => {
  await button(p, 'Draw (P)').click()
  const box = await p.locator('.sketch').boundingBox()
  if (!box) throw Error('Drawing overlay not visible')
  const x = box.x + box.width / 2,
    y = box.y + 170
  await p.mouse.move(x, y)
  await p.mouse.down()
  await p.mouse.move(x + 100, y + 24, { steps: 15 })
  await p.mouse.up()
  await expect(p.locator('.drawing')).toHaveCount(1)
  await p.reload()
  const drawing = p.getByRole('group', { name: 'Drawing' })
  await expect(drawing).toBeVisible()
  await drawing.click()
  await button(p, 'Delete').click()
  await expect(drawing).toHaveCount(0)
  await button(p, 'Undo').click()
  await expect(drawing).toBeVisible()
})

test('trigger badges open the correct editor and new Slack intake starts paused', async ({ studio: p }) => {
  await button(p, 'Edit webhook trigger ticket').click()
  await expect(p.getByLabel('Signing secret variable')).toHaveValue('FACTORY_HOOK_TICKET')
  await button(p, 'Slack').click()
  await p.getByLabel('Slack channel ID').fill('C01234567')
  await expect(p.getByRole('switch', { name: 'Enable slack' })).not.toBeChecked()
  await button(p, 'Save agent').click()
  await expect(button(p, 'Edit slack trigger writer-slack')).toBeVisible()
})
