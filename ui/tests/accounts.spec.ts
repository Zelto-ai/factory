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
    await expect(page.getByRole('heading', { name: 'Choose your workspace' })).toBeVisible()
    await button(page, 'Skip setup').click()
    await expect(page.getByRole('navigation', { name: 'Chat history' })).toBeVisible()
    await expect(button(page, 'Connect your agent')).toHaveCount(0)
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
    await button(guest, 'Toggle sidebar').click()
    await expect(button(guest, 'Settings')).toHaveCount(0)
    await button(guest, 'Doctor').click()
    await expect(guest.getByText('Workspace is active.')).toBeVisible()
    await expect(button(guest, 'Pause workspace')).toHaveCount(0)
    await button(guest, 'Toggle sidebar').click()
    await button(guest, 'Activity').click()
    await expect(guest.getByRole('region', { name: 'Activity' })).toBeVisible()
    await expect(button(guest, 'New task')).toHaveCount(0)
    await guest.goto(url + '/#workspace=weekly-video&page=definition')
    await expect(guest.getByRole('textbox', { name: 'Workspace JSON' })).not.toBeEditable()
    await expect(button(guest, 'Save definition')).toHaveCount(0)
    await expect(button(guest, 'Members')).toHaveCount(0)
    await guest.goto(url + '/#workspace=weekly-video&page=members')
    await expect(guest.getByRole('heading', { name: 'Administrator access required' })).toBeVisible()
    await expect(guest.getByLabel('Email address')).toHaveCount(0)
    await button(page, 'Refresh').click()
    page.once('dialog', (d) => d.accept())
    await button(page, 'Remove viewer@example.com').click()
    await expect(guest.getByText('No workspace access')).toBeVisible()
    await button(page, 'Open workspace').click()
    await button(page, 'Settings').click()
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

