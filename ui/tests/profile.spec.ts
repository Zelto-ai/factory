import { test, expect, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const loaded = async (page: Page, selector: string) => {
  const image = page.locator(selector)
  await expect(image).toBeVisible()
  await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(128)
}

test('profile picture preview, save, scoped member and message display, removal on mobile', async ({
  page,
  browser,
}, info) => {
  const cwd = info.outputPath('profile')
  mkdirSync(cwd, { recursive: true })
  const bin = resolve(process.env.FACTORY_BINARY ?? '../target/debug/factory')
  const env = { PATH: process.env.PATH }
  execFileSync(bin, ['init'], { cwd, env })
  const server = spawn(bin, ['serve', '--port', '0'], { cwd, env })
  const closed = once(server, 'exit')
  const second = await browser.newContext({ viewport: { width: 390, height: 844 } })
  const member = await second.newPage()
  const errors: string[] = []
  for (const p of [page, member]) p.on('pageerror', (e) => errors.push(e.message))
  try {
    const [line] = await once(createInterface({ input: server.stderr }), 'line')
    const url = line.split(' ').at(-1)!
    async function post(p: Page, route: string, data: Record<string, unknown>) {
      const response = await p.request.post(url + '/api/v1/' + route, { data })
      expect(response.ok()).toBeTruthy()
      return response.json()
    }
    const owner = await post(page, 'session', {
      action: 'setup',
      email: 'test-owner@example.org',
      name: 'Marina',
      password: randomUUID(),
    })
    const email = 'test-member@example.org'
    const workspace = 'studio'
    const { token } = await post(page, 'command', { action: 'invite', workspace, role: 'editor', email })
    const joined = await post(member, 'session', {
      action: 'accept',
      email,
      token,
      name: 'Max Lee',
      password: randomUUID(),
    })
    await post(member, 'command', {
      action: 'discussion',
      workspace,
      request: { operation: 'post', board: 'inbox', text: 'Draft ready' },
    })
    const channel = url + '/#workspace=studio&page=channels&channel=inbox'
    await member.goto(channel)
    await expect(member.locator('.room-face').first()).toHaveText('ML')
    await button(member, 'Account menu').click()
    const input = member.getByLabel('Profile picture file')
    await input.setInputFiles({ name: 'renamed.png', mimeType: 'image/png', buffer: Buffer.from('<svg/>') })
    await expect(member.getByRole('alert')).toContainText('JPG')
    await input.setInputFiles(resolve('public/assets/app-blue.png'))
    await loaded(member, '.account-preview img')
    await expect(member.locator('.account-toggle img')).toHaveCount(0)
    await button(member, 'Cancel').click()
    await expect(member.locator('.account-preview img')).toHaveCount(0)
    await input.setInputFiles(resolve('public/assets/app-blue.png'))
    await button(member, 'Save changes').click()
    await expect(member.getByText('Picture saved')).toBeVisible()
    await loaded(member, '.account-toggle img')
    await loaded(member, '.room-face img')
    await member.reload()
    await loaded(member, '.account-toggle img')
    await page.goto(channel)
    await loaded(page, '.room-face img')
    const old = await page.locator('.room-face img').getAttribute('src')
    expect(old).toContain('/studio/' + joined.user.id + '/')
    expect((await page.request.get(url + old!.replace('/studio/', '/other/'))).status()).toBe(404)
    await page.goto(url + '/#workspace=studio&page=team')
    await loaded(page, '.team-row .member-picture img')
    await button(member, 'Account menu').click()
    await input.setInputFiles(resolve('public/assets/app-blue-16.png'))
    await button(member, 'Save changes').click()
    await expect(member.getByText('Picture saved')).toBeVisible()
    expect((await page.request.get(url + old)).status()).toBe(404)
    await button(member, 'Remove picture').click()
    await expect(member.locator('.account-preview img')).toHaveCount(0)
    await button(member, 'Save changes').click()
    await expect(member.getByText('Picture removed')).toBeVisible()
    await expect(member.locator('.account-toggle img')).toHaveCount(0)
    await expect(member.locator('.room-face').first()).toHaveText('ML')
    await button(page, 'Refresh').click()
    await expect(page.locator('.team-row .member-picture img')).toHaveCount(0)
    const identity = await post(page, 'command', { action: 'profile' })
    expect(identity.id).toBe(owner.user.id)
    expect(identity.picture).toBeNull()
    expect(errors).toEqual([])
  } finally {
    server.kill()
    await closed
    await second.close()
  }
})
