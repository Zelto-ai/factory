import { test, expect } from '@playwright/test'
import { spawn, execFileSync } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'

const binary = resolve(process.env.FACTORY_BINARY ?? '../target/debug/factory')

test('owner chooses how the running server saves task changes', async ({ page }, info) => {
  const cwd = info.outputPath('storage')
  mkdirSync(cwd, { recursive: true })
  const env = { HOME: cwd, PATH: process.env.PATH }
  const cli = (...args: string[]) =>
    JSON.parse(execFileSync(binary, ['storage', ...args, '--json'], { cwd, env, encoding: 'utf8' }))
  execFileSync(binary, ['init'], { cwd, env })
  const server = spawn(binary, ['serve', '--local-no-auth', '--port', '0'], { cwd, env })
  const exit = once(server, 'exit')
  try {
    const [line] = await once(createInterface({ input: server.stderr }), 'line')
    const url = String(line).split(' ').at(-1)!
    await page.goto(url + '/#workspace=studio&page=settings')
    await page.getByRole('button', { name: 'Storage', exact: true }).click()
    await expect(page).toHaveURL(/page=storage$/)
    await expect(page.getByRole('heading', { name: 'Storage' })).toBeVisible()
    const standard = page.getByRole('radio', { name: /^Standard/ })
    const raspberry = page.getByRole('radio', { name: /^Raspberry Pi/ })
    await expect(standard).toBeChecked()
    await expect(page.getByText(/a power cut can lose the last minute/)).toBeVisible()
    await raspberry.click()
    await expect(raspberry).toBeChecked()
    await expect(raspberry).toBeEnabled()
    expect(cli()).toEqual({ mode: 'raspberry', confirmSeconds: 60 })
    await page.screenshot({ path: info.outputPath('storage.png') })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.screenshot({ path: info.outputPath('storage-mobile.png') })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    // Another client can change it too.
    cli('mode', 'standard')
    await page.reload()
    await expect(standard).toBeChecked()
    // A failed change keeps showing the mode in use.
    await page.route('**/api/v1/command', async (route) => {
      if (route.request().postDataJSON().request?.operation !== 'mode') return route.continue()
      await route.fulfill({ status: 400, json: { error: 'The disk is full.' } })
    })
    await raspberry.click()
    await expect(page.getByRole('alert')).toHaveText('The disk is full.')
    await expect(standard).toBeChecked()
  } finally {
    server.kill()
    await exit
  }
})