test('review channels follow a member across factories and release an item once', async ({
  page,
  browser,
}, info) => {
  const cwd = info.outputPath('reviews')
  mkdirSync(cwd, { recursive: true })
  const bin = resolve(process.env.FACTORY_BINARY ?? '../target/debug/factory')
  const env = { PATH: cwd, HOME: cwd }
  execFileSync(bin, ['init', '--template', 'content'], { cwd, env })
  const server = spawn(bin, ['serve', '--port', '0'], { cwd, env })
  const closed = once(server, 'exit')
  const ready = once(createInterface({ input: server.stderr }), 'line')
  const other = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const reviewer = await other.newPage()
  const errors: string[] = []
  for (const p of [page, reviewer]) p.on('pageerror', (e) => errors.push(e.message))
  try {
    const [line] = await ready
    const url = line.split(' ').at(-1)!
    const register = async (p: Page, name: string) => {
      await p.getByLabel('Name', { exact: true }).fill(name)
      await p.getByLabel('Email', { exact: true }).fill(name + '@example.com')
      await p.getByLabel('Password', { exact: true }).fill(randomUUID())
      await button(p, name === 'Ana' ? 'Create owner account' : 'Accept invitation').click()
      if (name === 'Ana') await button(p, 'Skip setup').click()
      await expect(button(p, 'Workspace Content')).toBeVisible()
    }
    await page.goto(url)
    await register(page, 'Ana')
    const command = async (p: Page, data: Record<string, unknown>) => {
      const res = await p.request.post(url + '/api/v1/command', { data: { workspace: 'content', ...data } })
      expect(res.ok(), await res.text()).toBeTruthy()
      return res.json()
    }
    const invite = await command(page, { action: 'invite', email: 'max@example.com', role: 'editor' })
    await reviewer.goto(url + '/#invite=' + invite.token)
    await register(reviewer, 'Max')
    await button(page, 'Factories').click()
    await page.locator('nav').getByRole('button', { name: 'Topics', exact: true }).click()
    await button(page, 'Reviews').click()
    await page.getByRole('switch', { name: /Require approval/ }).click()
    await expect(page.getByRole('switch', { name: /Require approval/ })).toBeChecked()
    await page.getByRole('switch', { name: /Max/ }).click()
    await expect(page.getByText('Subscribed to Topics', { exact: true })).toBeVisible()
    const task = await command(page, {
      action: 'enqueue',
      board: 'topics',
      input: 'How small teams plan a launch',
    })
    expect(task.status).toBe('review')
    expect((await command(page, { action: 'reviews' })).subscriptions).toEqual([])
    await reviewer.goto(url + '/#workspace=content&factory=script')
    await button(reviewer, 'Channels').click()
    await expect(reviewer).toHaveURL(/page=channels/)
    await reviewer.locator('.room-nav').filter({ hasText: 'Available' }).click()
    await reviewer.getByLabel('Filter channels').selectOption('*')
    await button(reviewer, 'Pick up').click({ timeout: 10000 })
    await expect(
      reviewer.locator('.channel-tabs').getByRole('button', { name: /Assigned to me.*1/ }),
    ).toHaveAttribute('aria-pressed', 'true')
    const claimed = await command(page, { action: 'channels' })
    expect(claimed.others[0].id).toBe(task.id)
    await reviewer.reload()
    await reviewer
      .locator('.channel-tabs')
      .getByRole('button', { name: /Assigned to me.*1/ })
      .click()
    await reviewer
      .locator('.channel-feed')
      .getByRole('button', { name: /How small teams/ })
      .click()
    await expect(button(reviewer, 'Request changes')).toHaveCount(0)
    await reviewer.getByLabel('Review draft').fill('How a team of two plans a launch')
    await button(reviewer, 'Approve and release').click()
    await expect(reviewer.getByText('Approved', { exact: true })).toBeVisible()
    const result = await command(reviewer, { action: 'reviews' })
    expect(result.subscriptions).toEqual(['topics'])
    expect(result.reviews.some((r: { id: string; agent: string }) => r.id === task.id && !r.agent)).toBe(
      false,
    )
    await button(reviewer, 'Close panel').click()
    await expect(
      reviewer.locator('.channel-tabs').getByRole('button', { name: /Assigned to me.*0/ }),
    ).toBeVisible()
    await reviewer
      .locator('.channel-directory')
      .getByRole('button', { name: /Topics.*Subscribed/ })
      .click()
    await button(reviewer, 'Unsubscribe').click()
    await expect(button(reviewer, 'Subscribe')).toBeVisible()
    expect((await command(reviewer, { action: 'reviews' })).subscriptions).toEqual([])
    expect(errors).toEqual([])
  } finally {
    await other.close()
    server.kill()
    await closed
  }
})

test('drop a logo on onboarding, preserve it on invalid drops and change it from settings', async ({
  page,
}, info) => {
  const cwd = info.outputPath('logo-drop')
  mkdirSync(cwd, { recursive: true })
  const bin = resolve(process.env.FACTORY_BINARY ?? '../target/debug/factory')
  execFileSync(bin, ['init'], { cwd })
  const server = spawn(bin, ['serve', '--port', '0', '--local-no-auth'], { cwd })
  const closed = once(server, 'exit')
  try {
    const [line] = await once(createInterface({ input: server.stderr }), 'line')
    await page.goto(line.split(' ').at(-1)!)
    await button(page, 'Workspace Studio').click()
    await button(page, 'New workspace').click()
    await page.getByLabel('Workspace name').fill('Editorial')
    const zone = page.getByRole('group', { name: 'Workspace logo' })
    const drop = async (valid: boolean) => {
      const dt = await page.evaluateHandle(async (valid) => {
        const file = valid ? await (await fetch('/assets/app-blue.png')).blob() : new Blob(['invalid'])
        const data = new DataTransfer()
        data.items.add(new File([file], 'logo.png', { type: 'image/png' }))
        return data
      }, valid)
      await zone.dispatchEvent('dragover', { dataTransfer: dt })
      await expect(zone).toHaveAttribute('data-dragging', 'true')
      await zone.dispatchEvent('drop', { dataTransfer: dt })
      await dt.dispose()
    }
    await drop(true)
    const preview = zone.locator('.custom-logo')
    await expect(preview).toBeVisible()
    const original = await preview.getAttribute('src')
    await drop(false)
    await expect(zone.getByRole('alert')).toBeVisible()
    await expect(preview).toHaveAttribute('src', original!)
    await button(page, 'Continue').click()
    await button(page, 'Create workspace').click()
    await expect(button(page, 'Workspace Editorial').locator('.custom-logo')).toBeVisible()
    await button(page, 'Settings').click()
    await button(page, 'Use initials').click()
    await expect(preview).toHaveCount(0)
    await drop(true)
    await expect(preview).toBeVisible()
  } finally {
    server.kill()
    await closed
  }
})

