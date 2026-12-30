import { test as base, expect, type Page } from '@playwright/test'
import { DatabaseSync } from 'node:sqlite'
import { spawn, execFileSync } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHmac, randomUUID } from 'node:crypto'
import { resolve } from 'node:path'

const hookSecret = randomUUID()
const binary = resolve(process.env.FACTORY_BINARY ?? '../target/debug/factory')

// Exercise the actual embedded build, API and worker. Every test starts with
// its own demo workspace, no inherited credentials and an ephemeral port.
const test = base.extend<{ studio: Page }>({
  studio: async ({ page }, use, info) => {
    const cwd = info.outputPath('studio')
    mkdirSync(cwd, { recursive: true })
    const env = { HOME: cwd, PATH: process.env.PATH, FACTORY_HOOK_INBOX_WEBHOOK: hookSecret }
    execFileSync(binary, ['init'], { cwd, env })
    const child = spawn(binary, ['serve', '--local-no-auth', '--port', '0'], { cwd, env })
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
      await page.goto(url + '/#workspace=studio&factory=support')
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

async function taskHistory(p: Page) {
  await p.keyboard.press('Control+k')
  await p.getByRole('combobox', { name: 'Search commands' }).fill('Task history')
  await p.keyboard.press('Enter')
}

const button = (page: Page, name: string | RegExp) =>
  page.getByRole('button', { name, exact: typeof name === 'string' })
const inspector = (page: Page) => page.getByRole('complementary')
async function choose(page: Page, field: string, name: string) {
  await page.getByRole('combobox', { name: field, exact: true }).click()
  await page.getByRole('option', { name, exact: true }).click()
}

test('a hidden editor loads the first snapshot before the window is shown', async ({ studio: p }) => {
  await p.addInitScript(() => Object.defineProperty(document, 'hidden', { value: true }))
  await p.reload()
  await expect(button(p, 'New task in Support inbox')).toBeVisible()
})

test('the web app offers installation and recovers from an offline launch', async ({ studio: p }) => {
  const origin = new URL(p.url()).origin
  const manifestPath = '/manifest.webmanifest'
  await expect(p.locator('link[rel="manifest"]')).toHaveAttribute('href', manifestPath)
  const response = await p.request.get(origin + manifestPath)
  expect(response.ok()).toBe(true)
  expect(response.headers()['content-type']).toBe('application/manifest+json')
  const manifest = await response.json()
  expect(manifest).toMatchObject({ name: 'Factory', start_url: '/', scope: '/', display: 'standalone' })
  expect(manifest.icons.map((icon: { sizes: string }) => icon.sizes)).toEqual(['192x192', '512x512'])
  for (const { src, sizes } of manifest.icons) {
    const icon = await p.request.get(origin + src)
    expect(icon.ok()).toBe(true)
    const png = await icon.body()
    expect(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`).toBe(sizes)
  }

  await expect.poll(() => p.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true)
  expect(await p.evaluate(async () => (await fetch('/api/v1/state')).ok)).toBe(true)
  const cachedPaths = await p.evaluate(async () => {
    const entries = await Promise.all(
      (await caches.keys()).map(async (key) => (await caches.open(key)).keys()),
    )
    return entries.flat().map((request) => new URL(request.url).pathname)
  })
  expect(cachedPaths).toEqual(['/offline.html'])

  await p.context().setOffline(true)
  try {
    await p.reload()
    await expect(p.getByRole('heading', { name: 'Factory is offline' })).toBeVisible()
    expect(
      await p.evaluate(() =>
        fetch('/api/v1/state').then(
          () => true,
          () => false,
        ),
      ),
    ).toBe(false)
  } finally {
    await p.context().setOffline(false)
  }
  await button(p, 'Try again').click()
  await expect(p.locator('header')).toBeVisible()
})

test('channel review, edits and cross-factory handoff', async ({ studio: p }) => {
  await button(p, 'New task').click()
  await p.getByRole('textbox', { name: 'Task' }).fill('Invoice number missing from CSV')
  await button(p, 'Add task').click()
  await button(p, /Approved specs.*Needs review/).click()
  const inbox = p.getByTestId('rf__node-board:inbox')
  await expect(inbox).toContainText('No active tasks')
  await expect(inbox).not.toContainText('Invoice number missing')
  await expect(inbox.locator('.queue-stats')).toHaveCount(0)
  await expect(p.getByLabel('Review draft')).toHaveValue(/Invoice/)
  await p.getByLabel('Review draft').fill('Approved spec for CSV exports')
  await button(p, 'Approve and release').click()
  await expect(inspector(p).getByText('Approved spec for CSV exports', { exact: true })).toBeVisible()
  await button(p, /Resolved.*Delivered/).click()
  await expect(inspector(p).getByText('Delivered', { exact: true })).toBeVisible()
  await expect(inspector(p).getByText(/stays queued/)).toHaveCount(0)
  await expect(inspector(p).getByText('Output', { exact: true })).toBeVisible()
  await expect(
    inspector(p)
      .getByText(/Simulated fix/)
      .first(),
  ).toBeVisible()
  await button(p, 'Send back to agent').click()
  await expect(button(p, 'Send back')).toBeDisabled()
  await p.getByLabel('What should change?').fill('Please include a sample invoice number.')
  await button(p, 'Send back').click()
  await expect(button(p, 'View original run')).toBeVisible()
  await expect(inspector(p).getByText('Completed', { exact: true })).toBeVisible()
  await expect(
    inspector(p)
      .getByText(/Previous draft:/)
      .first(),
  ).toContainText('Please include a sample invoice number.')
  await button(p, 'View original run').click()
  await expect(button(p, /Revision · Completed/)).toBeVisible()
  await button(p, 'Close panel').click()
  await button(p, 'Workspace Studio').click()
  await button(p, 'Sandbox').click()
  await taskHistory(p)
  await expect(p.getByRole('region', { name: 'Activity' }).getByText('No tasks here yet')).toBeVisible()
})

test('command palette, custom schedule, webhook, pause and persistence', async ({ studio: p }) => {
  const commands = button(p, /^Commands/)
  await commands.click()
  await expect(p.getByRole('combobox', { name: 'Search commands' })).toBeFocused()
  await p.keyboard.press('Escape')
  await expect(p.getByRole('dialog', { name: 'Commands' })).toHaveCount(0)
  await expect(commands).toBeFocused()
  await commands.click()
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

test('create a factory, attach a shared board, edit an agent and annotate', async ({ studio: p }) => {
  await button(p, 'New factory').click()
  await p.getByRole('textbox', { name: 'Name' }).fill('Resolution desk')
  await button(p, 'Create factory').click()
  await button(p, 'Add board').click()
  await inspector(p).getByRole('button', { name: 'Resolved', exact: true }).click()
  await expect(p.getByTestId('rf__node-board:resolved')).toBeVisible()
  await expect(inspector(p).getByRole('button', { name: 'Engineering' })).toBeVisible()
  await button(p, 'Close panel').click()
  await button(p, /^Commands/).click()
  await p.getByRole('combobox', { name: 'Search commands' }).fill('Add agent Reviewer')
  await p.keyboard.press('Enter')
  await expect(p.getByRole('textbox', { name: 'Name' })).toHaveValue('Reviewer')
  const selected = p
    .getByRole('dialog', { name: 'New agent' })
    .locator('[aria-label="Agent icon"] [aria-pressed="true"] svg')
  const icon = await selected.getAttribute('data-face')
  const color = await selected.evaluate((el) => getComputedStyle(el).color)
  await button(p, 'Create agent').click()
  const reviewer = p.getByTestId('rf__node-agent:reviewer')
  await expect(reviewer.locator('.agent-provider')).toHaveText('mock')
  await expect(reviewer.locator('.orb svg')).toHaveAttribute('data-face', icon!)
  await expect(reviewer.locator('.orb svg')).toHaveCSS('color', color)
  await p.getByRole('combobox', { name: 'Provider', exact: true }).click()
  await expect(p.getByRole('option', { name: 'manual', exact: true })).toHaveCount(0)
  await p.keyboard.press('Escape')
  await p.getByLabel('Instructions').fill('Checked {{input}}')
  await button(p, 'Boards').click()
  const watch = inspector(p).getByRole('button', { name: 'Watch Resolved', exact: true })
  await watch.click()
  await expect(watch).toHaveAttribute('aria-pressed', 'true')
  await button(p, 'Save agent').click()
  await expect(button(p, 'Save agent')).toHaveCount(0)
  await expect(reviewer.locator('.agent-provider')).toHaveText('mock')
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
  await expect(inspector(p).getByText('Checked Check reporting', { exact: true }).first()).toBeVisible()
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
  await taskHistory(p)
  await expect(p.getByText('No tasks here yet')).toBeVisible()
})

test('validate and save workspace JSON with unknown layout metadata', async ({ studio: p }) => {
  await button(p, 'Workspace Studio').click()
  await expect(button(p, 'New workspace')).toBeVisible()
  await expect(button(p, 'Workspace definition')).toHaveCount(0)
  await expect(button(p, 'Workspace settings')).toHaveCount(0)
  await p.keyboard.press('Escape')
  await button(p, 'Settings').click()
  await button(p, 'Definition').click()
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
  await expect(button(p, 'Workspace Studio 2')).toBeVisible()
  await p.reload()
  await button(p, 'Settings').click()
  await button(p, 'Definition').click()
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
  await expect(button(p, 'Slack')).toHaveCount(0)
  await expect(button(p, 'Schedule')).toBeVisible()
  await expect(button(p, 'Webhook')).toBeVisible()
  await button(p, 'Close panel').click()
  await p
    .getByTestId('rf__node-board:inbox')
    .getByRole('button', { name: 'Support inbox', exact: true })
    .click()
  await button(p, 'Triggers').click()
  await button(p, 'Slack').click()
  await p.getByLabel('Slack channel ID').fill('C01234567')
  await expect(p.getByRole('switch', { name: 'Enable slack' })).not.toBeChecked()
  await button(p, 'Save triggers').click()
  await expect(button(p, 'Edit slack trigger inbox-slack')).toBeVisible()
})

test('a signed event reaches a shared board exactly once, then the agent claims it', async ({
  studio: p,
}) => {
  await button(p, 'Pause workspace').click()
  await p
    .getByTestId('rf__node-board:inbox')
    .getByRole('button', { name: 'Support inbox', exact: true })
    .click()
  await button(p, 'Triggers').click()
  await button(p, 'Webhook').click()
  await expect(p.getByLabel('Signing secret variable')).toHaveValue('FACTORY_HOOK_INBOX_WEBHOOK')
  await p.getByRole('switch', { name: 'Enable webhook' }).check()
  await button(p, 'Save triggers').click()
  await expect(button(p, 'Edit webhook trigger inbox-webhook')).toBeVisible()

  const url = new URL('/hooks/studio/inbox-webhook', p.url()).toString()
  const data = JSON.stringify({ id: 'support-407', text: 'Fix the invoice template' })
  const timestamp = String(Math.floor(Date.now() / 1000))
  const signature = createHmac('sha256', hookSecret)
    .update(timestamp + '.studio.inbox-webhook.' + data)
    .digest('hex')
  const headers = {
    'Content-Type': 'application/json',
    'X-Factory-Timestamp': timestamp,
    'X-Factory-Signature': 'sha256=' + signature,
  }
  const response = await p.request.post(url, { data, headers })
  expect(response.ok()).toBeTruthy()
  const redelivery = await p.request.post(url, { data, headers })
  expect(await redelivery.json()).toEqual(await response.json())
  const task = inspector(p).getByRole('button', { name: /Fix the invoice template/ })
  await expect(task).toHaveCount(1)
  await task.click()
  await expect(
    inspector(p).getByText('Webhook · inbox-webhook', { exact: true }).filter({ visible: true }),
  ).toBeVisible()
  await expect(inspector(p).getByText('Queued', { exact: true })).toBeVisible()
  await button(p, 'Resume workspace').click()
  await button(p, /Approved specs.*Needs review/).click()
  await expect(p.getByLabel('Review draft')).toHaveValue(/Fix the invoice template/)
})

test('schedule on a shared board appears in both factories and validates IDs across agents', async ({
  studio: p,
}) => {
  await p
    .getByTestId('rf__node-board:specs')
    .getByRole('button', { name: 'Approved specs', exact: true })
    .click()
  await button(p, 'Triggers').click()
  await button(p, 'Schedule').click()
  await p.getByLabel('Trigger ID').fill('morning')
  await button(p, 'Save triggers').click()
  await expect(p.getByRole('alert')).toContainText('Duplicate trigger')
  await p.getByLabel('Trigger ID').fill('weekly')
  await p.getByLabel('Repeat').selectOption({ label: 'Mondays at 9 AM' })
  await button(p, 'Save triggers').click()
  await expect(button(p, /Edit schedule trigger weekly/)).toBeVisible()
  await inspector(p).getByRole('button', { name: 'Engineering' }).click()
  await expect(p.getByTestId('rf__node-agent:developer')).toBeVisible()
  await button(p, /Edit schedule trigger weekly/).click()
  await expect(p.getByLabel('Trigger ID')).toHaveValue('weekly')
  await button(p, 'Remove trigger').click()
  await button(p, 'Save triggers').click()
  await expect(button(p, /Edit schedule trigger weekly/)).toHaveCount(0)
})

test('workspace and factory survive reload and stale links never fall through to Studio', async ({
  studio: p,
}) => {
  await button(p, 'Workspace Studio').click()
  await button(p, 'Sandbox').click()
  await expect(p).toHaveURL(/#workspace=sandbox&factory=playground$/)
  await p.reload()
  await expect(button(p, 'Workspace Sandbox')).toBeVisible()
  await button(p, 'New task').click()
  await expect(inspector(p).getByRole('combobox')).toHaveValue('inbox')
  await expect(inspector(p).getByText(/No enabled agent/)).toBeVisible()
  await button(p, 'Close panel').click()
  await p.goBack()
  await expect(button(p, 'Workspace Studio')).toBeVisible()
  const origin = new URL(p.url()).origin
  await p.goto(origin + '/#workspace=removed&factory=support')
  await expect(p.getByRole('heading', { name: 'Workspace unavailable' })).toBeVisible()
  await expect(button(p, 'New task')).toHaveCount(0)
  await p.goto(origin + '/#workspace=sandbox&factory=support')
  await expect(p.getByRole('heading', { name: 'Factory unavailable' })).toBeVisible()
  await p.getByRole('button', { name: /Open Sandbox/ }).click()
  await expect(button(p, 'Workspace Sandbox')).toBeVisible()
})

test('keyboard users can inspect, move, edit and return to canvas nodes', async ({ studio: p }) => {
  const agent = p.getByTestId('rf__node-agent:writer')
  await agent.focus()
  await p.keyboard.press('Enter')
  await expect(inspector(p).getByRole('heading', { name: 'Spec writer' })).toBeFocused()
  await p.keyboard.press('Escape')
  await expect(agent).toBeFocused()
  const old = await agent.boundingBox()
  await p.keyboard.press('Shift+ArrowUp')
  await expect.poll(async () => (await agent.boundingBox())!.y).toBeLessThan(old!.y - 22)
  await expect(button(p, 'Undo')).toBeEnabled()
  await button(p, 'Sticky note (N)').focus()
  await p.keyboard.press('Space')
  await expect(p.getByLabel('Annotation text')).toBeFocused()
  await p.keyboard.press('Escape')
  const wire = p.getByTestId('rf__edge-board:inbox-agent:writer')
  await wire.focus()
  await p.keyboard.press('Enter')
  await expect(button(p, 'Disconnect')).toBeVisible()
})

test('workspace checks are on demand and can be rescanned after a pause', async ({ studio: p }) => {
  const scans: string[] = []
  p.on('request', (request) => {
    if (!request.url().endsWith('/api/v1/command')) return
    const command = request.postDataJSON()
    if (command.action === 'doctor') scans.push(command.workspace)
  })
  await button(p, 'Doctor').click()
  const report = p.getByRole('region', { name: 'Doctor' })
  await expect(report.getByText('Workspace is active.')).toBeVisible()
  await button(p, 'Pause workspace').click()
  await expect(button(p, 'Resume workspace')).toBeVisible()
  expect(scans).toEqual(['studio'])
  await button(p, 'Rescan').click()
  await expect(report.getByRole('region', { name: 'Warnings' })).toContainText('workspace_paused')
  await expect(report.getByText('Workspace is active.')).toHaveCount(0)
  expect(scans).toEqual(['studio', 'studio'])
})

test('phone command palette opens checks and links to a failing trigger', async ({ studio: p }) => {
  await button(p, 'Edit webhook trigger ticket').click()
  await p.getByRole('switch', { name: 'Enable webhook' }).check()
  await button(p, 'Save agent').click()
  await expect(inspector(p)).toHaveCount(0)
  await p.setViewportSize({ width: 390, height: 844 })
  await button(p, 'Commands').click()
  await p.getByRole('combobox', { name: 'Search commands' }).fill('Check workspace')
  await p.keyboard.press('Enter')
  const errors = p.getByRole('region', { name: 'Errors' })
  await expect(errors).toContainText('hook_secret_missing')
  expect(await errors.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
  await errors.getByRole('button', { name: 'trigger/ticket' }).click()
  await expect(p.getByLabel('Signing secret variable')).toHaveValue('FACTORY_HOOK_TICKET')
})

test('a concurrent decision preserves unsent review text without allowing stale approval', async ({
  studio: p,
}) => {
  await button(p, 'New task').click()
  await p.getByRole('textbox', { name: 'Task' }).fill('Invoice export')
  await button(p, 'Add task').click()
  await button(p, /Approved specs.*Needs review/).click()
  await p.getByLabel('Review draft').fill('My unsubmitted fix')
  await button(p, 'Reject').click()
  await p.getByLabel(/Reason for rejection/).fill('Also check the date column')
  const {
    tasks: [task],
  } = await (await p.request.get(new URL(p.url()).origin + '/api/v1/state')).json()
  const response = await p.request.post(new URL(p.url()).origin + '/api/v1/command', {
    data: {
      action: 'reject',
      task: task.id,
      workspace: task.workspace,
      version: task.version,
      text: 'Check refunds',
    },
  })
  expect(response.ok()).toBe(true)
  await expect(p.getByRole('alert').filter({ hasText: 'This task changed' })).toBeVisible()
  await expect(p.getByLabel('Unsent draft', { exact: true })).toHaveValue('My unsubmitted fix')
  await expect(p.getByLabel('Unsent feedback', { exact: true })).toHaveValue('Also check the date column')
  await expect(button(p, 'Confirm rejection')).toHaveCount(0)
  await expect(button(p, 'Approve')).toHaveCount(0)
  p.once('dialog', (dialog) => dialog.dismiss())
  await button(p, 'Discard edits and view latest').click()
  await expect(p.getByLabel('Unsent draft', { exact: true })).toBeVisible()
  p.once('dialog', (dialog) => dialog.accept())
  await button(p, 'Discard edits and view latest').click()
  await expect(inspector(p).getByText('Rejected', { exact: true })).toBeVisible()
  await expect(p.getByLabel('Unsent draft', { exact: true })).toHaveCount(0)
})

test('a retired manual agent stays paused until a provider is chosen and enabled', async ({
  studio: p,
}, info) => {
  const file = info.outputPath('studio', 'factory.yaml')
  writeFileSync(file, readFileSync(file, 'utf8').replace('provider: mock', 'provider: manual'))
  await p.reload()
  const node = p.getByTestId('rf__node-agent:writer')
  await expect(node.locator('.agent-provider')).toHaveText('Set up')
  await expect(button(p, 'Run Spec writer once')).toBeDisabled()
  await node.getByRole('button', { name: 'Spec writer', exact: true }).click()
  const provider = p.getByRole('combobox', { name: 'Provider', exact: true })
  await expect(provider).toHaveText('Choose provider')
  await p.getByRole('combobox', { name: 'Provider', exact: true }).click()
  await expect(p.getByRole('option', { name: 'manual', exact: true })).toHaveCount(0)
  await p.keyboard.press('Escape')
  const enabled = p.getByRole('switch', { name: 'Agent enabled' })
  await expect(enabled).toBeDisabled()
  await p.getByRole('combobox', { name: 'Provider', exact: true }).click()
  await p.getByRole('option', { name: '＋ Add provider', exact: true }).click()
  await button(p, 'Local template').click()
  await expect(enabled).not.toBeChecked()
  await enabled.click()
  await button(p, 'Save agent').click()
  await expect(node.locator('.agent-provider')).toHaveText('mock')
  await p.reload()
  await expect(button(p, 'Run Spec writer once')).toBeEnabled()
})

test('workspace starters default to blank and support can reuse the same board IDs', async ({
  studio: p,
}) => {
  const workspace = button(p, 'Workspace Studio')
  await workspace.click()
  await expect(workspace).toHaveAttribute('aria-expanded', 'true')
  await button(p, 'New workspace').focus()
  await p.keyboard.press('Escape')
  await expect(workspace).toBeFocused()
  await expect(workspace).toHaveAttribute('aria-expanded', 'false')
  await workspace.click()
  await button(p, 'New workspace').click()
  await p.getByRole('textbox', { name: 'Name' }).fill('Prototype')
  const id = p.getByRole('textbox', { name: 'Workspace ID' })
  await expect(id).toHaveAccessibleDescription('Used in commands and links. Choose a permanent ID.')
  await id.fill('studio')
  await expect(id).toHaveAttribute('aria-invalid', 'true')
  await expect(id).toHaveAccessibleDescription('That ID is already in use.')
  await expect(button(p, 'Continue')).toBeDisabled()
  await id.fill('prototype')
  await expect(id).not.toHaveAttribute('aria-invalid', 'true')
  await button(p, 'Continue').click()
  await expect(button(p, /^Blank/)).toHaveAttribute('aria-pressed', 'true')
  await button(p, 'Create workspace').click()
  await expect(p).toHaveURL(/#workspace=prototype&factory=main$/)
  await expect(p.getByRole('heading', { name: 'Build your first connection' })).toBeVisible()
  await expect(button(p, 'New task')).toBeDisabled()

  await button(p, 'Workspace Prototype').click()
  await button(p, 'New workspace').click()
  await p.getByRole('textbox', { name: 'Name' }).fill('Help desk')
  await button(p, 'Continue').click()
  await button(p, /^Support/).click()
  await button(p, 'Create workspace').click()
  await expect(p).toHaveURL(/#workspace=help-desk&factory=support$/)
  await expect(button(p, 'New task in Support inbox')).toBeVisible()
})

test('content starter keeps custom identity, multiline task titles and workspace isolation', async ({
  studio: p,
}) => {
  await button(p, 'Workspace Studio').click()
  await button(p, 'New workspace').click()
  await p.getByRole('textbox', { name: 'Name' }).fill('Weekly show')
  await p.getByRole('textbox', { name: 'Workspace ID' }).fill('podcast')
  await button(p, 'Film').click()
  await button(p, 'Continue').click()
  await button(p, /^Content/).click()
  await button(p, 'Create workspace').click()
  await expect(p).toHaveURL(/#workspace=podcast&factory=research$/)
  await p.reload()
  await expect(button(p, 'Workspace Weekly show')).toBeVisible()
  await expect(p.getByTestId('rf__node-agent:researcher')).toBeVisible()
  await button(p, 'New task in Topics').click()
  await p.getByRole('textbox', { name: 'Task' }).fill('Hook\n\nThree messages about a refund')
  await button(p, 'Add task').click()
  await button(p, /Approved briefs.*Needs review/).click()
  await expect(p.getByLabel('Review draft')).toBeVisible()
  await taskHistory(p)
  await expect(
    p.getByRole('region', { name: 'Activity' }).getByText('Hook Three messages about a refund'),
  ).toBeVisible()
  await button(p, 'Workspace Weekly show').click()
  await button(p, 'Studio').click()
  await expect(p).toHaveURL(/#workspace=studio&page=activity$/)
  await expect(p.getByText('Hook Three messages about a refund')).toHaveCount(0)
  await expect(p.getByRole('region', { name: 'Activity' }).getByText('No tasks here yet')).toBeVisible()
})

test('Factory header uses the full wordmark and a compact Gate mark on phones', async ({ studio: p }) => {
  const logo = p.getByRole('img', { name: 'Factory', exact: true })
  await expect(p).toHaveTitle('Customer support · Factory')
  await expect(p.locator('.react-flow__attribution')).toHaveCount(0)
  for (const [width, file] of [
    [1440, 'factory-dark.svg'],
    [390, 'mark-dark.svg'],
    [320, 'mark-dark.svg'],
  ] as const) {
    await p.setViewportSize({ width, height: 844 })
    await expect
      .poll(() =>
        logo.evaluate((img: HTMLImageElement) => img.naturalWidth > 0 && new URL(img.currentSrc).pathname),
      )
      .toBe('/assets/' + file)
    await expect(logo).toBeVisible()
    expect(await p.locator('header').evaluate((header) => header.scrollWidth <= header.clientWidth)).toBe(
      true,
    )
    await expect(button(p, 'New task')).toBeInViewport()
  }
  const favicon = await p.locator('link[rel="icon"]').getAttribute('href')
  expect(favicon).toBe('/assets/app-blue.svg')
  const icon = await p.request.get(new URL(favicon!, p.url()).href)
  expect(icon.headers()['content-type']).toContain('image/svg+xml')
})

test('phone header anchors the iOS top edge and keeps its controls apart', async ({ studio: p }) => {
  await expect(p.locator('meta[name="apple-mobile-web-app-status-bar-style"]')).toHaveAttribute(
    'content',
    'default',
  )
  const header = p.locator('header')
  for (const width of [440, 390, 360, 320]) {
    await p.setViewportSize({ width, height: 844 })
    for (const page of ['factory=support', 'page=chat', 'page=activity']) {
      await p.evaluate((page) => (location.hash = 'workspace=studio&' + page), page)
      await expect(button(p, page === 'page=chat' ? 'Canvas' : 'New task')).toBeInViewport({ ratio: 1 })
      // iOS 27 blurs an installed app unless an opaque sticky element is hit at the top edge.
      expect(
        await header.evaluate((el) => {
          const { position, backgroundColor } = getComputedStyle(el)
          const { top, width } = el.getBoundingClientRect()
          const edge = document.elementFromPoint(innerWidth / 2, 4)
          return { position, backgroundColor, top, full: width === innerWidth, hit: el.contains(edge) }
        }),
      ).toEqual({ position: 'sticky', backgroundColor: 'rgb(12, 28, 53)', top: 0, full: true, hit: true })
      const gaps = await header.evaluate((el) => {
        const items = [...el.children, ...el.querySelector('.header-end')!.children]
          .filter((item) => !item.matches('.header-end, h1, [popover]') && item.getClientRects().length)
          .map((item) => item.getBoundingClientRect())
          .sort((a, b) => a.left - b.left)
        return items.slice(1).map((item, i) => item.left - items[i].right)
      })
      expect(Math.min(...gaps)).toBeGreaterThanOrEqual(0)
      expect(await header.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    }
  }
})

async function raster(p: Page, format = 'png') {
  const data = await p.evaluate((format) => {
    const canvas = document.createElement('canvas')
    canvas.width = 2000
    canvas.height = 1000
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#fac969'
    ctx.fillRect(100, 100, 1800, 800)
    return canvas.toDataURL('image/' + format).split(',')[1]
  }, format)
  return { name: 'Example.' + format, mimeType: 'image/' + format, buffer: Buffer.from(data, 'base64') }
}

test('image toolbar imports transparent raster, supports resizing, alt text, deletion and undo', async ({
  studio: p,
}) => {
  const file = await raster(p)
  const dialog = p.waitForEvent('filechooser')
  await button(p, 'Add image').click()
  await (await dialog).setFiles(file)
  const image = p.locator('.canvas-image img')
  await expect(image).toHaveAttribute('alt', 'Example')
  await expect(image).toHaveAttribute('width', '300')
  const details = await image.evaluate(async (el: HTMLImageElement) => {
    await el.decode()
    const ctx = document.createElement('canvas').getContext('2d')!
    ctx.drawImage(el, 0, 0)
    return {
      width: el.naturalWidth,
      height: el.naturalHeight,
      alpha: ctx.getImageData(0, 0, 1, 1).data[3],
      bytes: atob(el.src.split(',')[1]).length,
    }
  })
  expect(details).toMatchObject({ width: 1600, height: 800, alpha: 0 })
  expect(details.bytes).toBeLessThanOrEqual(512 * 1024)
  await image.click()
  await p.getByLabel('Alt text').fill('Support workflow sketch')
  await p.getByLabel('Width', { exact: true }).fill('240')
  await button(p, 'Save image').click()
  await expect(image).toHaveAttribute('width', '240')
  await expect(image).toHaveAttribute('height', '120')
  await p.reload()
  await expect(image).toHaveAttribute('alt', 'Support workflow sketch')
  await image.click()
  await button(p, 'Delete image').click()
  await expect(image).toHaveCount(0)
  await button(p, 'Undo').click()
  await expect(image).toHaveAttribute('alt', 'Support workflow sketch')
})

test('dropped JPEG can be dragged and resized from the corner on the canvas', async ({ studio: p }) => {
  const file = await raster(p, 'jpeg')
  const canvas = p.locator('.canvas')
  const drop = await p.evaluateHandle(
    ({ name, mimeType, src }) => {
      const files = new DataTransfer()
      files.items.add(
        new File([Uint8Array.from(atob(src), (c) => c.charCodeAt(0))], name, { type: mimeType }),
      )
      return files
    },
    { name: file.name, mimeType: file.mimeType, src: file.buffer.toString('base64') },
  )
  const rect = (await canvas.boundingBox())!
  const clientX = rect.x + rect.width * 0.59,
    clientY = rect.y + rect.height * 0.25
  await canvas.dispatchEvent('dragover', { dataTransfer: drop, clientX, clientY })
  await expect(p.getByText('Drop an image here')).toBeVisible()
  await canvas.dispatchEvent('drop', { dataTransfer: drop, clientX, clientY })
  const image = canvas.locator('.canvas-image img')
  await expect(image).toBeVisible()
  const before = (await image.boundingBox())!
  expect(before.x + before.width / 2).toBeCloseTo(clientX, -1)
  await p.mouse.move(clientX, clientY)
  await p.mouse.down()
  await p.mouse.move(clientX + 50, clientY + 50, { steps: 10 })
  await p.mouse.up()
  await expect.poll(async () => (await image.boundingBox())!.x).toBeGreaterThan(before.x + 35)
  await expect(button(p, 'Undo')).toBeEnabled()
  const handle = (await button(p, 'Resize image').boundingBox())!
  const x = handle.x + handle.width / 2,
    y = handle.y + handle.height / 2
  await p.mouse.move(x, y)
  await p.mouse.down()
  await p.mouse.move(x + 60, y + 30, { steps: 8 })
  await p.mouse.up()
  // Read one rendered frame after the transient drag preview has cleared.
  await expect(button(p, 'Resize image')).not.toHaveAttribute('style', /left:/)
  await expect(button(p, 'Undo')).toBeEnabled()
  await expect.poll(async () => Number(await image.getAttribute('width'))).toBeGreaterThan(320)
  const [width, height] = await image.evaluate((el) => [
    Number(el.getAttribute('width')),
    Number(el.getAttribute('height')),
  ])
  expect(Math.abs(width - 2 * height)).toBeLessThanOrEqual(1)
  await p.reload()
  await expect(image).toHaveAttribute('width', String(width))
})

test('clipboard image paste ignores editable fields and accepts a local WebP on the canvas', async ({
  studio: p,
}) => {
  const file = await raster(p, 'webp')
  async function paste() {
    await p.evaluate((src) => {
      const files = new DataTransfer()
      files.items.add(
        new File([Uint8Array.from(atob(src), (c) => c.charCodeAt(0))], 'Copy.webp', { type: 'image/webp' }),
      )
      document.activeElement!.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: files, bubbles: true, cancelable: true }),
      )
    }, file.buffer.toString('base64'))
  }
  await button(p, 'New task').click()
  await p.getByRole('textbox', { name: 'Task' }).focus()
  await paste()
  await expect(p.locator('.canvas-image')).toHaveCount(0)
  await button(p, 'Close panel').click()
  await paste()
  await expect(p.locator('.canvas-image img')).toHaveAttribute('alt', 'Copy')
  await expect(p.locator('.canvas-image')).toHaveCount(1)
})

test('mobile image toolbar fits and rejects SVG files disguised as PNG', async ({ studio: p }) => {
  await p.setViewportSize({ width: 320, height: 740 })
  const toolbar = p.getByRole('group', { name: 'Canvas tools' })
  await expect(button(p, 'Add image')).toBeVisible()
  expect(await toolbar.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await p
    .getByLabel('Canvas image file')
    .setInputFiles({ name: 'unsafe.png', mimeType: 'image/png', buffer: Buffer.from('<svg/>') })
  await expect(p.getByRole('alert')).toContainText('Choose a local JPG, PNG or WebP image')
  await expect(p.locator('.canvas-image')).toHaveCount(0)
  await p.getByLabel('Canvas image file').setInputFiles(await raster(p))
  await expect(p.locator('.canvas-image img')).toBeVisible()
})

test('large canvas images are compressed; full YAML reports a recovery path without a phantom image', async ({
  studio: p,
}) => {
  const bytes = await p.evaluate(() => {
    const c = document.createElement('canvas')
    c.width = c.height = 1600
    const ctx = c.getContext('2d')!
    const pixels = ctx.createImageData(c.width, c.height)
    let seed = 123
    for (let n = 0; n < pixels.data.length; n++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      pixels.data[n] = n % 4 === 3 ? 255 : seed >>> 24
    }
    ctx.putImageData(pixels, 0, 0)
    return c.toDataURL('image/jpeg', 0.96).split(',')[1]
  })
  const buffer = Buffer.from(bytes, 'base64')
  expect(buffer.length).toBeGreaterThan(512 * 1024)
  const field = p.getByLabel('Canvas image file')
  await field.setInputFiles({ name: 'Texture.jpg', mimeType: 'image/jpeg', buffer })
  const image = p.locator('.canvas-image img')
  await expect(image).toHaveAttribute('alt', 'Texture')
  expect(
    await image.evaluate((el: HTMLImageElement) => atob(el.src.split(',')[1]).length),
  ).toBeLessThanOrEqual(512 * 1024)
  await p.route('**/api/v1/command', (r) =>
    r.fulfill({ status: 400, json: { error: 'Factory definition exceeds 4 MiB.' } }),
  )
  await field.setInputFiles(await raster(p))
  await expect(p.getByRole('alert')).toContainText('Remove an image')
  await expect(image).toHaveCount(1)
  await expect(image).toHaveAttribute('alt', 'Texture')
})

test('viewers can inspect existing images without import or edit controls', async ({ studio: p }) => {
  await p.getByLabel('Canvas image file').setInputFiles(await raster(p))
  const image = p.locator('.canvas-image img')
  await expect(image).toBeVisible()
  await p.route('**/api/v1/session', (route) =>
    route.fulfill({
      json: {
        initialized: true,
        local: false,
        user: {
          id: 'guest',
          name: 'Guest',
          email: 'guest@example.test',
          owner: false,
          roles: { studio: 'viewer' },
        },
      },
    }),
  )
  await p.reload()
  await expect(p.getByText('Read only')).toBeVisible()
  await expect(p.locator('.sidebar [draggable=true]')).toHaveCount(0)
  await expect(button(p, 'Add Resolved to canvas')).toHaveCount(0)
  await expect(button(p, 'Focus Spec writer on canvas')).toHaveCount(1)
  await expect(button(p, 'Add image')).toHaveCount(0)
  await expect(p.getByLabel('Canvas image file')).toHaveCount(0)
  await expect(button(p, 'Resize image')).toHaveCount(0)
  await image.click()
  await expect(inspector(p).getByRole('img', { name: 'Example' })).toBeVisible()
  await expect(button(p, 'Delete image')).toHaveCount(0)
  await expect(p.getByLabel('Alt text')).toHaveCount(0)
})

test('connect modal offers real project commands, scoped prompts and local logos', async ({
  studio: page,
}) => {
  const launch = page.getByRole('button', { name: 'Connect your agent', exact: true })
  const modal = page.getByRole('dialog', { name: 'Connect your agent' })
  await launch.click()
  await expect(modal).toBeVisible()
  await expect(modal.locator('img')).toHaveCount(4)
  await expect(modal.getByRole('button', { name: 'Grok Bot' }).locator('img')).toHaveAttribute(
    'src',
    '/assets/client-grok.png',
  )
  await expect
    .poll(() =>
      modal
        .locator('img')
        .evaluateAll((nodes) => nodes.every((node) => (node as HTMLImageElement).naturalWidth > 0)),
    )
    .toBe(true)
  await expect(launch.locator('img')).toHaveCount(3)
  expect(await launch.locator('span').evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true)
  await expect(modal.getByRole('button', { name: 'Install skill + MCP' })).toBeVisible()
  await modal.getByText('Terminal setup and removal').click()
  await expect(modal.locator('pre').first()).toContainText('connect codex')
  const setup = modal.locator('pre').nth(1)
  await expect(setup).toContainText('codex mcp add factory-')
  await expect(setup).toContainText('--read-only')

  await modal.getByRole('switch').check()
  await expect(setup).not.toContainText('--read-only')
  await modal.getByRole('button', { name: 'Claude Code' }).click()
  await modal.getByText('Terminal setup and removal').click()
  await expect(setup).toContainText('claude mcp add --scope user')
  await expect(setup).toContainText('--read-only')
  await modal.getByRole('button', { name: 'T3 Code' }).click()
  await expect(modal.locator('pre').first()).toContainText('t3_mcp_server_update')
  await expect(modal.locator('pre').first()).toContainText('connect t3')
  await modal.getByRole('button', { name: 'Grok Bot' }).click()
  await expect(modal.getByText('Owner account required')).toBeVisible()
  await expect(modal.getByRole('button', { name: 'Copy private key' })).toHaveCount(0)
  await modal.getByRole('button', { name: 'Other MCP' }).click()
  const { mcpServers } = JSON.parse(await modal.locator('pre').first().innerText())
  expect(Object.values(mcpServers)).toEqual([
    {
      command: binary,
      args: ['mcp', '--config', expect.stringMatching(/studio\/factory.yaml$/), '--read-only'],
    },
  ])
  await page.keyboard.press('Escape')
  await expect(modal).toHaveCount(0)
  await expect(launch).toBeFocused()
  await page.setViewportSize({ width: 390, height: 740 })
  await page.keyboard.press('?')
  await expect(modal).toBeVisible()
  await expect(modal.getByRole('switch')).not.toBeChecked()
  expect(await modal.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true)
  await modal.getByRole('button', { name: 'Close setup' }).click()
  await expect(modal).toHaveCount(0)
})

test('Board sync previews are offline, scoped and require a verified channel before applying', async ({
  studio: p,
}) => {
  await p
    .getByTestId('rf__node-board:inbox')
    .getByRole('button', { name: 'Support inbox', exact: true })
    .click()
  await button(p, 'Sync').click()
  await p.getByLabel('Vercel team').fill('acme')
  await p.getByLabel('Vercel Connect connector').fill('linear/acme')
  await button(p, 'Preview sync').click()
  await expect(p.getByText('Review sync', { exact: true })).toBeVisible()
  await expect(button(p, 'Start sync')).toBeDisabled()
  await expect(p.locator('.board-sync pre')).toContainText('--workspace studio --board inbox')
  await p.getByLabel('Sync from').selectOption('slack')
  await expect(button(p, 'Start sync')).toHaveCount(0)
  await p.getByLabel('Slack channel').fill('#support')
  await button(p, 'Preview sync').click()
  await expect(button(p, 'Request Slack approval')).toBeDisabled()
  await p.getByText('Automatic intake and output').click()
  await p.getByLabel('Promote new messages from').fill('board-sync/slack-TEST')
  await expect(p.locator('.board-sync pre')).toContainText('--sync-source board-sync/slack-TEST')
})

test('Chat and canvas navigation preserve unsent edits when cancelled', async ({ studio: p }) => {
  await p.route('**/api/v1/command', (route) =>
    route.request().postDataJSON()?.action === 'chat'
      ? route.fulfill({ json: { providers: [] } })
      : route.continue(),
  )
  await button(p, 'New task').click()
  const task = p.getByRole('textbox', { name: 'Task', exact: true })
  await task.fill('Keep this task')
  p.once('dialog', (d) => d.dismiss())
  await button(p, 'Chat').click()
  await expect(task).toHaveValue('Keep this task')
  await task.fill('')
  await button(p, 'Chat').click()
  await expect(p).toHaveURL(/#workspace=studio&page=chat$/)
  await p.keyboard.press('Control+k')
  await p.keyboard.press('?')
  await expect(p.getByRole('dialog')).toHaveCount(0)
  await expect(p.locator('.canvas')).toHaveCount(0)
  const message = p.getByRole('textbox', { name: 'Message', exact: true })
  await message.fill('Keep this message')
  p.once('dialog', (d) => d.dismiss())
  await button(p, 'Canvas').click()
  await expect(message).toHaveValue('Keep this message')
  await message.fill('')
  await button(p, 'Workspace Studio').click()
  await button(p, 'Sandbox').click()
  await expect(p).toHaveURL(/#workspace=sandbox&page=chat$/)
  await p.goBack()
  await expect(button(p, 'Workspace Studio')).toBeVisible()
  await p.goForward()
  await expect(button(p, 'Workspace Sandbox')).toBeVisible()
  await button(p, 'Canvas').click()
  await expect(p).toHaveURL(/#workspace=sandbox&factory=playground$/)
})

test('personalize an agent, reload, and restore the default face', async ({ studio: p }) => {
  const writer = p.getByTestId('rf__node-agent:writer').locator('.orb svg')
  await expect(writer).toHaveAttribute('data-face', 'gable')
  await button(p, 'New agent').click()
  await p.getByRole('textbox', { name: 'Name' }).fill('Archivist')
  await button(p, 'Scout').click()
  await button(p, 'Lilac').click()
  await button(p, 'Create agent').click()
  const face = p.getByTestId('rf__node-agent:archivist').locator('.orb svg')
  await expect(face).toHaveAttribute('data-face', 'scout')
  await expect(face).toHaveCSS('color', 'rgb(192, 172, 255)')
  await button(p, 'Shift').click()
  await p.getByLabel('Custom color').fill('#33cc99')
  await button(p, 'Save agent').click()
  await expect(face).toHaveAttribute('data-face', 'shift')
  await p.reload()
  await expect(face).toHaveCSS('color', 'rgb(51, 204, 153)')
  await expect(writer).toHaveAttribute('data-face', 'gable')
  const nav = p.locator('.nav-item').filter({ hasText: 'Archivist' })
  await expect(nav.locator('svg')).toHaveAttribute('data-face', 'shift')
  await button(p, /^Commands/).click()
  const edit = p.getByRole('option', { name: 'Edit Archivist' })
  await expect(edit.locator('svg')).toHaveAttribute('data-face', 'shift')
  await p.keyboard.press('Escape')
  await p.setViewportSize({ width: 390, height: 844 })
  const phone = p.locator('.overview-item').filter({ hasText: 'Archivist' })
  await expect(phone.locator('.agent-icon')).toHaveAttribute('data-face', 'shift')
  await phone.getByRole('button').click()
  await expect(inspector(p).locator('.inspector-head .agent-icon')).toHaveAttribute('data-face', 'shift')
  await button(p, 'Reset appearance').click()
  await button(p, 'Save agent').click()
  await expect(face).toHaveAttribute('data-face', 'gable')
  await expect(face).toHaveCSS('color', 'rgb(134, 248, 207)')
})

async function openBoardSync(page: Page) {
  await page
    .getByTestId('rf__node-board:inbox')
    .getByRole('button', { name: 'Support inbox', exact: true })
    .click()
  await button(page, 'Sync').click()
}

test('Board listener verifies the route, requires review and stops after reload without inventory', async ({
  studio: p,
}) => {
  const address = { workspace: 'studio', board: 'inbox' }
  const operations: Record<string, unknown>[] = []
  let running = false
  let inspections = 0
  const routeData = {
    scope: 'acme',
    remote: 'General',
    channel: 'inbox',
    sync_source: 'board-sync/slack-TEST',
    publish: ['resolved=results'],
  }
  await p.route('**/api/v1/command', async (route) => {
    const { action, request } = route.request().postDataJSON()
    if (action === 'board_sync') {
      if (request.operation === 'inspect') {
        inspections++
        return route.fulfill({
          json: { identity: 'test-operator', channels: ['inbox', 'results'], syncs: [] },
        })
      }
      return route.fulfill({ json: { installed: true, node: true } })
    }
    if (action !== 'listener') return route.continue()
    operations.push(request)
    if (request.operation === 'start') running = true
    if (request.operation === 'stop') running = false
    return route.fulfill({
      json: running
        ? { ...address, ...routeData, running, state: 'running', message: 'Check delivery in Board.' }
        : { ...address, running, state: 'stopped', message: 'Stopped' },
    })
  })
  await openBoardSync(p)
  await p.getByLabel('Vercel team').fill('acme')
  await expect(button(p, 'Review listener')).toBeDisabled()
  await button(p, 'Check channels and syncs').click()
  await expect(button(p, 'Review listener')).toBeEnabled()
  await p.getByLabel('Board channel').fill('unknown')
  await expect(button(p, 'Review listener')).toBeDisabled()
  await p.getByLabel('Board channel').fill('inbox')
  await p.getByText('Automatic intake and output').click()
  await p.getByLabel('Promote new messages from').fill('board-sync/slack-TEST')
  const target = p.getByLabel('Output channel for Resolved')
  await target.fill('inbox')
  await expect(button(p, 'Review listener')).toBeDisabled()
  await target.fill('missing')
  await expect(button(p, 'Review listener')).toBeDisabled()
  await target.fill('results')
  await button(p, 'Review listener').click()
  await expect(p.getByText(/run live agents that use your subscription/)).toBeVisible()
  await expect(p.getByText(/Publish completed text from resolved to results/)).toBeVisible()
  await p.getByLabel('Vercel team').fill('elsewhere')
  await expect(button(p, 'Start listener')).toHaveCount(0)
  await expect(button(p, 'Review listener')).toBeDisabled()
  await p.getByLabel('Vercel team').fill('acme')
  await button(p, 'Check channels and syncs').click()
  await button(p, 'Review listener').click()
  expect(operations.every((r) => r.operation === 'status')).toBe(true)
  await button(p, 'Start listener').click()
  await expect(button(p, 'Stop listener')).toBeVisible()
  await expect(button(p, 'Stop listener')).toBeInViewport()
  expect(operations.filter((r) => r.operation === 'start')).toEqual([
    { operation: 'start', ...address, ...routeData },
  ])
  await p.reload()
  await openBoardSync(p)
  await expect(p.getByText('acme / General / inbox → Support inbox')).toBeVisible()
  await expect(p.getByText('Publishing resolved → results')).toBeVisible()
  expect(inspections).toBe(2)
  await button(p, 'Stop listener').click()
  await expect(button(p, 'Stop listener')).toHaveCount(0)
  await expect(button(p, 'Review listener')).toBeDisabled()
  expect(operations.at(-1)).toEqual({ operation: 'stop', ...address })
  expect(operations.filter((r) => r.operation === 'start')).toHaveLength(1)
})

test('Board listener recovers status independently of Board setup on a phone', async ({ studio: p }) => {
  await p.setViewportSize({ width: 390, height: 844 })
  let first = true
  let stopped = false
  await p.route('**/api/v1/command', async (route) => {
    const { action, request } = route.request().postDataJSON()
    if (action === 'board_sync') return route.fulfill({ json: { installed: false, node: false } })
    if (action !== 'listener') return route.continue()
    if (first) {
      first = false
      return route.fulfill({ status: 503, json: { error: 'Listener unavailable' } })
    }
    if (request.operation === 'stop') stopped = true
    return route.fulfill({
      json: stopped
        ? { state: 'stopped', running: false, message: 'Stopped' }
        : {
            state: 'running',
            running: true,
            message: 'Waiting for work',
            scope: 'acme',
            remote: 'General',
            channel: 'support',
            publish: [],
          },
    })
  })
  await openBoardSync(p)
  await expect(p.getByText('Listener unavailable')).toBeVisible()
  await button(p, 'Check listener status').click()
  await expect(button(p, 'Stop listener')).toBeVisible()
  await button(p, 'Stop listener').click()
  await expect(button(p, 'Stop listener')).toHaveCount(0)
  expect(stopped).toBe(true)
})

test('channel messages, reactions, replies, image attachments, edits and search survive reload', async ({
  studio: p,
}) => {
  await button(p, 'Channels').click()
  const message = p.getByLabel('Message #Support inbox', { exact: true })
  await message.fill('First *release* for QA')
  await message.press('Shift+Enter')
  await message.pressSequentially('Release checklist')
  await message.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  await expect(message).toHaveValue('First *release* for QA\nRelease checklist')
  await expect(p.locator('.room-message').filter({ hasText: 'First release' })).toHaveCount(0)
  await message.press('Enter')
  const root = p.locator('.room-message').filter({ hasText: 'First release' })
  await expect(root.locator('b')).toHaveText('release')
  await root.hover()
  await root.getByRole('button', { name: 'React with thumbs up' }).click()
  await expect(root.getByRole('button', { name: '👍 1' })).toBeVisible()
  await root.hover()
  await root.getByRole('button', { name: 'Message actions' }).click()
  await button(p, 'Pin to channel').click()
  await expect(root.getByText('Pinned to this channel')).toBeVisible()
  await root.hover()
  await root.getByRole('button', { name: 'Reply in thread' }).click()
  const thread = p.getByRole('region', { name: 'Thread', exact: true })
  await thread.getByLabel('Reply in thread', { exact: true }).fill('Ready for the next release')
  await button(p, 'Send reply').click()
  // The composer also contains the reply until the server acknowledges it.
  await expect(thread.getByLabel('Reply in thread', { exact: true })).toHaveValue('')
  await expect(thread.locator('.room-message').getByText('Ready for the next release')).toBeVisible()
  await p.reload()
  await expect(thread.getByText('Ready for the next release')).toBeVisible()
  await button(p, 'Close thread').click()
  await root.hover()
  await root.getByRole('button', { name: 'Message actions' }).click()
  await button(p, 'Edit message').click()
  await p.getByLabel('Edit message').fill('Check the release checklist')
  await button(p, 'Save edit').click()
  await expect(p.getByText('Check the release checklist')).toBeVisible()
  await p.locator('.room-compose input[type=file]').setInputFiles(await raster(p, 'png'))
  await expect(p.getByAltText('Remove image')).toBeVisible()
  await button(p, 'Send message').click()
  await expect(p.getByAltText('Message attachment')).toBeVisible()
  await button(p, 'Pins').click()
  await expect(p.getByText('Check the release checklist')).toBeVisible()
  await expect(p.getByAltText('Message attachment')).toHaveCount(0)
  await p.getByLabel('Search messages').fill('next release')
  await expect(p.getByText('Ready for the next release')).toBeVisible()
  await button(p, 'View thread').click()
  await expect(thread.getByText('Check the release checklist')).toBeVisible()
  await p.setViewportSize({ width: 390, height: 844 })
  await button(p, 'Close thread').click()
  await button(p, 'Toggle sidebar').click()
  await p.locator('.room-nav').filter({ hasText: 'Resolved' }).click()
  await expect(p.getByLabel('Message #Resolved')).toBeVisible()
  expect(await p.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
})

test('the section rail stays put and restores the channel after switching views', async ({ studio: p }) => {
  const rail = p.getByRole('navigation', { name: 'Sections' })
  const position = async () => (await rail.getByRole('button', { name: 'Channels' }).boundingBox())?.x
  const x = await position()
  await button(p, 'Channels').click()
  await p.locator('.room-nav').filter({ hasText: 'Resolved' }).click()
  await p.getByLabel('Message #Resolved').fill('Keep this draft')
  await button(p, 'Chat').click()
  await expect(rail.getByRole('button', { name: 'Chat' })).toHaveAttribute('aria-current', 'page')
  expect(await position()).toBe(x)
  await button(p, 'Toggle sidebar').click()
  await expect(p.locator('.sidebar')).toHaveCount(0)
  await button(p, 'Factories').click()
  await expect(p.locator('.canvas')).toBeVisible()
  await button(p, 'Channels').click()
  await expect(p.getByLabel('Message #Resolved')).toHaveValue('Keep this draft')
  expect(await position()).toBe(x)
})

test('Doctor links to actionable tasks on Activity and preserves history', async ({ studio: p }) => {
  await button(p, 'New task').click()
  await p.getByRole('textbox', { name: 'Task' }).fill('Review the incident')
  await button(p, 'Add task').click()
  await expect(button(p, /Approved specs.*Needs review/)).toBeVisible()
  await button(p, 'Doctor').click()
  await expect(button(p, 'Doctor')).toHaveAttribute('aria-current', 'page')
  await expect(p).toHaveTitle('Doctor · Studio · Factory')
  await expect(p.locator('.canvas, .inspector')).toHaveCount(0)
  await button(p, 'Warnings 1').click()
  await expect(p.getByRole('region', { name: 'Passed' })).toHaveCount(0)
  await button(p, 'Review tasks').click()
  await expect(p).toHaveURL(/#workspace=studio&page=activity&status=review$/)
  await expect(button(p, 'Activity')).toHaveAttribute('aria-current', 'page')
  await expect(p).toHaveTitle('Activity · Studio · Factory')
  await p.reload()
  await expect(p.getByLabel('Filter by status')).toHaveValue('review')
  await expect(p.locator('.canvas, .inspector')).toHaveCount(0)
  await p.getByLabel('Find tasks').fill('no match')
  await expect(p.getByText('No matching tasks')).toBeVisible()
  await p.getByLabel('Find tasks').fill('incident')
  await button(p, /Review the incident.*Needs review/).click()
  await expect(p.getByLabel('Review draft')).toBeVisible()
  await p.keyboard.press('Escape')
  await expect(p.getByLabel('Find tasks')).toHaveValue('incident')
  await p.goBack()
  await expect(p.getByRole('region', { name: 'Doctor' })).toBeVisible()
  await p.goForward()
  await expect(p.getByLabel('Filter by status')).toHaveValue('review')
  await button(p, 'Factories').click()
  await expect(p.getByTestId('rf__node-agent:writer')).toBeVisible()
})

test('Settings rail uses admin pages, protects unsaved changes and retains section navigation', async ({
  studio: p,
}) => {
  const sections = p.getByRole('navigation', { name: 'Sections' })
  await button(p, 'Settings').click()
  await expect(p).toHaveURL(/#workspace=studio&page=settings$/)
  await expect(sections.getByRole('button', { name: 'Settings' })).toHaveAttribute('aria-current', 'page')
  const menu = p.getByRole('navigation', { name: 'Workspace settings' })
  await expect(menu.getByRole('button', { name: 'General' })).toHaveAttribute('aria-current', 'page')
  await p.getByLabel('Workspace name').fill('Test only')
  p.once('dialog', (d) => d.dismiss())
  await button(p, 'Members').click()
  await expect(p.getByLabel('Workspace name')).toHaveValue('Test only')
  p.once('dialog', (d) => d.accept())
  await button(p, 'Members').click()
  await expect(p).toHaveURL(/#workspace=studio&page=members$/)
  await expect(p.getByText(/Sign-in is off/)).toBeVisible()
  await p.goBack()
  const name = p.getByLabel('Workspace name')
  await expect(name).toHaveValue('Studio')
  for (const value of ['First name', 'Final name']) {
    await name.fill(value)
    await button(p, 'Save changes').click()
    await expect(button(p, 'Workspace ' + value)).toBeVisible()
    await expect(button(p, 'Save changes')).toBeDisabled()
    await expect(p).toHaveURL(/#workspace=studio&page=settings$/)
  }
  await button(p, 'Definition').click()
  await expect(p.getByRole('textbox', { name: 'Workspace JSON' })).toHaveValue(/Final name/)
  await expect(p.getByRole('textbox', { name: 'Workspace JSON' })).toBeVisible()
})

test('phone section menu reaches all workspace pages without horizontal overflow', async ({
  studio: p,
}) => {
  await p.setViewportSize({ width: 320, height: 710 })
  for (const page of ['Activity', 'Doctor', 'Settings']) {
    await button(p, 'Toggle sidebar').click()
    await button(p, page).click()
    await expect(p).toHaveURL(new RegExp('page=' + page.toLowerCase() + '$'))
    await expect(p.getByRole('navigation', { name: 'Sections' })).toHaveCount(0)
    const content = p.locator('.report-page, .settings-page')
    expect(await content.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    expect(await p.locator('header').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  }
  await button(p, 'Members').click()
  await expect(p.getByRole('heading', { name: 'Members', exact: true })).toBeVisible()
})

async function currentWorkspace(page: Page) {
  const res = await page.request.get(new URL('/api/v1/state', page.url()).href)
  return (await res.json()).config.workspaces[0]
}

test('sidebar places a shared board, focuses it and preserves the existing inspector and undo', async ({
  studio: p,
}) => {
  const before = await currentWorkspace(p)
  const node = p.getByTestId('rf__node-board:resolved')
  const add = button(p, 'Add Resolved to canvas')
  await expect(node).toHaveCount(0)
  await p.locator('.sidebar').getByRole('button', { name: 'Resolved', exact: true }).click()
  await expect(inspector(p).getByRole('button', { name: 'Add to canvas' })).toBeVisible()
  await button(p, 'Close panel').click()
  await add.press('Enter')
  await expect(node).toBeVisible()
  await expect(inspector(p)).toHaveCount(0)
  await expect(add).toHaveCount(0)
  await button(p, 'Focus Resolved on canvas').click()
  await expect(node).toHaveCount(1)
  const after = await currentWorkspace(p)
  expect(after.boards).toEqual(before.boards)
  expect(after.factories[1]).toEqual(before.factories[1])
  expect(after.factories[0].agents).toEqual(before.factories[0].agents)
  expect(after.factories[0].layout.positions['board:resolved']).toBeTruthy()
  await button(p, 'Undo').click()
  await expect(add).toBeVisible()
  expect(await currentWorkspace(p)).toEqual(before)
  await button(p, 'Redo').click()
  await expect(node).toBeVisible()
  await p.reload()
  await expect(node).toBeVisible()
  await p.locator('.sidebar').getByRole('button', { name: 'Resolved', exact: true }).click()
  await expect(inspector(p).getByRole('button', { name: 'Remove from canvas' })).toBeVisible()
})

test('sidebar drops existing stations at the pointer across zoom levels without duplicating them', async ({
  studio: p,
}) => {
  const before = await currentWorkspace(p)
  const canvas = p.locator('.canvas')
  const box = (await canvas.boundingBox())!
  const center = async (key: string) => {
    const rect = await p.getByTestId('rf__node-' + key).boundingBox()
    if (!rect) return null
    return {
      x: Math.round(rect.x + rect.width / 2 - box.x),
      y: Math.round(rect.y + rect.height / 2 - box.y),
    }
  }
  await button(p, 'Zoom out').click()
  for (const [name, key, x, y] of [
    ['Resolved', 'board:resolved', 350, 190],
    ['Spec writer', 'agent:writer', 650, 210],
    ['Resolved', 'board:resolved', 875, 320],
  ] as const) {
    await p
      .locator('.sidebar')
      .getByRole('button', { name, exact: true })
      .dragTo(canvas, { targetPosition: { x, y }, steps: 12 })
    await expect
      .poll(async () => {
        const point = await center(key)
        return point ? Math.hypot(point.x - x, point.y - y) : Infinity
      })
      .toBeLessThan(3)
    await expect(p.getByTestId('rf__node-' + key)).toHaveCount(1)
    await expect(inspector(p)).toHaveCount(0)
  }
  const after = await currentWorkspace(p)
  expect(after.boards).toEqual(before.boards)
  expect(after.factories[0].agents).toEqual(before.factories[0].agents)
  expect(after.factories[1]).toEqual(before.factories[1])
  await button(p, 'Undo').click()
  await expect.poll(async () => (await center('board:resolved'))?.x).toBeCloseTo(350, -1)
  await button(p, 'Undo').click()
  await expect
    .poll(async () => (await currentWorkspace(p)).factories[0].layout.positions['agent:writer'])
    .toEqual({ x: 360, y: 0 })
  await button(p, 'Undo').click()
  await expect(button(p, 'Add Resolved to canvas')).toBeVisible()
  expect(await currentWorkspace(p)).toEqual(before)
})

test('agent removal can keep boards or detach them on this canvas and supports undo', async ({
  studio: p,
}) => {
  const before = await currentWorkspace(p)
  const writer = p.getByTestId('rf__node-agent:writer')
  const dialog = p.getByRole('dialog', { name: 'Remove agent?' })
  const detach = dialog.getByRole('switch', { name: /Also remove unused boards/ })
  for (const removeBoards of [false, true]) {
    await writer.getByRole('button', { name: 'Spec writer', exact: true }).click()
    await button(p, 'Remove agent').click()
    await expect(detach).not.toBeChecked()
    await expect(dialog).toContainText('Support inbox')
    await expect(dialog).toContainText('Approved specs')
    await p.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(writer).toBeVisible()
    await button(p, 'Remove agent').click()
    if (removeBoards) await detach.check()
    await dialog.getByRole('button', { name: 'Remove agent' }).click()
    await expect(writer).toHaveCount(0)
    for (const board of ['inbox', 'specs']) {
      await expect(p.getByTestId('rf__node-board:' + board)).toHaveCount(removeBoards ? 0 : 1)
    }
    const after = await currentWorkspace(p)
    expect(after.boards).toEqual(before.boards)
    expect(after.factories[1]).toEqual(before.factories[1])
    await button(p, 'Undo').click()
    await expect(writer).toBeVisible()
    const restored = await currentWorkspace(p)
    expect(restored.factories[0].layout.agentAvatars.writer).toEqual({ icon: 'gable', color: '#86f8cf' })
    delete restored.factories[0].layout.agentAvatars
    expect(restored).toEqual(before)
  }
})

test('new agent opens over the canvas and restores keyboard focus on cancel', async ({ studio: p }) => {
  const tool = button(p, 'Add agent (A)')
  const dialog = p.getByRole('dialog', { name: 'New agent' })
  await tool.press('Enter')
  await expect(dialog.getByLabel('Name', { exact: true })).toBeFocused()
  await expect(dialog.getByRole('button', { name: 'Create agent' })).toBeDisabled()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(tool).toBeFocused()
  await tool.press('Enter')
  await p.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(tool).toBeFocused()
})

test('sidebar creation handles open an anchored form and protect unsaved edits', async ({ studio: p }) => {
  const before = await currentWorkspace(p)
  const canvas = p.locator('.canvas')
  await button(p, 'New agent').dragTo(canvas, { targetPosition: { x: 625, y: 240 }, steps: 14 })
  const modal = p.getByRole('dialog', { name: 'New agent' })
  const name = modal.getByLabel('Name', { exact: true })
  await expect(name).toBeFocused()
  await expect(modal).toHaveJSProperty('open', true)
  await name.fill('Draft assistant')
  p.once('dialog', (d) => d.dismiss())
  await p.keyboard.press('Escape')
  await expect(name).toHaveValue('Draft assistant')
  expect(await currentWorkspace(p)).toEqual(before)
  await button(p, 'Create agent').click()
  await expect(modal).toHaveCount(0)
  await expect(inspector(p)).toHaveAccessibleName('Draft assistant')
  await expect(p.getByTestId('rf__node-agent:draft-assistant')).toBeVisible()
  await button(p, 'Close panel').click()
  await button(p, 'New board').dragTo(canvas, { targetPosition: { x: 630, y: 530 }, steps: 18 })
  await expect(inspector(p)).toHaveAccessibleName('New board')
  await inspector(p).getByRole('button', { name: 'Resolved', exact: true }).click()
  await expect(p.getByTestId('rf__node-board:resolved')).toBeVisible()
  const after = await currentWorkspace(p)
  expect(after.boards).toEqual(before.boards)
  expect(after.factories[0].agents.length).toBe(before.factories[0].agents.length + 1)
  expect(after.factories[1]).toEqual(before.factories[1])
})

test('sidebar adds a newly created channel on mobile only after choosing a factory canvas', async ({
  studio: p,
}) => {
  const before = await currentWorkspace(p)
  await button(p, 'Channels').click()
  await button(p, 'Add channel').click()
  await inspector(p).getByLabel('Name', { exact: true }).fill('Editorial queue')
  await button(p, 'Create channel').click()
  await expect(p.getByLabel('Message #Editorial queue', { exact: true })).toBeVisible()
  expect((await currentWorkspace(p)).factories).toEqual(before.factories)
  await button(p, 'Factories').click()
  await p.setViewportSize({ width: 390, height: 844 })
  await button(p, 'Toggle sidebar').click()
  await button(p, 'Add Editorial queue to canvas').click()
  await expect(p.locator('.sidebar')).toHaveCount(0)
  await expect(p.getByTestId('rf__node-board:editorial-queue')).toBeVisible()
  await expect(p.locator('.overview-item').filter({ hasText: 'Editorial queue' })).toBeVisible()
  await button(p, 'Toggle sidebar').click()
  await button(p, 'Focus Editorial queue on canvas').click()
  await expect(p.locator('.sidebar')).toHaveCount(0)
  await button(p, 'Undo').click()
  await expect(p.getByTestId('rf__node-board:editorial-queue')).toHaveCount(0)
  expect((await currentWorkspace(p)).boards.length).toBe(before.boards.length + 1)
})

test('sidebar removes an unused board only from this factory and never disconnects active routes', async ({
  studio: p,
}) => {
  const before = await currentWorkspace(p)
  const side = p.locator('.sidebar')
  const node = p.getByTestId('rf__node-board:resolved')
  await expect(side.locator('.remove-station')).toHaveCount(0)
  await side.getByRole('button', { name: 'Support inbox', exact: true }).click()
  const disconnect = button(p, 'Disconnect and remove from canvas')
  await expect(disconnect).toBeVisible()
  p.once('dialog', (dialog) => dialog.dismiss())
  await disconnect.click()
  await expect(p.getByTestId('rf__edge-board:inbox-agent:writer')).toBeAttached()
  await button(p, 'Close panel').click()
  await button(p, 'Add Resolved to canvas').click()
  await expect(node).toBeVisible()
  await expect(side.locator('.remove-station')).toHaveCount(1)
  const remove = button(p, 'Remove Resolved from canvas')
  await remove.click()
  await expect(node).toHaveCount(0)
  await expect(button(p, 'Add Resolved to canvas')).toBeVisible()
  expect(await currentWorkspace(p)).toEqual(before)
  await button(p, 'Undo').click()
  await expect(node).toBeVisible()
  await button(p, 'Redo').click()
  await expect(node).toHaveCount(0)
  await p.reload()
  await expect(button(p, 'Add Resolved to canvas')).toBeVisible()
  await side.getByRole('button', { name: 'Engineering', exact: true }).click()
  await expect(node).toBeVisible()
  await expect(remove).toHaveCount(0)
})

test('sidebar ignores a stale drag from another factory and forged drop data', async ({ studio: p }) => {
  const before = await currentWorkspace(p)
  const side = p.locator('.sidebar')
  const transfer = await p.evaluateHandle(() => new DataTransfer())
  await side
    .getByRole('button', { name: 'Support inbox', exact: true })
    .dispatchEvent('dragstart', { dataTransfer: transfer })
  expect(await transfer.evaluate((d) => d.types)).toContain('application/x-factory-canvas-item')
  await side.getByRole('button', { name: 'Engineering', exact: true }).click()
  await expect(p.getByTestId('rf__node-agent:developer')).toBeVisible()
  const canvas = p.locator('.canvas')
  await canvas.dispatchEvent('drop', { dataTransfer: transfer, clientX: 600, clientY: 300 })
  await transfer.evaluate((d) => d.setData('application/x-factory-canvas-item', 'board:inbox'))
  await canvas.dispatchEvent('drop', { dataTransfer: transfer, clientX: 640, clientY: 400 })
  await expect(p.getByTestId('rf__node-board:inbox')).toHaveCount(0)
  await expect(button(p, 'Undo')).toBeDisabled()
  expect(await currentWorkspace(p)).toEqual(before)
})

test('Definition stays in Settings across saves, reloads, history and conflicting edits', async ({
  studio: p,
}) => {
  await button(p, 'Settings').click()
  await button(p, 'Definition').click()
  await expect(p).toHaveURL(/workspace=studio&page=definition$/)
  await expect(p.locator('.canvas,.inspector')).toHaveCount(0)
  await expect(button(p, 'Definition')).toHaveAttribute('aria-current', 'page')
  const field = p.getByRole('textbox', { name: 'Workspace JSON' })
  const initial = JSON.parse(await field.inputValue())
  initial.name = 'Support studio'
  await field.fill(JSON.stringify(initial))
  await button(p, 'Save definition').click()
  await expect(button(p, 'Workspace Support studio')).toBeVisible()
  await expect(button(p, 'Save definition')).toBeDisabled()
  await expect(button(p, 'Definition')).toHaveAttribute('aria-current', 'page')
  await p.reload()
  await expect(field).toHaveValue(/Support studio/)
  await p.goBack()
  await expect(button(p, 'General')).toHaveAttribute('aria-current', 'page')
  await p.goForward()
  await field.fill('draft')
  const url = new URL(p.url()).origin
  const { config: base } = await (await p.request.get(url + '/api/v1/state')).json()
  const config = structuredClone(base)
  config.workspaces[0].name = 'Second editor'
  expect(
    (await p.request.post(url + '/api/v1/command', { data: { action: 'save', base, config } })).ok(),
  ).toBe(true)
  await expect(button(p, 'Reload definition')).toBeVisible()
  await expect(field).toHaveValue('draft')
  await expect(button(p, 'Save definition')).toBeDisabled()
  p.once('dialog', (d) => d.dismiss())
  await button(p, 'Members').click()
  await expect(field).toHaveValue('draft')
  p.once('dialog', (d) => d.accept())
  await button(p, 'Reload definition').click()
  await expect(field).toHaveValue(/Second editor/)
  await p.setViewportSize({ width: 320, height: 710 })
  expect(await p.locator('.setup-content').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
})

test('channels work before the first factory and finding a channel preserves drafts', async ({
  studio: p,
}) => {
  await button(p, 'Settings').click()
  await button(p, 'Definition').click()
  const field = p.getByRole('textbox', { name: 'Workspace JSON' })
  await field.fill(JSON.stringify({ id: 'studio', name: 'Studio', boards: [], factories: [] }))
  await button(p, 'Save definition').click()
  await expect(button(p, 'Save definition')).toBeDisabled()
  await button(p, 'Channels').click()
  await button(p, 'Create first channel').click()
  await inspector(p).getByLabel('Name', { exact: true }).fill('Editorial queue')
  await button(p, 'Create channel').click()
  const draft = p.getByLabel('Message #Editorial queue', { exact: true })
  await draft.fill('A draft for the editorial team')
  await button(p, 'Add channel').click()
  await inspector(p).getByLabel('Name', { exact: true }).fill('Release notes')
  await button(p, 'Create channel').click()
  await expect(p.getByLabel('Message #Release notes', { exact: true })).toBeVisible()
  const search = p.getByRole('searchbox', { name: 'Find a channel' })
  await search.fill('unknown')
  await expect(p.getByText('No matching channels')).toBeVisible()
  await search.press('Escape')
  await expect(search).toHaveValue('')
  await search.fill('#EDITORIAL-Q')
  await search.press('Enter')
  await expect(draft).toHaveValue('A draft for the editorial team')
  await expect(search).toHaveValue('')
  await button(p, 'Send message').click()
  await expect(draft).toHaveValue('')
  const posted = p.getByRole('article').getByText('A draft for the editorial team')
  await expect(posted).toBeVisible()
  await p.reload()
  await expect(posted).toBeVisible()
  await expect(draft).toHaveValue('')
  expect((await currentWorkspace(p)).factories).toEqual([])
})

test('T3 choices use the current workspace, clear stale selections and never accept free text', async ({
  studio: p,
}) => {
  let connected = false
  const seen: string[] = []
  await p.route('**/api/v1/command', async (route) => {
    const body = route.request().postDataJSON()
    if (body.action !== 't3') return route.fallback()
    seen.push(body.workspace + '/' + body.operation)
    await route.fulfill({
      json: {
        connected,
        environments: connected
          ? ['local', 'team'].map((id) => ({
              id,
              name: id,
              projects: [
                { id: id + '-web', name: 'web', path: '/test/' + id + '/web' },
                { id: id + '-project', name: id + ' project', path: '/test/' + id },
                { id: id + '-api', name: 'API', path: '/test/' + id + '/api' },
                { id: id + '-old-api', name: 'API', path: '/test/' + id + '/old' },
              ],
              providers: [
                { id: 'codex', name: 'Codex', models: [{ id: 'gpt-test', name: 'Test model', efforts: ['low', 'xhigh'] }] },
                { id: 'claude', name: 'Claude', models: [{ id: 'opus-test', name: 'Opus' }] },
              ],
            }))
          : [],
      },
    })
  })
  const node = p.getByTestId('rf__node-agent:writer')
  await node.getByRole('button', { name: 'Spec writer', exact: true }).click()
  const select = (name: string) => p.getByRole('combobox', { name, exact: true })
  const save = button(p, 'Save agent')
  await p.getByRole('combobox', { name: 'Provider', exact: true }).click()
  await expect(p.getByRole('option', { name: 'T3 Code', exact: true })).toHaveCount(0)
  await p.keyboard.press('Escape')
  await p.getByRole('combobox', { name: 'Provider', exact: true }).click()
  await p.getByRole('option', { name: '＋ Add provider', exact: true }).click()
  await expect(button(p, 'T3 Code')).toBeVisible()
  connected = true
  await button(p, 'Refresh providers').click()
  await p.getByRole('combobox', { name: 'Provider', exact: true }).click()
  await p.getByRole('option', { name: 'T3 Code', exact: true }).click()
  await expect(button(p, 'T3 connection settings')).toBeVisible()
  await expect(save).toBeDisabled()
  await expect(p.getByRole('textbox', { name: 'Repository' })).toHaveCount(0)
  await expect(select('Repository')).toBeDisabled()
  await choose(p, 'Environment', 'local')
  await select('Repository').click()
  await expect(p.getByRole('listbox', { name: 'Repository' }).getByRole('option')).toHaveText([
    'API · /test/local/api',
    'API · /test/local/old',
    'local project',
    'web',
  ])
  await select('Search repository').fill('LOCAL-pro')
  await select('Search repository').press('Enter')
  await expect(select('Repository')).toHaveText('local project')
  await expect(p.getByText('/test/local', { exact: true })).toBeVisible()
  await choose(p, 'T3 provider', 'Codex')
  await choose(p, 'Model', 'Test model')
  const effort = select('Reasoning effort')
  await effort.click()
  await expect(p.getByRole('option', { name: 'Extra high' })).toBeVisible()
  await effort.press('Escape')
  await expect(effort).toHaveText('Default')
  await effort.press('End')
  await effort.press('Enter')
  await expect(effort).toHaveText('Extra high')
  await expect(save).toBeEnabled()
  await choose(p, 'T3 provider', 'Claude')
  await expect(select('Model')).toHaveText('Choose model')
  await expect(save).toBeDisabled()
  await choose(p, 'Model', 'Opus')
  await expect(effort).toHaveCount(0)
  await choose(p, 'Environment', 'team')
  await expect(select('Repository')).toHaveText('Choose repository')
  await expect(select('T3 provider')).toHaveText('Choose T3 provider')
  await expect(select('Model')).toBeDisabled()
  await expect(save).toBeDisabled()
  expect(seen).toEqual(['studio/status', 'studio/status', 'studio/status'])
  p.once('dialog', (d) => d.accept())
  await button(p, 'T3 connection settings').click()
  await expect(p).toHaveURL(/workspace=studio&page=t3$/)
})

test('workspace T3 settings approve, refresh, disconnect and scope the Chat picker', async ({
  studio: p,
  context,
}) => {
  const env = {
    id: 'mac',
    name: 'Local Mac',
    projects: [
      { id: 'docs', name: 'Docs', path: '/test/docs' },
      { id: 'tool', name: 'Tool', path: '/test/tool' },
    ],
    providers: [{ id: 'codex', name: 'Codex', models: [{ id: 'gpt', name: 'GPT test' }] }],
  }
  const models = env.projects.map((project) => JSON.stringify(['mac', project.id, 'codex', 'gpt']))
  let connected = false
  let refreshed = false
  await context.route('https://example.invalid/test-approval', (route) => route.fulfill({ body: 'OK' }))
  await p.route('**/api/v1/command', async (route) => {
    const { action, workspace, operation, url, request } = route.request().postDataJSON()
    if (action === 'chat' && request.operation === 'providers')
      return route.fulfill({
        json: {
          providers: [{ id: 't3-connect', name: 'T3 Code', available: true, models, detail: 'Connected' }],
        },
      })
    if (action !== 't3') return route.fallback()
    expect(workspace).toBe('studio')
    if (operation === 'connect') {
      expect(url).toBe('https://example.invalid/mcp')
      connected = true
      return route.fulfill({
        json: {
          connected: false,
          pending: true,
          environments: [],
          authorizationUrl: 'https://example.invalid/test-approval',
        },
      })
    }
    if (operation === 'refresh') refreshed = true
    if (operation === 'disconnect') connected = false
    return route.fulfill({ json: { connected, environments: connected ? [env] : [] } })
  })
  await button(p, 'Settings').click()
  await button(p, 'T3 Code').click()
  await p.reload()
  const guide = p.getByRole('region', { name: 'T3 connection guide' })
  await expect(guide.getByRole('img')).toHaveCount(2)
  for (const image of await guide.getByRole('img').all()) {
    await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0)
  }
  await expect(guide.locator('button, input')).toHaveCount(0)
  await p.getByLabel('MCP URL').fill('https://example.invalid/mcp')
  await button(p, 'Connect T3 Code').click()
  await expect(p.getByRole('link', { name: 'Open authorization' })).toBeVisible()
  await expect(p.getByText('Connected', { exact: true })).toBeVisible()
  await p.getByText('Local Mac', { exact: true }).click()
  await expect(p.getByText('/test/docs')).toBeVisible()
  await p.locator('.t3-settings').getByRole('button', { name: 'Refresh' }).click()
  await expect.poll(() => refreshed).toBe(true)
  await button(p, 'Chat').click()
  await button(p, /Choose model, GPT test/).click()
  await p.getByRole('combobox', { name: 'Project', exact: true }).click()
  await p.getByRole('option', { name: 'Tool', exact: true }).click()
  await p.getByRole('option', { name: 'GPT test · Codex' }).click()
  await expect(button(p, /Choose model, GPT test · Codex · Tool/)).toBeVisible()
  await button(p, 'Settings').click()
  await button(p, 'T3 Code').click()
  p.once('dialog', (d) => d.accept())
  await button(p, 'Disconnect').click()
  await expect(p.getByLabel('MCP URL')).toBeVisible()
})

test('the T3 model picker chooses an environment and a searchable, sorted project', async ({
  studio: p,
}) => {
  const provider = { id: 'codex', name: 'Codex', models: [{ id: 'gpt', name: 'GPT test' }] }
  const environment = (id: string, name: string, projects: string[]) => ({
    id,
    name,
    projects: projects.map((name) => ({ id: name, name, path: '/test/' + name })),
    providers: [provider],
  })
  const environments = [
    environment('air', 'MacBook Air', ['web-tools', 'Lenas', 'clinic-software', 'Administros']),
    environment('pro', 'MacBook Pro', ['website', 'administros', 'Clínica']),
    environment('lab', 'Lab', Array.from({ length: 12 }, (_, i) => 'app ' + (12 - i))),
  ]
  const models = environments.flatMap((env) =>
    env.projects.map((project) => JSON.stringify([env.id, project.id, 'codex', 'gpt'])),
  )
  await p.route('**/api/v1/command', async (route) => {
    const { action, request } = route.request().postDataJSON()
    if (action === 'chat' && request.operation === 'providers')
      return route.fulfill({
        json: {
          providers: [{ id: 't3-connect', name: 'T3 Code', available: true, models, detail: 'Connected' }],
        },
      })
    if (action === 't3') return route.fulfill({ json: { connected: true, environments } })
    return route.fallback()
  })
  await button(p, 'Chat').click()
  await button(p, /Choose model, GPT test/).click()
  const dialog = p.getByRole('dialog', { name: 'Choose a model' })
  const select = (name: string) => dialog.getByRole('combobox', { name, exact: true })
  const search = select('Search project')
  const options = dialog.getByRole('listbox', { name: 'Project' }).getByRole('option')
  await expect(select('Environment')).toHaveText('MacBook Air')
  await expect(select('Project')).toHaveText('web-tools')

  // Both fields fit inside the picker, which clips its contents.
  for (const width of [1440, 320]) {
    await p.setViewportSize({ width, height: 900 })
    await expect
      .poll(() =>
        dialog.evaluate((el) => {
          const bounds = el.getBoundingClientRect()
          return [...el.querySelectorAll('.factory-select')].map((field) => {
            const rect = field.getBoundingClientRect()
            return bounds.left >= 0 && rect.left > bounds.left && rect.right < bounds.right
          })
        }),
      )
      .toEqual([true, true])
  }
  await p.setViewportSize({ width: 1440, height: 900 })

  await select('Project').click()
  await expect(search).toBeFocused()
  await expect(options).toHaveText(['Administros', 'clinic-software', 'Lenas', 'web-tools'])
  await search.fill('nothing')
  await expect(options).toHaveCount(0)
  await expect(dialog.getByText('No matches')).toBeVisible()
  await search.press('Escape')
  await expect(search).toBeHidden()
  await expect(select('Project')).toBeFocused()
  await expect(select('Project')).toHaveText('web-tools')

  // Typing on the closed field starts a search. Separators are optional.
  await select('Project').press('c')
  await expect(search).toHaveValue('c')
  await search.fill('Clinic soft')
  await expect(options).toHaveText(['clinic-software'])
  await search.press('Enter')
  await expect(select('Project')).toHaveText('clinic-software')
  await select('Project').press('Enter')
  await expect(search).toHaveValue('')
  await search.press('ArrowUp')
  await search.press('Enter')
  await expect(select('Project')).toHaveText('Administros')

  // Another environment keeps a project of the same name, or starts at its first.
  await select('Environment').click()
  await dialog.getByRole('option', { name: 'MacBook Pro' }).click()
  await expect(select('Project')).toHaveText('administros')
  await select('Project').click()
  await search.fill('clinica')
  await options.click()
  await expect(select('Project')).toHaveText('Clínica')

  // A list that opens above the field stays there when filtering shortens it.
  await p.setViewportSize({ width: 390, height: 780 })
  await select('Environment').click()
  await dialog.getByRole('option', { name: 'Lab' }).click()
  await expect(select('Project')).toHaveText('app 1')
  await select('Project').click()
  const field = (await select('Project').boundingBox())!
  await expect.poll(async () => (await search.boundingBox())!.y).toBeLessThan(field.y)
  await search.fill('app 12')
  await expect(options).toHaveText(['app 12'])
  expect((await search.boundingBox())!.y).toBeLessThan(field.y)
  await search.press('Escape')
  await p.setViewportSize({ width: 1440, height: 900 })

  await select('Environment').press('Home')
  await select('Environment').press('Enter')
  await expect(select('Environment')).toHaveText('MacBook Air')
  await expect(select('Project')).toHaveText('Administros')
  await dialog.getByRole('option', { name: 'GPT test · Codex' }).click()
  await expect(button(p, /Choose model, GPT test · Codex · Administros · MacBook Air/)).toBeVisible()
})

test('Runs opens only this agent’s tasks', async ({ studio: p }) => {
  const writer = p
    .getByTestId('rf__node-agent:writer')
    .getByRole('button', { name: 'Spec writer', exact: true })
  await writer.click()
  await expect(p.getByText('How this agent works')).toHaveCount(0)
  await button(p, 'Boards').click()
  await expect(button(p, 'Boards')).toHaveAttribute('aria-pressed', 'true')
  await button(p, 'Runs').click()
  await expect(p.getByText('No runs yet')).toBeVisible()
  await button(p, 'Close panel').click()
  await button(p, 'New task').click()
  await p.getByRole('textbox', { name: 'Task' }).fill('Record the new release')
  await button(p, 'Add task').click()
  await expect(button(p, /Approved specs.*Needs review/)).toBeVisible()
  await button(p, 'Close panel').click()
  await writer.click()
  await button(p, 'Runs').click()
  const runs = p.getByRole('region', { name: 'Agent runs' })
  await expect(runs.getByRole('button')).toHaveCount(1)
  await expect(runs).toContainText('Attempt 1')
  await p.setViewportSize({ width: 320, height: 710 })
  await expect(button(p, 'Runs')).toBeVisible()
  await runs.getByRole('button', { name: /Record the new release/ }).click()
  await expect(inspector(p).getByText('Completed', { exact: true })).toBeVisible()
})

test('workspace T3 connections remain independent across approvals, refresh and disconnect', async ({
  studio: p,
}) => {
  const active = new Set(['default'])
  const operations: string[] = []
  let pending = true
  await p.route('**/api/v1/command', async (route) => {
    const { action, operation, connection, url } = route.request().postDataJSON()
    if (action !== 't3') return route.fallback()
    if (operation !== 'status') operations.push(operation + '/' + connection)
    if (operation === 'connect') {
      expect(url).toBe('https://second.example.invalid/mcp')
      active.add(connection)
    }
    if (operation === 'disconnect') active.delete(connection)
    const connections = [...active].map((id) => ({
      id,
      name: id,
      connected: id === 'default' || !pending,
      pending: id !== 'default' && pending,
      environments: [
        {
          id: id + '::mac',
          name: id + ' · Mac',
          projects: [{ id: 'web', name: 'Web', path: '/test/' + id }],
          providers: [{ id: 'codex', name: 'Codex', models: [{ id: 'test', name: 'Test' }] }],
        },
      ],
    }))
    await route.fulfill({
      json: {
        connected: true,
        connections,
        environments: connections.filter((c) => c.connected).flatMap((c) => c.environments),
      },
    })
  })
  await button(p, 'Settings').click()
  await button(p, 'T3 Code').click()
  await button(p, 'Add connection').click()
  const name = p.getByLabel('Connection name')
  await name.fill('default')
  await p.getByLabel('MCP URL').fill('https://second.example.invalid/mcp')
  await expect(button(p, 'Connect T3 Code')).toBeDisabled()
  await name.fill('Studio 2')
  await button(p, 'Connect T3 Code').click()
  const secondary = p.getByRole('region', { name: 'Studio 2' })
  const primary = p.getByRole('region', { name: 'default' })
  await expect(secondary).toContainText('Waiting for approval')
  await expect(primary).toContainText('Connected')
  pending = false
  await secondary.getByRole('button', { name: 'Check status' }).click()
  await secondary.getByRole('button', { name: 'Refresh' }).click()
  await expect.poll(() => operations).toEqual(['connect/Studio 2', 'refresh/Studio 2'])
  await button(p, 'Factories').click()
  await p
    .getByTestId('rf__node-agent:writer')
    .getByRole('button', { name: 'Spec writer', exact: true })
    .click()
  await p.getByRole('combobox', { name: 'Provider', exact: true }).click()
  await p.getByRole('option', { name: 'T3 Code', exact: true }).click()
  await choose(p, 'Environment', 'Studio 2 · Mac')
  await choose(p, 'Repository', 'Web')
  await expect(p.getByText('/test/Studio 2')).toBeVisible()
  p.once('dialog', (d) => d.accept())
  await button(p, 'T3 connection settings').click()
  await p.setViewportSize({ width: 320, height: 710 })
  await expect(secondary).toBeVisible()
  expect(await p.locator('.setup-content').evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(
    true,
  )
  p.once('dialog', (d) => d.accept())
  await secondary.getByRole('button', { name: 'Disconnect' }).click()
  await expect(secondary).toHaveCount(0)
  await expect(primary).toContainText('Connected')
  expect(operations.at(-1)).toBe('disconnect/Studio 2')
})

test('T3 uses the saved mode without a second Factory authorization', async ({ studio: p }) => {
  await p.route('**/api/v1/command', (route) =>
    route.request().postDataJSON().action === 't3'
      ? route.fulfill({
          json: {
            connected: true,
            environments: [
              {
                id: 'mac',
                name: 'Studio Mac',
                projects: [{ id: 'content', name: 'Content', path: '/projects/content' }],
                providers: [
                  { id: 'claude', name: 'Claude', models: [{ id: 'opus', name: 'Claude Opus 5.5', efforts: ['low', 'high'] }] },
                ],
              },
            ],
          },
        })
      : route.fallback(),
  )
  const writer = p
    .getByTestId('rf__node-agent:writer')
    .getByRole('button', { name: 'Spec writer', exact: true })
  await writer.click()
  await p.getByRole('combobox', { name: 'Provider', exact: true }).click()
  await p.getByRole('option', { name: 'T3 Code', exact: true }).click()
  await choose(p, 'Environment', 'Studio Mac')
  await choose(p, 'Repository', 'Content')
  await choose(p, 'T3 provider', 'Claude')
  await choose(p, 'Model', 'Claude Opus 5.5')
  const effort = p.getByRole('combobox', { name: 'Reasoning effort' })
  await effort.click()
  await p.getByRole('option', { name: 'High', exact: true }).click()
  const settle = p.getByRole('switch', { name: /Auto-settle T3 threads/ })
  await expect(settle).toBeChecked()
  await settle.click()
  const mode = button(p, 'Approval mode')
  await expect(mode).toHaveText('Supervised')
  await mode.click()
  await p.getByRole('option', { name: 'Full access', exact: true }).click()
  await button(p, 'Save agent').click()
  await expect(inspector(p)).toHaveCount(0)
  await p.reload()
  await writer.click()
  await expect(mode).toHaveText('Full access')
  await expect(effort).toHaveText('High')
  await expect(settle).not.toBeChecked()
  await expect(button(p, 'Authorize T3 Code for new tasks')).toHaveCount(0)
  await expect(button(p, 'Run once')).toBeEnabled()
  await expect(p.getByText('Authorized on this host')).toHaveCount(0)
  await expect(button(p, 'Revoke access')).toHaveCount(0)
  await mode.click()
  await p.getByRole('option', { name: 'Supervised', exact: true }).click()
  await button(p, 'Save agent').click()
  await expect(inspector(p)).toHaveCount(0)
  expect(
    (await currentWorkspace(p)).factories[0].agents.find((a: { id: string }) => a.id === 'writer')
      .runtimeMode,
  ).toBeUndefined()
})

test('running task shows the captured T3 target, elapsed time and thread search title', async ({
  studio: p,
}) => {
  await p.route('**/api/v1/state', async (route) => {
    const response = await p.request.get(new URL(p.url()).origin + '/api/v1/state')
    const json = await response.json()
    json.providers.push('t3')
    const workspace = json.config.workspaces[0]
    const factory = workspace.factories.find((f: { id: string }) => f.id === 'support')
    const agent = factory.agents.find((a: { id: string }) => a.id === 'writer')
    Object.assign(agent, {
      provider: 't3-connect',
      environment: 'mac',
      repo: 'content',
      model: '["claude","opus"]',
    })
    const now = Math.floor(Date.now() / 1000) - 82
    json.tasks = [
      {
        id: 'task-42',
        t3Thread: { environmentId: 'mac', threadId: 'mcp:launch:abc' },
        workspace: workspace.id,
        agent: agent.id,
        factory: factory.id,
        board: '',
        input: 'Review weekly search performance and draft page improvements.',
        output: '',
        error: '',
        parent: '',
        feedback: '',
        created: now,
        updated: now,
        status: 'running',
        attempt: 1,
        version: 2,
        snapshot: agent,
        history: [
          { at: now, status: 'queued', text: 'Run once' },
          { at: now, status: 'running', text: agent.id + ' · attempt 1' },
        ],
      },
    ]
    await route.fulfill({ response, json })
  })
  await p.route('**/api/v1/command', (route) =>
    route.request().postDataJSON().action === 't3'
      ? route.fulfill({
          json: {
            connected: true,
            environments: [
              {
                id: 'mac',
                name: 'Studio Mac',
                projects: [{ id: 'content', name: 'Content', path: '/projects/content' }],
                providers: [
                  { id: 'claude', name: 'Claude', models: [{ id: 'opus', name: 'Claude Opus 5.5' }] },
                ],
              },
            ],
          },
        })
      : route.fallback(),
  )
  await p.reload()

  await p
    .getByTestId('rf__node-agent:writer')
    .getByRole('button', { name: 'Spec writer', exact: true })
    .click()
  await p.getByRole('combobox', { name: 'Provider', exact: true }).click()
  await expect(p.getByRole('option', { name: 'Legacy local session', exact: true })).toHaveCount(0)
  await p.keyboard.press('Escape')
  await button(p, 'Runs').click()
  await p.getByRole('region', { name: 'Agent runs' }).getByRole('button').first().click()
  const details = p.getByRole('region', { name: 'Run details' })
  await expect(details).toContainText('Claude Opus 5.5')
  await expect(details).toContainText('Studio Mac')
  await expect(details.getByRole('link')).toHaveAttribute('href', 't3-thread://v2/mac/mcp:launch:abc')
  await expect(details).toContainText('Factory writer · task-42 · 1')
  await expect(details.locator('time')).toContainText('1m')
  await expect(button(p, 'Copy thread title')).toBeVisible()
})

// Reproduce failures from older Factory builds in the isolated store so the
// real server can validate their revision and atomically acknowledge them.
function seedFailure(cwd: string, board: string, input: string, error: string) {
  const db = new DatabaseSync(resolve(cwd, '.factory/tasks.sqlite3'))
  try {
    db.exec('PRAGMA busy_timeout = 5000')
    db.prepare('INSERT INTO factory_tasks (data) VALUES (?)').run(
      JSON.stringify({
        id: 'old-task',
        workspace: 'studio',
        factory: 'support',
        agent: 'writer',
        board,
        parent: '',
        input,
        output: '',
        feedback: '',
        error,
        status: 'failed',
        created: 123,
        updated: 125,
        attempt: 1,
        version: 3,
        history: [{ at: 125, status: 'failed', text: error }],
      }),
    )
  } finally {
    db.close()
  }
}

test('acknowledge a failure once to remove it from the board and keep its history', async ({
  studio: p,
}, info) => {
  const input = 'Check the faulty import'
  seedFailure(info.outputPath('studio'), 'inbox', input, 'This import failed.')
  await p.reload()
  const board = p.getByTestId('rf__node-board:inbox')
  await expect(board).toContainText('1 active')
  await expect(p.getByRole('heading', { name: 'Needs attention' })).toBeVisible()
  await board.getByRole('button', { name: input }).click()
  await expect(button(p, 'Retry')).toBeVisible()
  await button(p, 'Acknowledge').click()
  await expect(inspector(p).getByText('Acknowledged', { exact: true })).toBeVisible()
  await expect(button(p, 'Acknowledge')).toHaveCount(0)
  await expect(button(p, 'Retry')).toHaveCount(0)
  await expect(board).not.toContainText(input)
  await p.reload()
  await expect(board).toContainText('No active tasks')
  await expect(p.getByRole('heading', { name: 'Needs attention' })).toHaveCount(0)
  await expect(p.getByTestId('rf__node-agent:writer')).not.toContainText('Failed')
  await taskHistory(p)
  await p.getByLabel('Filter by status').selectOption('attention')
  await expect(p.getByText(input, { exact: true })).toHaveCount(0)
  await p.getByLabel('Filter by status').selectOption('acknowledged')
  await p.getByRole('region', { name: 'Activity' }).getByText(input, { exact: true }).click()
  await expect(inspector(p)).toContainText('This import failed.')
})

for (const board of ['specs', ''])
  test(
    'old authorization opens a fresh ' + (board ? 'channel task' : 'direct run') + ' without retrying',
    async ({ studio: p }, info) => {
      const input = 'Review these page proposals'
      const failure =
        'Only new tasks submitted after authorization can run. Submit a new request instead of retrying old work.'
      seedFailure(info.outputPath('studio'), board, input, failure)
      await p.reload()
      await p
        .getByTestId('rf__node-agent:writer')
        .getByRole('button', { name: 'Spec writer', exact: true })
        .click()
      await button(p, 'Runs').click()
      await p.getByRole('region', { name: 'Agent runs' }).getByRole('button').first().click()
      await expect(button(p, 'Retry')).toHaveCount(0)
      await expect(button(p, 'Acknowledge')).toBeVisible()
      await button(p, 'Create new task').click()
      await button(p, 'Go back').click()
      await expect(button(p, 'Acknowledge')).toBeVisible()
      await button(p, 'Create new task').click()
      const field = p.getByRole('textbox', { name: 'Task', exact: true })
      await expect(field).toHaveValue(input)
      await expect(inspector(p).getByRole('combobox')).toHaveValue(board || 'writer')
      await expect(inspector(p).getByRole('combobox')).toBeDisabled()
      await field.fill(input + ' today')
      const sent = p.waitForResponse(
        (r) =>
          r.url().endsWith('/command') &&
          ['enqueue', 'run', 'retry'].includes(r.request().postDataJSON().action),
      )
      await button(p, 'Submit new task').click()
      const response = await sent
      expect(response.request().postDataJSON().action).toBe(board ? 'enqueue' : 'run')
      const task = await response.json()
      expect(response.request().postDataJSON().source).toEqual({ id: 'old-task', version: 3 })
      expect(task.replaces).toBe('old-task')
      expect(task.id).not.toBe('old-task')
      expect(task.parent).toBe('')
      expect(task.input).toBe(input + ' today')
      if (board) expect(task.status).toBe('review')
      await expect(
        inspector(p)
          .getByText(input + ' today', { exact: true })
          .first(),
      ).toBeVisible()
      await button(p, 'View original task').click()
      await expect(inspector(p).getByText('Acknowledged', { exact: true })).toBeVisible()
      await expect(button(p, 'Create new task')).toHaveCount(0)
      await expect(button(p, 'Acknowledge')).toHaveCount(0)
      await expect(p.locator('button.nav-item').getByText(input, { exact: true })).toHaveCount(0)
      await button(p, 'View replacement task').click()
      await expect(button(p, 'View original task')).toBeVisible()
    },
  )

test('previously blocked T3 revision can be sent with saved feedback and no extra authorization', async ({
  studio: p,
}) => {
  await p.route('**/api/v1/command', (route) =>
    route.request().postDataJSON().action === 't3'
      ? route.fulfill({
          json: {
            connected: true,
            environments: [
              {
                id: 'mac',
                name: 'Studio Mac',
                projects: [{ id: 'content', name: 'Content', path: '/projects/content' }],
                providers: [
                  { id: 'claude', name: 'Claude', models: [{ id: 'opus', name: 'Claude Opus 5.5' }] },
                ],
              },
            ],
          },
        })
      : route.fallback(),
  )

  const feedback = 'Check the printed invoice too.'
  await p.route('**/api/v1/state', async (route) => {
    const response = await p.request.get(new URL('/api/v1/state', p.url()).href)
    const json = await response.json()
    const agent = json.config.workspaces[0].factories[0].agents.find(
      (a: { id: string }) => a.id === 'writer',
    )
    Object.assign(agent, {
      provider: 't3-connect',
      runtimeMode: 'full-access',
      environment: 'mac',
      repo: 'content',
      model: '["claude","opus"]',
    })
    const original = {
      id: 'original',
      workspace: 'studio',
      factory: 'support',
      agent: 'writer',
      board: '',
      input: 'Check invoice',
      output: 'Invoice reviewed',
      error: '',
      feedback: '',
      status: 'completed',
      created: 120,
      updated: 122,
      attempt: 1,
      version: 3,
      history: [{ at: 122, status: 'completed', text: 'Done' }],
    }
    const error = 'Agent permission is missing or stale. Review and authorize the saved agent on this host.'
    json.tasks = [
      {
        ...original,
        id: 'blocked',
        revision_of: original.id,
        feedback,
        error,
        created: 125,
        updated: 127,
        output: '',
        status: 'failed',
        history: [{ at: 127, status: 'failed', text: error }],
      },
      original,
    ]
    await route.fulfill({ response, json })
  })
  await p.reload()
  await p
    .getByTestId('rf__node-agent:writer')
    .getByRole('button', { name: 'Spec writer', exact: true })
    .click()
  await button(p, 'Runs').click()
  await p.getByRole('region', { name: 'Agent runs' }).getByRole('button').first().click()
  await expect(button(p, 'Retry')).toHaveCount(0)
  await expect(p.getByLabel('What should change?')).toHaveValue(feedback)
  await expect(button(p, 'Authorize T3 Code for new tasks')).toHaveCount(0)
  await expect(inspector(p)).toContainText('Studio Mac · Content · Claude Opus 5.5')
  await expect(button(p, 'Send back')).toBeEnabled()
  await expect(p.getByLabel('What should change?')).toHaveValue(feedback)
})

test('agent routing sends only the chosen task and leaves unselected channels alone', async ({
  studio: p,
}) => {
  const writer = p
    .getByTestId('rf__node-agent:writer')
    .getByRole('button', { name: 'Spec writer', exact: true })
  await writer.click()
  await p.getByLabel('Instructions').fill('{{input}}')
  await button(p, 'Boards').click()
  await button(p, 'Output to Resolved').click()
  const routing = p.getByRole('switch', { name: /Let the agent choose outputs/ })
  await expect(routing).not.toBeChecked()
  await routing.click()
  await button(p, 'Save agent').click()
  await expect(inspector(p)).toHaveCount(0)
  await p.reload()
  await writer.click()
  await button(p, 'Boards').click()
  await expect(routing).toBeChecked()
  await button(p, 'Close panel').click()
  await button(p, 'New task').click()
  await p.getByRole('textbox', { name: 'Task' }).fill(
    JSON.stringify({
      summary: 'Done',
      tasks: [
        {
          board: 'resolved',
          text: 'Only the report',
          artifacts: [
            { url: 'https://github.com/acme/docs/pull/33', title: 'Restore the docs' },
            { url: 'https://assets.example.org/traffic.png', title: 'Search traffic' },
          ],
        },
      ],
    }),
  )
  await button(p, 'Add task').click()
  await expect(inspector(p).getByText('Run summary')).toBeVisible()
  await expect(inspector(p).locator('.handoff')).toHaveCount(1)
  await expect(inspector(p).locator('.handoff')).toContainText('Only the report')
  await inspector(p).locator('.handoff').click()
  await expect(inspector(p).getByText('Delivered', { exact: true })).toBeVisible()
  await expect(inspector(p).getByText('Restore the docs', { exact: true })).toBeVisible()
  await button(p, 'Close panel').click()
  await button(p, 'Channels').click()
  await p.locator('.room-nav').filter({ hasText: 'Resolved' }).click()
  const report = p.locator('.room-card.delivered')
  await expect(report.getByText('Search traffic')).toBeVisible()
  await expect(report.getByRole('link', { name: 'Open acme/docs#33 on GitHub' })).toBeVisible()
  await expect(report.getByRole('button', { name: 'Pick up' })).toHaveCount(0)
  await expect(report.locator('img[src^="https:"]')).toHaveCount(0)
  await p
    .getByLabel('Message #Resolved')
    .fill('See [the issue](https://linear.app/acme/issue/WEB-31/redirect-loop)')
  await button(p, 'Link task').click()
  await p.locator('.room-pop').getByRole('button', { name: 'Only the report', exact: true }).click()
  await button(p, 'Send message').click()
  await expect(p.getByRole('link', { name: 'Open WEB-31 on Linear' })).toBeVisible()
  await expect(p.locator('.room-message .msg-text')).toContainText('See the issue')
  const linkedTask = button(p, /Only the report.*Delivered/)
  await expect(linkedTask.getByText('Delivered', { exact: true })).toBeVisible()
  await linkedTask.click()
  await expect(inspector(p).getByText('Delivered', { exact: true })).toBeVisible()
  await button(p, 'Close panel').click()

  const views = p.getByRole('group', { name: 'Channel views' })
  await views.getByRole('button', { name: 'Messages' }).focus()
  await p.keyboard.press('ArrowRight')
  const tasksView = views.getByRole('button', { name: /^Tasks/ })
  await expect(tasksView).toBeFocused()
  await p.keyboard.press('Enter')
  await expect(tasksView).toHaveAttribute('aria-pressed', 'true')
  await expect(
    p.locator('.room-tasks').getByRole('button', { name: /Delivered.*Only the report/ }),
  ).toBeVisible()
})

test('rename an agent from its header and cancel with Escape', async ({ studio: p }) => {
  const agent = p.getByTestId('rf__node-agent:writer')
  await agent.getByRole('button', { name: 'Spec writer', exact: true }).click()
  const title = inspector(p).locator('.inspector-head').getByRole('textbox', { name: 'Agent name' })
  await expect(inspector(p).locator('.panel-body').getByLabel('Name', { exact: true })).toHaveCount(0)
  await title.fill('Temporary')
  await title.press('Escape')
  await expect(title).toHaveValue('Spec writer')
  await button(p, 'Runs').click()
  await title.fill('   ')
  await expect(button(p, 'Save agent')).toBeDisabled()
  await title.fill('Editorial lead')
  await title.press('Enter')
  await expect(agent).toContainText('Editorial lead')
  await p.reload()
  await expect(agent).toContainText('Editorial lead')
})

test('GitHub PR badge opens separately from the delivered report', async ({ studio: p }) => {
  const url = 'https://github.com/acme/docs/pull/33'
  await p.context().route('https://github.com/**', (route) => route.fulfill({ body: 'Mock PR' }))
  await button(p, 'Add Resolved to canvas').click()
  await button(p, 'New task in Resolved').click()
  await p.getByRole('textbox', { name: 'Task' }).fill('PR [#33](' + url + ') updated docs')
  await button(p, 'Add task').click()
  const card = p.getByTestId('rf__node-board:resolved')
  const link = card.getByRole('link', { name: 'Open acme/docs#33 on GitHub' })
  await expect(link).toBeVisible()
  await expect(card).not.toContainText('https://')
  await button(p, 'Close panel').click()
  const opened = p.waitForEvent('popup')
  await link.click()
  const tab = await opened
  await expect(tab).toHaveURL(url)
  await tab.close()
  await expect(inspector(p)).toHaveCount(0)
  await card.locator('.current-task').click()
  await expect(inspector(p).getByRole('link', { name: 'Open acme/docs#33 on GitHub' })).toHaveAttribute(
    'href',
    url,
  )
})

test('cloning an agent keeps its settings without connecting any boards', async ({ studio: p }) => {
  const source = p.getByTestId('rf__node-agent:writer')
  const before = (await currentWorkspace(p)).factories[0].agents[0]
  expect(before.watches.length).toBeGreaterThan(0)
  expect(before.outputs.length).toBeGreaterThan(0)
  const editName = () => inspector(p).getByRole('textbox', { name: 'Agent name' })
  await source.getByRole('button', { name: 'Spec writer', exact: true }).click()
  await expect(button(p, 'Add synced copy')).toHaveCount(0)
  await button(p, 'Clone agent').click()
  await expect(editName()).toHaveValue('Spec writer copy')
  await expect(p.getByRole('switch', { name: 'Agent enabled' })).not.toBeChecked()
  const [original, clone] = (await currentWorkspace(p)).factories[0].agents
  expect(original).toEqual(before)
  expect(clone.id).not.toBe(original.id)
  expect(clone.instructions).toEqual(original.instructions)
  expect(clone.provider).toEqual(original.provider)
  expect(clone.watches).toEqual([])
  expect(clone.outputs).toEqual([])
  expect(clone.triggers).toHaveLength(2)
  expect(clone.triggers.every((t: { enabled: boolean }) => !t.enabled)).toBe(true)
  expect(new Set([...clone.triggers, ...original.triggers].map((t) => t.id)).size).toBe(4)
  await editName().fill('Independent')
  await button(p, 'Save agent').click()
  const node = p.getByTestId('rf__node-agent:' + clone.id)
  await expect(node).toContainText('Independent')
  await p.reload()
  await expect(node).toContainText('Independent')
  await expect(source).toContainText('Spec writer')
  await expect(p.locator('.react-flow__edge[data-id*="agent:' + clone.id + '"]')).toHaveCount(0)
  expect((await currentWorkspace(p)).factories[0].agents[0]).toEqual(before)
})

test('restart pending T3 approval after reload and reconnect an expired server', async ({
  studio: p,
}, info) => {
  const endpoint = 'https://studio.example.invalid/mcp'
  const approval = 'https://studio.example.invalid/oauth/mcp/authorize?state=mock'
  let expired = false
  let attempts = 0
  await p
    .context()
    .route('https://studio.example.invalid/**', (route) => route.fulfill({ body: 'Approval' }))
  await p.route('**/api/v1/command', async (route) => {
    const body = route.request().postDataJSON()
    if (body.action !== 't3') return route.fallback()
    if (body.operation === 'connect') {
      expect(body).toEqual({
        action: 't3',
        workspace: 'studio',
        operation: 'connect',
        connection: 'MacBook Pro',
        url: endpoint,
      })
      attempts++
      expired = false
    } else expect(body.operation).toBe('status')
    await route.fulfill({
      json: {
        connected: true,
        authorizationUrl: body.operation === 'connect' ? approval : undefined,
        environments: [],
        connections: [
          {
            id: 'default',
            name: 'Office',
            connected: true,
            environments: [],
            url: 'https://office.example.invalid/mcp',
          },
          {
            id: 'MacBook Pro',
            name: 'MacBook Pro',
            url: endpoint,
            connected: false,
            pending: !expired,
            error: expired ? 'T3 authorization expired. Connect again.' : undefined,
            environments: [],
          },
        ],
      },
    })
  })
  await button(p, 'Settings').click()
  await button(p, 'T3 Code').click()
  const machine = p.getByRole('region', { name: 'MacBook Pro' })
  const restart = machine.getByRole('button', { name: 'Restart approval' })
  await expect(restart).toBeVisible()
  await p.reload()
  await expect(restart).toBeVisible()
  await p.locator('.t3-settings').screenshot({ path: info.outputPath('connections.png') })
  const opened = p.waitForEvent('popup')
  await restart.click()
  const tab = await opened
  await expect(tab).toHaveURL(approval)
  await tab.close()
  await expect(machine.getByRole('link', { name: 'Open authorization' })).toHaveAttribute('href', approval)
  await expect(p.getByRole('region', { name: 'Office' })).toContainText('Connected')
  expired = true
  await machine.getByRole('button', { name: 'Check status' }).click()
  await expect(machine.getByRole('link')).toHaveCount(0)
  await p.setViewportSize({ width: 375, height: 800 })
  await machine.getByRole('button', { name: 'Reconnect' }).click()
  await expect(restart).toBeVisible()
  await expect(machine.getByRole('link', { name: 'Open authorization' })).toBeVisible()
  expect(await p.locator('.setup-content').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  expect(attempts).toBe(2)
})

test('reload restores a channel draft and its reply separately, then clears sent text', async ({
  studio: p,
}) => {
  await button(p, 'Channels').click()
  const message = p.getByLabel('Message #Support inbox', { exact: true })
  await message.fill('Question for QA')
  await message.press('Enter')
  const root = p.locator('.room-message').filter({ hasText: 'Question for QA' })
  await root.hover()
  await root.getByRole('button', { name: 'Reply in thread' }).click()
  const reply = p
    .getByRole('region', { name: 'Thread', exact: true })
    .getByLabel('Reply in thread', { exact: true })
  await message.fill('Channel draft')
  await reply.fill('Unsent reply')
  await p.reload()
  await expect(message).toHaveValue('Channel draft')
  await expect(reply).toHaveValue('Unsent reply')
  await reply.press('Enter')
  await expect(reply).toHaveValue('')
  await p.reload()
  await expect(reply).toHaveValue('')
  await expect(message).toHaveValue('Channel draft')
})

test('reload reopens canvas and chat drafts without reviving discarded messages', async ({ studio: p }) => {
  p.on('dialog', (dialog) => dialog.accept())
  const message = p.getByRole('textbox', { name: 'Message', exact: true })
  await button(p, 'Ask agent to change this factory').click()
  await message.fill('Change the writer')
  await p.reload()
  await expect(message).toHaveValue('Change the writer')
  await button(p, 'Chat').click()
  await expect(message).toHaveValue('')
  await message.fill('A different draft')
  await p.reload()
  await expect(message).toHaveValue('A different draft')
  await button(p, 'Canvas').click()
  await button(p, 'Ask agent to change this factory').click()
  await expect(message).toHaveValue('')
})

test('reload restores the channel task and destination until submission or discard', async ({
  studio: p,
}) => {
  p.on('dialog', (dialog) => dialog.accept())
  await button(p, 'Add Resolved to canvas').click()
  const task = p.getByRole('textbox', { name: 'Task', exact: true })
  await button(p, 'New task in Resolved').click()
  await task.fill('Review the report\nKeep this second line')
  await p.reload()
  await expect(task).toHaveValue('Review the report\nKeep this second line')
  await expect(inspector(p).getByRole('combobox', { name: 'Board' })).toHaveValue('resolved')
  await button(p, 'Add task').click()
  await expect(task).toHaveCount(0)
  await p.reload()
  await button(p, 'New task in Resolved').click()
  await expect(task).toHaveValue('')
  await task.fill('discard this')
  await button(p, 'Close panel').click()
  await p.reload()
  await button(p, 'New task in Resolved').click()
  await expect(task).toHaveValue('')
})

test('reload restores agent instructions without saving changes', async ({ studio: p }) => {
  p.on('dialog', (dialog) => dialog.accept())
  await p
    .getByTestId('rf__node-agent:writer')
    .getByRole('button', { name: 'Spec writer', exact: true })
    .click()
  const instructions = inspector(p).getByLabel('Instructions')
  await instructions.fill('Work in progress')
  await p.reload()
  await expect(instructions).toHaveValue('Work in progress')
  expect((await currentWorkspace(p)).factories[0].agents[0].instructions).not.toBe('Work in progress')
})

test('canvas metrics share measurements and preserve history after widget removal', async ({
  studio: p,
}, info) => {
  await button(p, 'Add metric (M)').click()
  await p.locator('.canvas').click({ position: { x: 550, y: 190 } })
  const dialog = p.getByRole('dialog')
  await dialog.getByLabel('Metric name').fill('Pages published')
  await expect(dialog.getByLabel('Metric ID')).toHaveValue('pages-published')
  await dialog.getByLabel('Initial value').fill('32')
  await button(p, 'Goal').click()
  await dialog.getByLabel('Goal target').fill('100')
  await expect(dialog.getByText('{{metrics.pages-published}}')).toBeVisible()
  await button(p, 'Add to canvas').click()
  const widget = p.locator('.react-flow__node').filter({ hasText: 'Pages published' })
  await expect(widget).toContainText('32%')
  const position = (await currentWorkspace(p)).factories[0].layout.annotations.find(
    (item: { type: string }) => item.type === 'metric',
  )
  // The widget can render before the save has closed the modal and enabled movement.
  await expect(dialog).toHaveCount(0)
  await expect(widget).toHaveClass(/draggable/)
  await widget.press('ArrowRight')
  await expect
    .poll(
      async () =>
        (await currentWorkspace(p)).factories[0].layout.annotations.find(
          (item: { id: string }) => item.id === position.id,
        ).x,
    )
    .toBe(position.x + 10)
  await p.reload()
  await expect(widget).toContainText('32%')
  await widget.click()
  await expect(dialog).toHaveCount(0)
  await inspector(p).getByRole('combobox', { name: 'Update method' }).click()
  await p.getByRole('option', { name: 'Add to value' }).click()
  await inspector(p).getByLabel('Metric value').fill('8')
  await button(p, 'Record').click()
  await expect(inspector(p).locator('.metric-card')).toContainText('40%')
  await inspector(p).screenshot({ path: info.outputPath('metric-inspector.png') })
  await button(p, 'Chart').click()
  await button(p, 'Save widget').click()
  await expect(widget.getByRole('img', { name: '2 measurements from 32 to 40' })).toBeVisible()
  await p.screenshot({ path: info.outputPath('canvas-metric.png') })
  await widget.click()
  await button(p, 'Remove from canvas').click()
  await expect(widget).toHaveCount(0)
  await button(p, 'Add metric (M)').press('Enter')
  await dialog.getByRole('combobox', { name: 'Workspace metric' }).click()
  await p.getByRole('option', { name: /pages-published/ }).click()
  await dialog.getByLabel('Metric name').fill('Published pages')
  await button(p, 'KPI').click()
  await button(p, 'Add to canvas').click()
  await expect(p.locator('.metric-card')).toContainText('+8 vs previous value')
})

test('insert a live metric at the caret in instructions and task input', async ({ studio: p }) => {
  async function record(value: number) {
    const response = await p.request.post(new URL('/api/v1/command', p.url()).href, {
      headers: { origin: new URL(p.url()).origin },
      data: {
        action: 'metrics',
        workspace: 'studio',
        request: { operation: 'record', id: 'new-pages', value, key: 'sample-' + value },
      },
    })
    expect(response.ok()).toBeTruthy()
  }
  await record(7)
  await p
    .getByTestId('rf__node-agent:writer')
    .getByRole('button', { name: 'Spec writer', exact: true })
    .click()
  const instructions = inspector(p).getByLabel('Instructions')
  await instructions.fill('Pages: . {{input}}')
  await instructions.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(7, 7))
  await button(p, 'Insert metric').click()
  await button(p, /new-pages.*7/).click()
  await expect(instructions).toHaveValue('Pages: {{metrics.new-pages}}. {{input}}')
  await button(p, 'Save agent').click()
  await expect(inspector(p)).toHaveCount(0)
  await record(12)
  await button(p, 'New task').first().click()
  await button(p, 'Direct run').click()
  const task = p.getByRole('textbox', { name: 'Task', exact: true })
  await task.fill('Check ')
  await button(p, 'Insert metric').click()
  await button(p, /new-pages.*12/).click()
  await expect(task).toHaveValue('Check {{metrics.new-pages}}')
  await button(p, 'Simulate').click()
  await expect(inspector(p).getByText('Pages: 12. Check 12')).toBeVisible()
})

test('a metric links to a factory agent, keeps its reporting prompt and unlinks without losing the value', async ({
  studio: p,
}, info) => {
  await p.setViewportSize({ width: 900, height: 600 })
  await button(p, 'Add metric (M)').press('Enter')
  const dialog = p.getByRole('dialog')
  const linked = p.getByRole('combobox', { name: 'Linked agent', exact: true })
  const operation = p.getByRole('combobox', { name: 'Agent update', exact: true })
  const guidance = p.getByLabel('What to measure (optional)')
  const widget = p.locator('.react-flow__node .metric-card').filter({ hasText: 'Tickets drafted' })
  const saved = async () =>
    (await currentWorkspace(p)).factories[0].layout.annotations.find(
      (item: { type: string }) => item.type === 'metric',
    )
  await dialog.getByLabel('Metric name').fill('Tickets drafted')
  await dialog.getByLabel('Initial value').fill('17')
  await linked.click()
  await expect(dialog.getByRole('option')).toHaveCount(2)
  const choices = dialog.getByRole('listbox', { name: 'Linked agent' })
  await expect
    .poll(async () => {
      const [list, trigger] = await Promise.all([choices.boundingBox(), linked.boundingBox()])
      if (!list || !trigger) return false
      const bottom = list.y + list.height
      return list.y >= 0 && bottom <= 600 && (bottom <= trigger.y || list.y >= trigger.y + trigger.height)
    })
    .toBe(true)
  await linked.press('Escape')
  await expect(dialog).toBeVisible()
  await expect(linked).toHaveAttribute('aria-expanded', 'false')
  await linked.click()
  await linked.press('ArrowDown')
  await linked.press('Enter')
  await expect(operation).toContainText('Set the latest value')
  await operation.click()
  await p.getByRole('option', { name: 'Add to the current value' }).click()
  await guidance.fill('Only count new drafts from this run.')
  await button(p, 'Add to canvas').click()
  await expect(dialog).toHaveCount(0)
  await expect(widget).toContainText('Spec writer')
  expect(await saved()).toMatchObject({
    agentId: 'writer',
    operation: 'increment',
    guidance: 'Only count new drafts from this run.',
  })
  await p.reload()
  await expect(widget).toContainText('Spec writer')
  await widget.click()
  await expect(linked).toContainText('Spec writer')
  await expect(operation).toContainText('Add to the current value')
  await expect(guidance).toHaveValue('Only count new drafts from this run.')
  await inspector(p).screenshot({ path: info.outputPath('agent-metric.png') })
  await linked.click()
  await p.getByRole('option', { name: 'No linked agent' }).click()
  await expect(guidance).toHaveCount(0)
  await button(p, 'Save widget').click()
  await expect(dialog).toHaveCount(0)
  await expect(widget).not.toContainText('Spec writer')
  await expect(widget).toContainText('17')
  const unlinked = await saved()
  for (const key of ['agentId', 'operation', 'guidance']) expect(unlinked).not.toHaveProperty(key)
})

test('dragging a metric wire in either direction assigns reporting without routing tasks', async ({
  studio: p,
}) => {
  await button(p, 'Add metric (M)').click()
  await p.locator('.canvas').click({ position: { x: 550, y: 190 } })
  const dialog = p.getByRole('dialog')
  await dialog.getByLabel('Metric name').fill('New drafts')
  await dialog.getByLabel('Initial value').fill('8')
  await button(p, 'Add to canvas').click()
  await expect(dialog).toHaveCount(0)
  const widget = p.locator('.react-flow__node').filter({ hasText: 'New drafts' })
  const source = p.getByTestId('rf__node-agent:writer').locator('[data-handleid="right"]')
  const target = widget.locator('[data-handleid="left"]')
  const edge = p.locator('[data-testid^="rf__edge-agent:writer-annotation:"]')
  const before = (await currentWorkspace(p)).factories[0].agents
  await source.dragTo(target, { steps: 15 })
  await expect(edge).toBeAttached()
  await expect(widget).toContainText('Spec writer')
  expect((await currentWorkspace(p)).factories[0].agents).toEqual(before)
  await button(p, 'Undo').click()
  await expect(edge).toHaveCount(0)
  await expect(widget).toContainText('8')
  await target.dragTo(source, { steps: 15 })
  await expect(edge).toBeAttached()
  await p.reload()
  await expect(edge).toBeAttached()
  await edge.press('Enter')
  const picker = inspector(p).getByRole('combobox', { name: 'Linked agent' })
  await expect(picker).toContainText('Spec writer')
  await expect(inspector(p).getByRole('combobox', { name: 'Agent update' })).toContainText(
    'Set the latest value',
  )
  await picker.click()
  await p.getByRole('option', { name: 'No linked agent' }).click()
  await button(p, 'Save widget').click()
  await expect(edge).toHaveCount(0)
  await expect(widget).toContainText('8')
})

test('rename a factory in the header using the available width', async ({ studio: p }) => {
  const title = p.getByTitle('Rename factory')
  const field = p.getByRole('textbox', { name: 'Factory name', exact: true })
  const name = 'T3 SEO · crmconwhatsapp.com · Weekly organic search'
  await title.click()
  await expect(field).toBeFocused()
  await expect(inspector(p)).toHaveCount(0)
  expect((await field.boundingBox())!.width).toBeGreaterThan(300)
  await field.fill(name)
  await field.press('Enter')
  await expect(title).toHaveText(name)
  expect(await title.locator('span').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await title.click()
  await field.fill('discard')
  await field.press('Escape')
  await expect(title).toHaveText(name)
  await p.setViewportSize({ width: 390, height: 800 })
  await title.click()
  expect((await field.boundingBox())!.width).toBeGreaterThan(300)
  await field.fill('Mobile SEO')
  await field.press('Tab')
  await expect(title).toHaveText('Mobile SEO')
  await p.reload()
  await expect(title).toHaveText('Mobile SEO')
  await title.click()
  await field.fill('   ')
  await field.press('Enter')
  await expect(title).toHaveText('Mobile SEO')
})

test('a legacy document PR opens from both the task card and report text', async ({ studio: p }, info) => {
  const url = 'https://github.com/acme/example.com/pull/34'
  await p.context().route('https://github.com/**', (route) => route.fulfill({ body: 'Mock GitHub' }))
  await button(p, 'Add Resolved to canvas').click()
  await button(p, 'New task in Resolved').click()
  await p.getByRole('textbox', { name: 'Task' }).fill('Published in PR #34.\nPR: ' + url)
  await button(p, 'Add task').click()
  await expect(inspector(p).getByText('Queued', { exact: true })).toBeVisible()
  const db = new DatabaseSync(resolve(info.outputPath('studio'), '.factory/tasks.sqlite3'))
  try {
    db.prepare(
      "UPDATE factory_tasks SET data=json_set(data,'$.parent','original-run','$.input_artifacts[0].kind','document','$.input_artifacts[0].title','PR #34: approved SEO proposals') WHERE board='resolved'",
    ).run()
  } finally {
    db.close()
  }
  await p.reload()
  const board = p.getByTestId('rf__node-board:resolved')
  await expect(board).toContainText('No active tasks')
  await expect(board.locator('.current-task, .artifact-badge, .queue-stats')).toHaveCount(0)
  await board.getByRole('button', { name: 'Resolved', exact: true }).click()
  await inspector(p)
    .getByRole('button', { name: /Delivered.*Published in PR/ })
    .click()
  const panel = inspector(p)
  await expect(panel.getByText('Delivered', { exact: true })).toBeVisible()
  await expect(panel.getByText('PR #34: approved SEO proposals')).toBeVisible()
  for (const link of [
    panel.getByText('Open PR', { exact: true }),
    panel.getByRole('link', { name: 'PR #34', exact: true }),
    panel.getByRole('link', { name: 'acme/example.com#34', exact: true }),
  ]) {
    const opened = p.waitForEvent('popup')
    await link.click()
    const tab = await opened
    await expect(tab).toHaveURL(url)
    await tab.close()
  }
})

test('factory templates preview a separate workflow and publish source changes', async ({ studio: p }) => {
  await button(p, 'Save as template').click()
  await inspector(p).getByRole('textbox', { name: 'Name', exact: true }).fill('Triage')
  await button(p, 'Preview changes').click()
  await button(p, 'Save template').click()
  await button(p, 'New factory').click()
  const picker = p.getByRole('combobox', { name: 'Template', exact: true })
  await picker.click()
  await expect(p.getByRole('option', { name: 'Triage' })).toBeVisible()
  await p.keyboard.press('Escape')
  await expect(picker).toHaveText(/Blank factory/)
  await picker.click()
  await p.keyboard.press('End')
  await p.keyboard.press('Enter')
  await expect(picker).toHaveText(/Triage/)
  await inspector(p).getByRole('textbox', { name: 'Name', exact: true }).fill('West')
  await button(p, 'Preview changes').click()
  await expect(inspector(p)).toContainText('disabled agents')
  await button(p, 'Create factory').click()
  await expect(p.getByTestId('rf__node-agent:west-writer')).toBeVisible()
  await button(p, 'Customer support').click()
  await button(p, 'Update template · Triage').click()
  await button(p, 'Preview changes').click()
  await expect(inspector(p)).toContainText('1 linked factories')
  await button(p, 'Publish update').click()
  await expect(inspector(p)).toHaveCount(0)
})

test('project maintenance template starts with a paused Sentry repair queue', async ({ studio: p }) => {
  await button(p, 'New factory').click()
  await p.getByRole('combobox', { name: 'Template', exact: true }).click()
  await p.getByRole('option', { name: 'Project maintenance' }).click()
  await inspector(p).getByRole('textbox', { name: 'Name', exact: true }).fill('West')
  await p.getByLabel('Repository', { exact: true }).fill('org/west')
  await p.getByLabel('Sentry projects', { exact: true }).fill('org/west, org/front')
  await button(p, 'Preview changes').click()
  await expect(inspector(p)).toContainText('3 disabled agents')
  await button(p, 'Create factory').click()
  await expect(p.getByTestId('rf__node-agent:west-sentry-fix')).toBeVisible()
  await expect(p.getByTestId('rf__node-board:west-pending')).toBeVisible()
})

test('maintenance binds the selected T3 project and model in preview', async ({ studio: p }) => {
  await p.route('**/api/v1/command', async (route) => {
    if (route.request().postDataJSON().action !== 't3') return route.fallback()
    await route.fulfill({
      json: {
        connected: true,
        environments: [{
          id:'local',name:'Mac',projects:[
            {id:'web',name:'Web',path:'/test/web'},
            {id:'docs',name:'Docs',path:'/test/docs'},
            {id:'api',name:'api',path:'/test/api'},
          ],
          providers:[{id:'codex',name:'Codex',models:[{id:'test',name:'Test model'}]}],
        }],
      },
    })
  })
  await button(p, 'New factory').click()
  await p.getByRole('combobox', { name:'Template' }).click()
  await p.getByRole('option', { name:'Project maintenance' }).click()
  await p.getByRole('textbox',{name:'Name',exact:true}).fill('Web')
  await p.getByLabel('Repository',{exact:true}).fill('org/web')
  await p.getByLabel('Sentry projects',{exact:true}).fill('org/web')
  const environment = p.getByRole('combobox', { name: 'T3 environment' })
  const project = p.getByRole('combobox', { name: 'T3 project' })
  await expect(environment).toHaveText('Configure later')
  await expect(project).toHaveCount(0)
  await environment.click()
  await p.keyboard.press('Escape')
  await expect(environment).toHaveText('Configure later')
  await environment.press('End')
  await environment.press('Enter')
  await expect(environment).toHaveText('Mac')
  await expect(project).toHaveText('Choose a project')
  await expect(button(p, 'Preview changes')).toBeDisabled()
  await project.click()
  await expect(p.getByRole('listbox', { name: 'T3 project' }).getByRole('option')).toHaveText([
    'api',
    'Docs',
    'Web',
  ])
  await p.getByRole('combobox', { name: 'Search T3 project' }).fill('we')
  await p.keyboard.press('Enter')
  await expect(project).toHaveText('Web')
  await button(p,/Choose model/).click()
  await p.getByRole('dialog').getByText(/Test model/).first().click()
  await button(p,'Preview changes').click()
  await inspector(p).getByText('Full proposed definitions').click()
  await expect(inspector(p).locator('pre')).toContainText('"repo": "web"')
  await expect(inspector(p).locator('pre')).toContainText('"environment": "local"')
})
