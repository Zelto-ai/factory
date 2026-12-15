import { test, expect } from '@playwright/test'
import { spawn, execFileSync } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'

const binary = resolve(process.env.FACTORY_BINARY ?? '../target/debug/factory')

// scripts/check-update.py replaces a real server. Here only the release
// information is simulated, so no test contacts the release host.
test('owner reviews, installs and reloads after an update', async ({ page }, info) => {
  const cwd = info.outputPath('updates')
  mkdirSync(cwd, { recursive: true })
  const env = { HOME: cwd, PATH: process.env.PATH }
  execFileSync(binary, ['init'], { cwd, env })
  const server = spawn(binary, ['serve', '--local-no-auth', '--port', '0'], { cwd, env })
  const exit = once(server, 'exit')
  try {
    const [line] = await once(createInterface({ input: server.stderr }), 'line')
    const url = String(line).split(' ').at(-1)!

    // This build has no release key. Explain that instead of offering controls.
    await page.goto(url + '/#workspace=studio&page=updates')
    await expect(page.getByRole('heading', { name: 'Updates' })).toBeVisible()
    await expect(page.getByText('This build has no release key.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Check for updates' })).toHaveCount(0)

    const status: Record<string, unknown> = {
      version: '1.0.0',
      supported: true,
      available: true,
      latest: '1.1.0',
      notes: 'https://example.org/notes',
      mode: 'notify',
      state: 'idle',
      message: '',
      checkedAt: 1_800_000_000,
    }
    const sent: unknown[] = []
    await page.route('**/api/v1/command', async (route) => {
      const body = route.request().postDataJSON()
      if (body.action !== 'update') return route.continue()
      const { operation, mode } = body.request
      if (operation !== 'status') sent.push(body.request)
      if (operation === 'mode') status.mode = mode
      if (operation === 'install')
        Object.assign(status, { state: 'waiting', message: 'Waiting for running tasks to finish.' })
      await route.fulfill({ json: status })
    })
    await page.route('**/api/v1/state', async (route) => {
      const response = await route.fetch({ headers: { ...route.request().headers(), 'if-none-match': '' } })
      await route.fulfill({ json: { ...(await response.json()), version: status.version } })
    })
    await page.goto(url + '/#workspace=studio&factory=support')
    await page.reload()
    await expect(page.getByText('Factory 1.1.0 is available.')).toBeVisible()
    await page.getByRole('button', { name: 'View update' }).click()
    await expect(page).toHaveURL(/page=updates$/)
    await expect(page.getByText('Factory 1.1.0 is available.')).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Release notes' })).toHaveAttribute(
      'href',
      'https://example.org/notes',
    )
    await page.screenshot({ path: info.outputPath('updates.png') })
    await page.getByRole('radio', { name: /Install automatically/ }).check()
    await page.getByRole('button', { name: 'Update and restart' }).click()
    await expect(page.getByText('Waiting for running tasks to finish.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Check for updates' })).toBeDisabled()
    await page.setViewportSize({ width: 390, height: 844 })
    await page.screenshot({ path: info.outputPath('updates-mobile.png') })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)

    Object.assign(status, { version: '1.1.0', available: false, state: 'idle', message: '' })
    await expect(page.getByText('Factory was updated to 1.1.0.')).toBeVisible()
    await page.getByRole('button', { name: 'Reload', exact: true }).click()
    await expect(page.getByText('Up to date', { exact: true })).toBeVisible()
    await expect(page.getByText('Factory was updated to 1.1.0.')).toHaveCount(0)
    expect(sent).toEqual([{ operation: 'mode', mode: 'auto' }, { operation: 'install' }])
  } finally {
    server.kill()
    await exit
  }
})
