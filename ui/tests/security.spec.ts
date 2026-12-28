import { test as base, expect, type BrowserContext, type Page } from '@playwright/test'
import { createHmac, randomUUID } from 'node:crypto'
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const email = 'owner@example.org'

// Playwright's virtual authenticator needs Chromium's DevTools protocol.
async function addAuthenticator(context: BrowserContext, page: Page) {
  const cdp = await context.newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  })
  return (isUserVerified: boolean) =>
    cdp.send('WebAuthn.setUserVerified', { authenticatorId, isUserVerified })
}

function totp(secret: string, offset = 0) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  const bits = [...secret].map((c) => alphabet.indexOf(c).toString(2).padStart(5, '0')).join('')
  const key = Buffer.from(bits.match(/.{8}/g)!.map((byte) => parseInt(byte, 2)))
  const step = Buffer.alloc(8)
  step.writeBigInt64BE(BigInt(Math.floor(Date.now() / 30_000) + offset))
  const tag = createHmac('sha1', key).update(step).digest()
  return String((tag.readUInt32BE(tag.at(-1)! & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0')
}

const test = base.extend<{ factory: { url: string; password: string; cli: (...args: string[]) => void } }>({
  factory: async ({ page }, use, info) => {
    const cwd = info.outputPath('security')
    mkdirSync(cwd, { recursive: true })
    const bin = resolve(process.env.FACTORY_BINARY ?? '../target/debug/factory')
    const env = { PATH: process.env.PATH }
    execFileSync(bin, ['init'], { cwd, env })
    const server = spawn(bin, ['serve', '--port', '0'], { cwd, env })
    const closed = once(server, 'exit')
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    try {
      const [line] = await once(createInterface({ input: server.stderr }), 'line')
      const url = line.split(' ').at(-1)!
      const password = randomUUID()
      const setup = await page.request.post(url + '/api/v1/session', {
        data: { action: 'setup', name: 'Marina', email, password },
      })
      expect(setup.ok()).toBe(true)
      await use({ url, password, cli: (...args) => void execFileSync(bin, args, { cwd, env }) })
      expect(errors).toEqual([])
    } finally {
      server.kill()
      await closed
    }
  },
})

async function signIn(page: Page, password: string) {
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(password)
  await button(page, 'Sign in').click()
}
async function openSecurity(page: Page) {
  await button(page, 'Account menu').click()
  await button(page, 'Sign-in and security').click()
  const dialog = page.getByRole('dialog', { name: 'Sign-in and security' })
  await expect(dialog).toBeVisible()
  return dialog
}
async function signOut(page: Page) {
  await button(page, 'Account menu').click()
  await button(page, 'Log out').click()
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
}

test('add a passkey on localhost, sign in without a password, rename and remove it', async ({
  page,
  context,
  factory: { url, password },
}) => {
  // Browsers refuse passkeys on an IP address, so 127.0.0.1 hands over.
  await page.goto(url)
  const local = url.replace('127.0.0.1', 'localhost')
  let dialog = await openSecurity(page)
  await expect(button(page, 'Add a passkey')).toHaveCount(0)
  const link = dialog.getByRole('link', { name: 'Continue on localhost' })
  await expect(link).toHaveAttribute('href', local + '/#security')
  await page.goto((await link.getAttribute('href'))!)
  await expect(button(page, 'Sign in with a passkey')).toHaveCount(0)
  const verify = await addAuthenticator(context, page)
  await signIn(page, password)

  // The link continues to the dialog after signing in.
  dialog = page.getByRole('dialog', { name: 'Sign-in and security' })
  await button(page, 'Add a passkey').click()
  await dialog.getByLabel('Passkey name').fill('Work laptop')
  await dialog.getByLabel('Current password').fill('not the password')
  await button(page, 'Continue').click()
  await expect(dialog.getByRole('alert')).toHaveText('Incorrect password.')
  await dialog.getByLabel('Current password').fill(password)
  await button(page, 'Continue').click()
  await expect(dialog.getByRole('status')).toHaveText(/Passkey added/)
  await expect(dialog.getByText('Work laptop')).toBeVisible()
  await expect(dialog.getByText(/Never used/)).toBeVisible()

  // The device already has one for this account.
  await button(page, 'Add a passkey').click()
  await dialog.getByLabel('Current password').fill(password)
  await button(page, 'Continue').click()
  await expect(dialog.getByRole('alert')).toHaveText('This device already has a passkey for your account.')
  await button(page, 'Cancel').click()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()

  await signOut(page)
  await verify(false)
  await button(page, 'Sign in with a passkey').click()
  await expect(page.getByRole('alert')).toHaveText(/canceled or timed out/)
  await verify(true)
  await button(page, 'Sign in with a passkey').click()
  await expect(button(page, 'Account menu')).toBeVisible()

  dialog = await openSecurity(page)
  await expect(dialog.getByText(/Last used/)).toBeVisible()
  await button(page, 'Rename Work laptop').click()
  await dialog.getByLabel('Passkey name').fill('Home')
  await button(page, 'Save name').click()
  await button(page, 'Remove Home').click()
  await dialog.getByLabel('Current password').fill(password)
  await button(page, 'Remove passkey').click()
  await expect(dialog.getByRole('status')).toHaveText('Passkey removed.')
  await button(page, 'Close security settings').click()
  await signOut(page)
  await expect(button(page, 'Sign in with a passkey')).toHaveCount(0)
})

test('sign in with only a passkey at the public address the operator set', async ({
  page,
  context,
  factory: { url, password, cli },
}) => {
  const site = 'https://factory.example.org'
  // Stand in for the HTTPS proxy, which sends the server its own loopback address.
  await context.route(site + '/**', async (route) => {
    const request = route.request()
    const headers = { ...request.headers(), ...(request.headers().origin && { origin: url }) }
    try {
      await route.fulfill({
        response: await route.fetch({ url: request.url().replace(site, url), headers }),
      })
    } catch {
      await route.abort().catch(() => {})
    }
  })
  await addAuthenticator(context, page)
  await page.goto(site)
  let dialog = await openSecurity(page)
  await expect(dialog.getByText('run: factory passkey-address ' + site)).toBeVisible()
  await expect(button(page, 'Add a passkey')).toHaveCount(0)

  cli('passkey-address', site)
  await page.reload()
  dialog = await openSecurity(page)
  await button(page, 'Add a passkey').click()
  await dialog.getByLabel('Passkey name').fill('Phone')
  await dialog.getByLabel('Current password').fill(password)
  await button(page, 'Continue').click()
  await expect(dialog.getByRole('status')).toHaveText(/Passkey added/)
  await button(page, 'Close security settings').click()
  await signOut(page)
  await button(page, 'Sign in with a passkey').click()
  await expect(button(page, 'Account menu')).toBeVisible()
})

test('an authenticator app and recovery codes protect password sign-in on a phone', async ({
  page,
  factory: { url, password },
}, info) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(url)
  let dialog = await openSecurity(page)
  await button(page, 'Set up authenticator app').click()
  await dialog.getByLabel('Current password').fill(password)
  await button(page, 'Continue').click()
  const qr = dialog.getByAltText('QR code for your authenticator app')
  await expect.poll(() => qr.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(100)
  const secret = await dialog.locator('pre').innerText()
  await page.screenshot({ path: info.outputPath('scan.png') })
  const wrong = totp(secret, 5000)
  await dialog.getByLabel('6-digit code').fill(wrong)
  await button(page, 'Turn on').click()
  await expect(dialog.getByRole('alert')).toHaveText(/Incorrect code/)
  await dialog.getByLabel('6-digit code').fill(totp(secret))
  await button(page, 'Turn on').click()
  await expect(dialog.getByRole('heading', { name: 'Save your recovery codes' })).toBeVisible()
  const codes = (await dialog.locator('pre').innerText()).split('\n')
  expect(new Set(codes).size).toBe(10)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeVisible()
  await button(page, 'I saved these codes').click()
  await expect(dialog.getByText(/You have 10 recovery codes left/)).toBeVisible()
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
  ).toBe(true)
  await button(page, 'Close security settings').click()

  await signOut(page)
  await signIn(page, password)
  const code = page.getByLabel('Authentication code')
  await expect(code).toBeFocused()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await code.fill(wrong)
  await button(page, 'Sign in').click()
  await expect(page.getByRole('alert')).toHaveText(/Incorrect or already used code/)
  await code.fill(totp(secret, 1))
  await button(page, 'Sign in').click()
  await expect(button(page, 'Account menu')).toBeVisible()

  await signOut(page)
  await signIn(page, password)
  await code.fill(codes[0])
  await button(page, 'Sign in').click()
  dialog = await openSecurity(page)
  await expect(dialog.getByText(/You have 9 recovery codes left/)).toBeVisible()
  await button(page, 'New recovery codes').click()
  await dialog.getByLabel('Current password').fill(password)
  await button(page, 'Create new codes').click()
  expect(await dialog.locator('pre').innerText()).not.toContain(codes[1])
  await button(page, 'I saved these codes').click()
  await button(page, 'Turn off').click()
  await dialog.getByLabel('Current password').fill(password)
  await button(page, 'Turn off').click()
  await expect(dialog.getByRole('status')).toHaveText('Authenticator app is off.')
  await button(page, 'Close security settings').click()
  await signOut(page)
  await signIn(page, password)
  await expect(button(page, 'Account menu')).toBeVisible()
})
