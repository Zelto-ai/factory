import { test, expect } from '@playwright/test'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'

test('group canvas metrics, add a fourth from the sidebar, read hidden values and ungroup', async ({
  page,
}, info) => {
  const cwd = info.outputPath('project')
  mkdirSync(cwd, { recursive: true })
  const env = { HOME: cwd, PATH: process.env.PATH }
  const binary = resolve(process.env.FACTORY_BINARY ?? '../target/debug/factory')
  const cli = (...args: string[]) => execFileSync(binary, args, { cwd, env, encoding: 'utf8' })
  cli('init')
  const edits = JSON.stringify(
    ['Visits', 'Trials', 'Conversions'].map((label) => ({
      op: 'add_metric',
      id: label.toLowerCase(),
      label,
      factory: 'support',
      agent: 'writer',
    })),
  )
  const { revision } = JSON.parse(cli('-w', 'studio', 'design', edits, '--json'))
  cli('-w', 'studio', 'design', edits, '--revision', revision)
  cli('-w', 'studio', 'metrics', 'record', 'trials', '23', '--key', 'seed')
  const child = spawn(binary, ['serve', '--local-no-auth', '--port', '0'], { cwd, env })
  const exit = once(child, 'exit')
  const lines = createInterface({ input: child.stderr })
  try {
    const [line] = await Promise.race([once(lines, 'line'), exit])
    const url = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
    if (!url) throw Error(String(line))
    await page.goto(url + '/#workspace=studio&factory=support')
    const cards = page.locator('.react-flow__node .metric-card')
    const panel = page.getByRole('complementary')
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await cards.filter({ hasText: 'Trials' }).click()
    await button('Group metrics').click()
    const group = page.getByRole('dialog', { name: 'Group metrics' })
    await button('Select all from Spec writer').click()
    await expect(group.getByRole('checkbox', { name: 'Visits' })).toBeChecked()
    await button('Save group').click()
    await expect(cards).toHaveCount(1)
    await expect(cards).toContainText('23')
    await cards.click()
    await button('Add metric').click()
    const dialog = page.getByRole('dialog', { name: 'Add metric to card' })
    await dialog.getByLabel('Metric name').fill('Subscribers')
    await dialog.getByLabel('Initial value').fill('42')
    await button('Add to card').click()
    await expect(dialog).toHaveCount(0)
    await expect(cards).toHaveCount(1)
    await expect(cards).not.toContainText('Subscribers')
    await expect(cards.locator('.metric-group-row')).toHaveText(['Trials23', 'Visits—', 'Conversions—'])
    await page.reload()
    const more = button('Show all 4 metrics')
    await expect(more).toHaveText('+1')
    await more.click()
    await expect(panel.locator('.metric-group-row')).toHaveCount(4)
    const extra = panel.locator('.metric-group-row').filter({ hasText: 'Subscribers' })
    await expect(extra).toContainText('42')
    await extra.click()
    await expect(panel.getByLabel('Metric name')).toHaveValue('Subscribers')
    await page.screenshot({ path: info.outputPath('group.png') })
    await button('Edit group').click()
    for (const label of ['Visits', 'Subscribers', 'Conversions'])
      await group.getByRole('checkbox', { name: label }).click()
    await button('Ungroup metrics').click()
    await expect(cards).toHaveCount(4)
    await expect(cards.filter({ hasText: 'Subscribers' })).toContainText('42')
    await expect(cards.filter({ hasText: 'Trials' })).toContainText('Spec writer')
  } finally {
    child.kill()
    await exit
    lines.close()
  }
})
