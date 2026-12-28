import { expect, test } from 'vitest'
import { decode, encode, passkeySupport } from './passkeys'

const at = (url: string, available = true, publicOrigin?: string) =>
  passkeySupport(new URL(url) as unknown as Location, available, publicOrigin)

test('passkeys need the localhost address of the same server', () => {
  expect(at('http://localhost:4141/')).toBe('ready')
  expect(at('http://127.0.0.1:4141/#workspace=a')).toEqual({ open: 'http://localhost:4141/' })
  expect(at('http://localhost:4141/', false)).toBe('unavailable')
  expect(at('http://127.0.0.1:4141/', false)).toBe('unavailable')
  // The server accepts only its loopback origin.
  expect(at('https://factory.example.org/')).toBe('unavailable')
  expect(at('https://localhost/')).toBe('unavailable')
})

test('passkeys work at the exact public address the operator set', () => {
  const site = 'https://factory.example.org'
  expect(at(site + '/#security', true, site)).toBe('ready')
  expect(at(site + '/', false, site)).toBe('unavailable')
  expect(at('https://other.example.org/', true, site)).toBe('unavailable')
  expect(at('http://factory.example.org/', true, site)).toBe('unavailable')
  expect(at('http://localhost:4141/', true, site)).toBe('ready')
})

test('base64url survives every byte and length', () => {
  const bytes = Uint8Array.from({ length: 256 }, (_, i) => 255 - i)
  for (const length of [0, 1, 2, 3, 256]) {
    const text = encode(bytes.slice(0, length).buffer)
    expect(text).not.toMatch(/[+/=]/)
    expect(decode(text)).toEqual(bytes.slice(0, length))
  }
})