test('new owner connects a subscription, discovers a workflow and reviews an unsent draft', async ({
  page,
}, info) => {
  const cwd = info.outputPath('welcome')
  mkdirSync(cwd, { recursive: true })
  const { writeFileSync } = await import('node:fs')
  writeFileSync(
    resolve(cwd, 'codex'),
    `#!/bin/sh
case "$1 $2" in
 'login status') test -e "$HOME/signed-in" || exit 1; echo 'Logged in using ChatGPT' >&2;;
 'login -c') echo yes > "$HOME/signed-in";;
 'debug '*) echo '{"models":[]}';;
 *) echo unexpected > "$HOME/unexpected"; exit 1;;
esac`,
    { mode: 0o755 },
  )
  const env = { HOME: cwd, PATH: cwd }
  const bin = resolve(process.env.FACTORY_BINARY ?? '../target/debug/factory')
  execFileSync(bin, ['init'], { cwd, env })
  const server = spawn(bin, ['serve', '--port', '0'], { cwd, env })
  const closed = once(server, 'exit')
  try {
    const [line] = await once(createInterface({ input: server.stderr }), 'line')
    const url = line.split(' ').at(-1)!
    await page.goto(url)
    await page.getByLabel('Name', { exact: true }).fill('Eva')
    await page.getByLabel('Email', { exact: true }).fill('eva@example.com')
    await page.getByLabel('Password', { exact: true }).fill(randomUUID())
    await button(page, 'Create owner account').click()
    await button(page, /Create a workspace/).click()
    await page.getByLabel('Workspace name').fill('Editorial')
    await button(page, 'Create and continue').click()
    await expect(page).toHaveURL(/workspace=editorial&page=agents-setup/)
    await page.reload()
    await expect(button(page, 'Install Claude Code CLI')).toBeVisible()
    await expect(button(page, 'Sign in to Claude Code')).toHaveCount(0)
    await button(page, 'Connect').click()
    await expect(page.getByRole('region', { name: 'T3 connection guide' })).toBeVisible()
    await button(page, 'Hide').click()
    await button(page, 'Sign in to Codex').click()
    await expect(page.getByText('Ready', { exact: true })).toBeVisible({ timeout: 12000 })
    await page.reload()
    await expect(page.getByText('Ready', { exact: true })).toBeVisible()
    await expect(button(page, 'Sign in to Codex')).toHaveCount(0)
    await button(page, 'Skip setup').click()
    await button(page, 'Settings').click()
    await button(page, 'Getting started').click()
    await expect(page.getByText('Ready', { exact: true })).toBeVisible()
    await button(page, 'Continue').click()
    await page.setViewportSize({ width: 390, height: 844 })
    await page
      .locator('.bring-work input[type=file]')
      .first()
      .setInputFiles({
        name: 'release.yml',
        mimeType: 'application/yaml',
        buffer: Buffer.from('on: [push]\njobs:\n  deploy:\n    env: HIDDEN_VALUE'),
      })
    await page.getByRole('checkbox', { name: /release/ }).check()
    await page.getByRole('textbox', { name: /What does the workflow do/ }).fill('Draft release notes')
    await button(page, 'Continue in Chat').click()
    const draft = page.getByRole('textbox', { name: 'Message', exact: true })
    await expect(draft).toHaveValue(/release.*GitHub Actions.*push[\s\S]*Draft release notes/)
    await expect(draft).not.toHaveValue(/HIDDEN_VALUE/)
    await page.reload()
    await expect(draft).toHaveValue(/Draft release notes/)
    await expect(page).toHaveURL(/workspace=editorial&page=chat/)
    const { existsSync } = await import('node:fs')
    expect(existsSync(resolve(cwd, 'unexpected'))).toBe(false)
  } finally {
    server.kill()
    await closed
  }
})
