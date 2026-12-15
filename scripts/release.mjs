// Create the release key, or sign the update information for a release.
// Uses Node's own Ed25519 support. The private key never leaves the environment.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const usage = `Usage:
  node scripts/release.mjs key FILE
  FACTORY_UPDATE_SIGNING_KEY=... node scripts/release.mjs manifest VERSION DOWNLOAD_URL DIR [NOTES_URL]`

function fail(message) {
  console.error(message)
  process.exit(1)
}

// Factory embeds the raw 32-byte key.
const publicKey = (key) => key.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64')

const [command, ...args] = process.argv.slice(2)
if (command === 'key' && args.length === 1) {
  const pair = generateKeyPairSync('ed25519')
  const secret = pair.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')
  writeFileSync(args[0], secret, { mode: 0o600, flag: 'wx' })
  console.log(publicKey(pair.publicKey))
} else if (command === 'manifest' && (args.length === 3 || args.length === 4)) {
  const [version, base, dir, notes = ''] = args
  const secret = process.env.FACTORY_UPDATE_SIGNING_KEY?.trim()
  if (!secret) fail('Set FACTORY_UPDATE_SIGNING_KEY.')
  const key = createPrivateKey({ key: Buffer.from(secret, 'base64'), format: 'der', type: 'pkcs8' })
  const expected = process.env.FACTORY_UPDATE_KEY?.trim()
  if (expected && expected !== publicKey(createPublicKey(key)))
    fail('FACTORY_UPDATE_SIGNING_KEY does not match FACTORY_UPDATE_KEY. Installed servers would reject it.')
  const artifacts = {}
  const prefix = `factory-v${version}-`
  for (const name of readdirSync(dir).filter((name) => name.endsWith('.tar.gz'))) {
    if (!name.startsWith(prefix)) fail(`${name} is not a ${version} archive.`)
    const data = readFileSync(join(dir, name))
    artifacts[name.slice(prefix.length, -'.tar.gz'.length)] = {
      url: `${base.replace(/\/$/, '')}/${name}`,
      sha256: createHash('sha256').update(data).digest('hex'),
      size: data.length,
    }
  }
  if (!Object.keys(artifacts).length) fail(`No archives in ${dir}.`)
  const manifest = JSON.stringify({ version, notes, artifacts })
  const signature = sign(null, Buffer.from(manifest), key).toString('base64')
  writeFileSync(join(dir, 'factory-update.json'), JSON.stringify({ manifest, signature }))
  console.log(`Signed ${version} for ${Object.keys(artifacts).join(', ')}.`)
} else fail(usage)
