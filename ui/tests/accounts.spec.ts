import { test, expect, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'

const button = (p: Page, name: string | RegExp) =>
  p.getByRole('button', { name, exact: typeof name === 'string' })
test('owner setup, onboarding, invitation and live removal in separate browser sessions', async ({
  page,
  browser,
}, info) => {
  const cwd = info.outputPath('accounts')
  mkdirSync(cwd, { recursive: true })
  const bin = resolve(process.env.FACTORY_BINARY ?? '../target/debug/factory')
  const env = { PATH: process.env.PATH }
  execFileSync(bin, ['init'], { cwd, env })
  const server = spawn(bin, ['serve', '--port', '0'], { cwd, env })
  const closed = once(server, 'exit')
  const second = await browser.newContext({ viewport: { width: 390, height: 844 } })
  const guest = await second.newPage()
  const password = randomUUID()
  const errors: string[] = []
  for (const p of [page, guest]) p.on('pageerror', (e) => errors.push(e.message))
  try {
    const [line] = await once(createInterface({ input: server.stderr }), 'line')
    const url = line.split(' ').at(-1)!
    await page.goto(url)
    expect((await guest.request.get(url + '/api/v1/state')).status()).toBe(401)
    const credentials = async (p: Page, name: string, email: string) => {
      await p.getByLabel('Name', { exact: true }).fill(name)
      await p.getByLabel('Email', { exact: true }).fill(email)
      await p.getByLabel('Password', { exact: true }).fill(password)
    }
    await credentials(page, 'Ana', 'ana@example.com')
    await button(page, 'Create owner account').click()
    await expect(page).toHaveURL(/#workspace=studio&page=chat$/)
    await button(page, 'Canvas').click()
    await expect(page).toHaveURL(/#workspace=studio&factory=support$/)
    await button(page, 'Workspace Studio').click()
    await button(page, 'New workspace').click()
    await expect(page).toHaveURL(/page=new/)
    await expect(page.locator('.canvas')).toHaveCount(0)
    await page.getByLabel('Workspace name').fill('Weekly video')
    await page.getByLabel('Workspace logo file').setInputFiles(resolve('public/assets/app-blue.png'))
    await expect(page.locator('.logo-preview .custom-logo')).toBeVisible()
    await button(page, 'Continue').click()
    await button(page, /^Content/).click()
    await button(page, 'Create workspace').click()
    await expect(page.getByRole('heading', { name: 'Your team' })).toBeVisible()
    await page.getByLabel('Email address').fill('viewer@example.com')
    await button(page, 'Create link').click()
    const link = await page.getByLabel('Invitation link').inputValue()
    await guest.goto(link)
    await credentials(guest, 'Max', 'viewer@example.com')
    await button(guest, 'Accept invitation').click()
    await expect(button(guest, 'Workspace Weekly video')).toBeVisible()
    await expect(button(guest, 'New task')).toHaveCount(0)
    await expect(guest).toHaveURL(/#workspace=weekly-video&factory=research$/)
    await guest.goto(url + '/#workspace=weekly-video&page=chat&thread=private')
    await expect(guest).toHaveURL(/#workspace=weekly-video&factory=research$/)
    await expect(guest.locator('.chat-surface')).toHaveCount(0)
    expect(
      (await guest.request.post(url + '/api/v1/command', { data: { action: 'connection' } })).status(),
    ).toBe(403)
    expect(
      (
        await guest.request.post(url + '/api/v1/command', {
          data: { action: 'board_sync', request: { operation: 'status' } },
        })
      ).status(),
    ).toBe(403)
    await guest.keyboard.press('?')
    const dialog = guest.getByRole('dialog', { name: 'Connect your agent' })
    await expect(dialog.getByText('Ask the project owner')).toBeVisible()
    await expect(dialog.locator('pre')).toHaveCount(0)
    await guest.keyboard.press('Escape')
    const state = await (await guest.request.get(url + '/api/v1/state')).json()
    expect(state.config.workspaces.map((w: { id: string }) => w.id)).toEqual(['weekly-video'])
    expect(state.config.workspaces[0].logo).toMatch(/^data:image\/png;base64,/)
    const denied = await guest.request.post(url + '/api/v1/command', {
      data: { action: 'pause', workspace: 'weekly-video' },
    })
    expect(denied.status()).toBe(403)
    await button(page, 'Refresh').click()
    page.once('dialog', (d) => d.accept())
    await button(page, 'Remove viewer@example.com').click()
    await expect(guest.getByText('No workspace access')).toBeVisible()
    await button(page, 'Open workspace').click()
    await button(page, 'Workspace Weekly video').click()
    await button(page, 'Workspace settings').click()
    await button(page, 'Orbit').click()
    await button(page, 'Save changes').click()
    await expect(button(page, 'Workspace Weekly video').locator('[data-mark="orbit"]')).toBeVisible()
    await button(page, 'Account menu').click()
    await button(page, 'Log out').click()
    await expect(button(page, 'Sign in')).toBeVisible()
    expect((await page.request.get(url + '/api/v1/state')).status()).toBe(401)
    expect(errors).toEqual([])
  } finally {
    await second.close()
    server.kill()
    await closed
  }
})
