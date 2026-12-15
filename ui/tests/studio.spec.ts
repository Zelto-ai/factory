import { test as base, expect, type Page } from '@playwright/test'
import { spawn, execFileSync } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { mkdirSync } from 'node:fs'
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
    const env = { PATH: process.env.PATH, FACTORY_HOOK_INBOX_WEBHOOK: hookSecret }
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
  await button(p, /^Commands/).click()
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
  await button(p, /^Commands/).click()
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
  await button(p, 'Check workspace').click()
  const report = inspector(p)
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
  const errors = inspector(p).getByRole('region', { name: 'Errors' })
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
  await p.getByLabel('Review draft').fill('My unsubmitted fix')
  await button(p, 'Request changes').click()
  await p.getByLabel('What should change?').fill('Also check the date column')
  const {
    tasks: [task],
  } = await (await p.request.get(new URL(p.url()).origin + '/api/v1/state')).json()
  const response = await p.request.post(new URL(p.url()).origin + '/api/v1/command', {
    data: {
      action: 'changes',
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
  await expect(button(p, 'Send feedback')).toHaveCount(0)
  await expect(button(p, 'Approve')).toHaveCount(0)
  p.once('dialog', (dialog) => dialog.dismiss())
  await button(p, 'Discard edits and view latest').click()
  await expect(p.getByLabel('Unsent draft', { exact: true })).toBeVisible()
  p.once('dialog', (dialog) => dialog.accept())
  await button(p, 'Discard edits and view latest').click()
  await expect(p.getByLabel('Review draft')).toHaveValue(/Check refunds/)
  await p.getByLabel('Review draft').fill('Approved with refund check')
  await button(p, 'Approve').click()
  await expect(button(p, /Approved specs.*Engineering/)).toBeVisible()
  await expect(p.getByLabel('Unsent draft', { exact: true })).toHaveCount(0)
})

test('a manual answer remains recoverable when someone else answers first', async ({ studio: p }) => {
  await p
    .getByTestId('rf__node-agent:writer')
    .getByRole('button', { name: 'Spec writer', exact: true })
    .click()
  await p.getByLabel('Provider').selectOption('manual')
  await button(p, 'Save agent').click()
  await expect(inspector(p)).toHaveCount(0)
  await button(p, 'New task').click()
  await p.getByRole('textbox', { name: 'Task' }).fill('Invoice export')
  await button(p, 'Add task').click()
  await p.getByLabel('Your answer').fill('My local answer')
  const origin = new URL(p.url()).origin
  const {
    tasks: [task],
  } = await (await p.request.get(origin + '/api/v1/state')).json()
  const response = await p.request.post(origin + '/api/v1/command', {
    data: {
      action: 'answer',
      workspace: task.workspace,
      task: task.id,
      version: task.version,
      text: 'Other answer',
    },
  })
  expect(response.ok()).toBe(true)
  await expect(p.getByLabel('Unsent answer', { exact: true })).toHaveValue('My local answer')
  await expect(inspector(p).getByText('Other answer', { exact: true }).first()).toBeVisible()
  await expect(button(p, 'Submit answer')).toHaveCount(0)
  await expect(button(p, 'Approve')).toHaveCount(0)
})

test('workspace starters default to blank and support can reuse the same board IDs', async ({
  studio: p,
}) => {
  await button(p, 'Workspace Studio').click()
  await button(p, 'New workspace').click()
  const starter = p.getByRole('combobox', { name: 'Start with' })
  await expect(starter).toHaveValue('blank')
  await p.getByRole('textbox', { name: 'Name' }).fill('Prototype')
  await button(p, 'Create workspace').click()
  await expect(p).toHaveURL(/#workspace=prototype&factory=main$/)
  await expect(p.getByRole('heading', { name: 'Build your first connection' })).toBeVisible()
  await expect(button(p, 'New task')).toBeDisabled()

  await button(p, 'Workspace Prototype').click()
  await button(p, 'New workspace').click()
  await p.getByRole('textbox', { name: 'Name' }).fill('Help desk')
  await starter.selectOption('support')
  await expect(inspector(p).getByRole('status')).toHaveText('Customer support → Engineering')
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
  await p.getByRole('textbox', { name: /^ID/ }).fill('podcast')
  const starter = p.getByRole('combobox', { name: 'Start with' })
  await starter.selectOption('content')
  await expect(inspector(p).getByRole('status')).toHaveText('Research → Script')
  await button(p, 'Create workspace').click()
  await expect(p).toHaveURL(/#workspace=podcast&factory=research$/)
  await p.reload()
  await expect(button(p, 'Workspace Weekly show')).toBeVisible()
  await expect(p.getByTestId('rf__node-agent:researcher')).toBeVisible()
  await button(p, 'New task in Topics').click()
  await p.getByRole('textbox', { name: 'Task' }).fill('Hook\n\nThree messages about a refund')
  await button(p, 'Add task').click()
  await expect(p.getByLabel('Review draft')).toBeVisible()
  await button(p, /^Activity/).click()
  await expect(inspector(p).getByText('Hook Three messages about a refund')).toBeVisible()
  await button(p, 'Workspace Weekly show').click()
  await button(p, 'Studio').click()
  await expect(p.getByTestId('rf__node-agent:writer')).toBeVisible()
  await expect(button(p, 'New task in Topics')).toHaveCount(0)
  await button(p, 'Activity').click()
  await expect(inspector(p).getByText('No tasks here yet')).toBeVisible()
})

test('Factory header uses the full wordmark and a compact Gate mark on phones', async ({ studio: p }) => {
  const logo = p.getByRole('img', { name: 'Factory', exact: true })
  await expect(p).toHaveTitle('Customer support · Factory')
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
